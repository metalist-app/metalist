"""The vault's AI conversation, kept in memory and saved in the vault (ai_chat table)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import math
from dataclasses import dataclass
from threading import Lock
from typing import Literal
from uuid import uuid4

from app.db.ai_chat_sql import delete_ai_chat_row, fetch_ai_chat_row, upsert_ai_chat_row
from app.db.session import begin_writer
from app.services.encryption import EncryptionService
from app.security.encryption import get_encryption_service, get_encryption_service_with_token, is_encryption_required

from collections.abc import Mapping, Sequence

from app.services.agent.cloud_privacy import HistoryDisclosure
from app.services.agent.text_meter import TextMeter, TextPiece, pieces_sent, text_bytes
from app.services.agent.web_evidence import WebCitationReference
from app.services.ai_chat_rendering import strip_note_citations_for_history
from app.utils.time_units import MS_PER_SECOND


# What the history meter shows before any answer: no request yet.
NO_REQUEST = {"total": 0, "instructions": 0, "history": 0, "this_turn": 0}
# What a conversation has sent and received before anything was sent (text_meter.py).
NO_TEXT = {"sent_bytes": 0, "received_bytes": 0}
# A turn is the user's message followed by the assistant's answer.
_MESSAGES_PER_TURN = 2
_MAX_MESSAGE_CHARACTERS = 32_000
# What the model may still see of each message (snapshot()): directly, only through the
# summary that replaced it, or nothing since a privacy change (synchronize_disclosure_boundary).
VISIBILITY_SENT = "sent"
VISIBILITY_SUMMARIZED = "summarized"
VISIBILITY_HELD_BACK = "held_back"
# How the summary of earlier turns opens the conversation the model is sent.
_SUMMARY_MESSAGE_HEADER = "EARLIER_CONVERSATION_SUMMARY"
_SUMMARY_MESSAGE_INSTRUCTION = (
    "The earlier part of this chat, summarized because the whole chat no longer fits. It is "
    "everything you know about that part: if it does not say something, you cannot tell."
)


class AiChatActivityTimer:
    """Attach retained elapsed time to a stream of activity lifecycle events."""

    def __init__(self) -> None:
        self._started: dict[str, tuple[str, float]] = {}

    def stamp(
        self,
        *,
        event: dict[str, object],
        observed_at: float,
    ) -> dict[str, object]:
        if not isinstance(event, dict):
            raise TypeError("AI activity event must be an object")
        if not isinstance(observed_at, (int, float)) or isinstance(observed_at, bool):
            raise TypeError("AI activity observation time must be numeric")
        if not math.isfinite(observed_at) or observed_at < 0:
            raise ValueError("AI activity observation time must be non-negative and finite")
        action = event["action"]
        status = event["status"]
        label = event["label"]
        supplied_duration = event["duration_ms"]
        if not isinstance(action, str) or action == "":
            raise ValueError("AI activity action must be non-empty")
        if status not in {"started", "completed"}:
            raise ValueError("AI activity status is invalid")
        if not isinstance(label, str) or label == "":
            raise ValueError("AI activity label must be non-empty")
        if (
            not isinstance(supplied_duration, (int, float))
            or isinstance(supplied_duration, bool)
            or not math.isfinite(supplied_duration)
            or supplied_duration < 0
        ):
            raise ValueError("AI activity duration must be non-negative and finite")
        measured_duration = 0.0
        if status == "started":
            should_start = action not in self._started
            if action in self._started:
                prior_label, prior_started_at = self._started[action]
                should_start = prior_label != label
                if not should_start:
                    measured_duration = (observed_at - prior_started_at) * MS_PER_SECOND
            if should_start:
                self._started[action] = (
                    label,
                    observed_at - (float(supplied_duration) / MS_PER_SECOND),
                )
                measured_duration = float(supplied_duration)
        else:
            if action in self._started:
                _prior_label, prior_started_at = self._started.pop(action)
                measured_duration = (observed_at - prior_started_at) * MS_PER_SECOND
        duration_ms = max(float(supplied_duration), measured_duration)
        return {**event, "duration_ms": duration_ms}


# Enough of each earlier question for the model to tell answers apart.
_ACTION_LOG_QUESTION_CHARACTERS = 200


_FAILED_TURN_HISTORY_PREFIX = (
    "(No answer: this request failed. The user was shown the explanation below. "
    "If they ask to try again, redo this request.)"
)


def _failed_turn_history_content(error: str) -> str:
    """A failed turn as the model sees it later: plainly not an answer, with the
    explanation the user saw (note citations removed, as for answers)."""
    if not isinstance(error, str) or error.strip() == "":
        raise ValueError("A failed AI turn must keep its explanation")
    return strip_note_citations_for_history(f"{_FAILED_TURN_HISTORY_PREFIX}\n{error}")


def summary_message(content: str) -> dict[str, str]:
    """The summary of earlier turns as the model is sent it, before the turns after it."""
    if not isinstance(content, str) or content.strip() == "":
        raise ValueError("A summary must have text")
    return {"role": "user", "content": f"{_SUMMARY_MESSAGE_HEADER}\n{_SUMMARY_MESSAGE_INSTRUCTION}\n\n{content}"}


def _turn_as_sent(messages: list[dict[str, str]], index: int) -> list[dict[str, str]]:
    """The turn starting at messages[index] as the model is sent it: the question, then
    the answer (note citations removed), the failure it explained, or nothing while it is
    being answered."""
    assert len(messages) % _MESSAGES_PER_TURN == 0, "AI chat history must contain complete turn pairs"
    user_message = messages[index]
    assistant_message = messages[index + 1]
    assert user_message["role"] == "user"
    assert user_message["status"] == "complete"
    assert assistant_message["role"] == "assistant"
    sent = [{"role": "user", "content": user_message["content"]}]
    if assistant_message["status"] == "error":
        # The agent keeps failed requests in view, so the user can
        # say "try that again" or ask why it failed.
        sent.append({"role": "assistant", "content": _failed_turn_history_content(assistant_message["error"])})
        return sent
    if assistant_message["status"] == "streaming":
        assert index == len(messages) - _MESSAGES_PER_TURN, "only the current turn may be streaming"
        return sent
    assert assistant_message["status"] == "complete"
    assistant_content = assistant_message["content"]
    assert isinstance(assistant_content, str)
    sent.append({"role": "assistant", "content": strip_note_citations_for_history(assistant_content)})
    return sent


def _turn_actions(session: "_ChatSession", assistant_message: dict[str, str]) -> list[dict[str, object]]:
    """The agent's record of what an answer did; a failed request has none."""
    if assistant_message["status"] != "complete":
        return []
    if assistant_message["id"] not in session.action_logs:
        raise RuntimeError("Completed AI answer has no action log")
    return [dict(action) for action in session.action_logs[assistant_message["id"]]]


@dataclass(frozen=True)
class ChatSummary:
    """A summary that replaced the earlier turns of a chat (agent/chat_compaction.py)."""
    id: str
    content: str
    # It replaced messages[:position] (those the model still saw directly).
    position: int


@dataclass(frozen=True)
class TurnToSummarize:
    """One earlier turn as the model sees it, with the agent's record of what it did."""
    messages: list[dict[str, str]]
    actions: list[dict[str, object]]


@dataclass(frozen=True)
class SummarySource:
    """What a new summary replaces: the summary the model sees now ('' for none) and the
    turns it still sees directly, oldest first, without the turn being answered."""
    summary: str
    turns: list[TurnToSummarize]
    # Where those turns start (history_start), and the chat they belong to, to check
    # nothing moved and the chat was not cleared meanwhile.
    history_start: int
    session_id: str


@dataclass
class _ChatSession:
    """One authenticated session's conversation."""
    # A new one after Clear Chat, so work begun before it cannot land in the new chat.
    id: str
    messages: list[dict[str, str]]
    # Progress shown under each message, by message id.
    activities: dict[str, list[dict[str, object]]]
    # The agent's own record of what each answer did (action_log.py), by
    # assistant message id. Only the model sees it, on later turns.
    action_logs: dict[str, list[dict[str, object]]]
    # The first message the model still sees directly (after a disclosure boundary or
    # a summary).
    history_start: int
    # The privacy rules at the last turn; None until the first disclosure boundary is set.
    disclosure_policy_key: str | None
    # The notes the AI could see at the last turn: if one becomes private, the history resets.
    permitted_note_ids: frozenset[str]
    # Every summary made, oldest first; the screen keeps them all.
    summaries: list[ChatSummary]
    # The summary the model sees, before messages[history_start:]; None when there is
    # none, or since a privacy change dropped it.
    active_summary: ChatSummary | None
    # The model sees nothing of messages[:held_back_until] since the last privacy change.
    held_back_until: int
    # A summary is being made on request (begin_summary); no turn starts meanwhile.
    is_summarizing: bool
    # The make-up of the latest answer's last request to the model (request_tokens.py):
    # all zeros until an answer completes.
    last_request: dict[str, int]
    # The web pages each answer cites, by assistant message id, as saved (_web_reference_saved):
    # the pages the AI opened are kept only for the login, the answer's links to them for good.
    web_references: dict[str, list[dict[str, str]]]
    # How much text the conversation has sent and received, each piece once (text_meter.py):
    # the digests of the pieces counted tell a piece sent again from a new one.
    text_sent_bytes: int
    text_received_bytes: int
    counted_text_pieces: set[str]


class _ConversationTextMeter:
    """Counts for one conversation: what reaches it after Clear Chat belongs to a
    conversation that is gone, and is dropped."""

    def __init__(self, *, store: AiChatSessionStore, session_id: str) -> None:
        self._store = store
        self._session_id = session_id

    def sent(self, messages: Sequence[Mapping[str, object]]) -> None:
        self._store.count_text_sent(session_id=self._session_id, pieces=pieces_sent(messages))

    def received(self, text: str) -> None:
        self._store.count_text_received(session_id=self._session_id, size_bytes=text_bytes(text))


def _new_chat_session() -> _ChatSession:
    return _ChatSession(id=str(uuid4()), messages=[], activities={}, action_logs={}, history_start=0,
                        disclosure_policy_key=None, permitted_note_ids=frozenset(),
                        summaries=[], active_summary=None, held_back_until=0, is_summarizing=False,
                        last_request=dict(NO_REQUEST), web_references={},
                        text_sent_bytes=0, text_received_bytes=0, counted_text_pieces=set())


def _visibility(index: int, *, held_back_until: int, history_start: int) -> str:
    """What the model sees of the message (or summary) at a position in the chat."""
    if index < held_back_until:
        return VISIBILITY_HELD_BACK
    if index < history_start:
        return VISIBILITY_SUMMARIZED
    return VISIBILITY_SENT


class AiChatSessionStore:
    """The vault's AI conversation (docs/ui/ai-chat.md, "Saved with the vault"): one, shared by
    every login to the vault, saved in it after each change (encrypted like the notes while the
    vault has a password), so a restart, an upgrade, logging out or locking keeps it. Only Clear
    Chat ends it. A streamed answer is saved when it ends; one the server stopped during comes
    back as interrupted."""

    def __init__(self) -> None:
        self._session: _ChatSession | None = None
        # The saved conversation as read, while it cannot be decrypted yet (a locked vault).
        self._encrypted: tuple[str, bytes, bytes] | None = None
        # False after reset() until bootstrap(): then what is saved is unknown, and starting a
        # conversation would write over it, so any use fails loudly.
        self._is_loaded = True
        self._lock = Lock()

    # --- Saving and loading -----------------------------------------------------------------

    def bootstrap(self, *, connection) -> None:
        """Read the saved conversation (at startup, on unlock, after a restore)."""
        row = fetch_ai_chat_row(connection)
        with self._lock:
            self._session = None
            self._encrypted = None
            self._is_loaded = True
            if row is None:
                return
            state_json = row["state_json"]
            nonce = row["state_encryption_nonce"]
            tag = row["state_encryption_tag"]
            if not isinstance(state_json, str):
                raise TypeError("ai_chat.state_json must be a string")
            if (nonce is None) != (tag is None):
                raise RuntimeError(
                    f"ai_chat row has incomplete encryption metadata: nonce={nonce is not None} tag={tag is not None}")
            if nonce is None:
                self._session = _session_from_saved(json.loads(state_json))
                return
            if not isinstance(nonce, bytes) or not isinstance(tag, bytes):
                raise TypeError("ai_chat encryption nonce and tag must be bytes")
            self._encrypted = (state_json, nonce, tag)
            self._try_decrypt_locked(token="", require_success=False)

    def bootstrap_if_reset(self, *, connection) -> None:
        """bootstrap(), when reset() left the conversation unread; a conversation in memory
        (one being answered, perhaps) is kept as it is."""
        with self._lock:
            is_loaded = self._is_loaded
        if not is_loaded:
            self.bootstrap(connection=connection)

    def ensure_decrypted(self, *, token: str) -> None:
        if not isinstance(token, str):
            raise TypeError("token must be a string")
        with self._lock:
            self._try_decrypt_locked(token=token, require_success=True)

    def reset(self) -> None:
        """Forget the conversation in memory (locking, a restore), never on disk: bootstrap()
        reads it again."""
        with self._lock:
            self._session = None
            self._encrypted = None
            self._is_loaded = False

    def rewrite_persisted_state(self, *, encryption_service: EncryptionService | None, force_plaintext: bool, connection) -> None:
        """Save the conversation again with the vault's new encryption (a password set or removed)."""
        if not isinstance(force_plaintext, bool):
            raise TypeError("force_plaintext must be a bool")
        with self._lock:
            self._try_decrypt_locked(token="", require_success=True)
            if self._session is None:
                return
            self._persist_locked(connection=connection, encryption_service=encryption_service,
                                 force_plaintext=force_plaintext)

    def clear(self) -> None:
        """Clear Chat: the conversation ends, in memory and on disk."""
        with self._lock:
            self._require_loaded_locked()
            self._session = None
            self._encrypted = None
            with begin_writer() as connection:
                delete_ai_chat_row(connection)

    def _require_loaded_locked(self) -> None:
        if not self._is_loaded:
            raise RuntimeError("The AI conversation was not read from the vault (bootstrap) since it was reset")

    def _try_decrypt_locked(self, *, token: str, require_success: bool) -> None:
        self._require_loaded_locked()
        if self._encrypted is None:
            return
        service = _encryption_service(token=token, explicit_service=None)
        if service is None:
            if require_success:
                raise RuntimeError("The AI conversation is encrypted and the vault is locked")
            return
        state_json, nonce, tag = self._encrypted
        plaintext = service.decrypt_from_storage(state_json, nonce, tag)
        if not isinstance(plaintext, str):
            raise TypeError("decrypted AI conversation must be a string")
        self._session = _session_from_saved(json.loads(plaintext))
        self._encrypted = None

    def _persist_locked(self, *, connection, encryption_service: EncryptionService | None, force_plaintext: bool) -> None:
        assert self._session is not None, "only a conversation is saved"
        saved_json = json.dumps(_saved_session(self._session), separators=(",", ":"))
        stored_json = saved_json
        nonce: bytes | None = None
        tag: bytes | None = None
        if not force_plaintext:
            service = _encryption_service(token="", explicit_service=encryption_service)
            if service is not None:
                stored_json, nonce, tag = service.encrypt_for_storage(saved_json)
            elif is_encryption_required():
                raise RuntimeError("Saving the AI conversation requires the vault's key")
        now = datetime.now(timezone.utc)
        if connection is not None:
            upsert_ai_chat_row(connection, state_json=stored_json, state_encryption_nonce=nonce,
                               state_encryption_tag=tag, updated_at=now)
            return
        with begin_writer() as writer_connection:
            upsert_ai_chat_row(writer_connection, state_json=stored_json, state_encryption_nonce=nonce,
                               state_encryption_tag=tag, updated_at=now)

    def _save_locked(self) -> None:
        self._persist_locked(connection=None, encryption_service=None, force_plaintext=False)

    def _session_locked(self) -> _ChatSession:
        """The conversation, started empty on its first use."""
        self._try_decrypt_locked(token="", require_success=True)
        if self._session is None:
            self._session = _new_chat_session()
        return self._session

    def _existing_session_locked(self) -> _ChatSession | None:
        self._try_decrypt_locked(token="", require_success=True)
        return self._session

    # --- The conversation ---------------------------------------------------------------------

    def snapshot(self) -> dict[str, list[dict[str, object]]]:
        """The chat as shown: every message and every summary, each with what the model
        still sees of it (a summary sits after the last message it replaced)."""
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return {"messages": [], "summaries": []}
            boundaries = {"held_back_until": session.held_back_until, "history_start": session.history_start}
            summaries: list[dict[str, object]] = []
            for summary in session.summaries:
                visibility = VISIBILITY_SUMMARIZED
                if summary is session.active_summary:
                    visibility = VISIBILITY_SENT
                elif summary.position <= session.held_back_until:
                    visibility = VISIBILITY_HELD_BACK
                summaries.append({
                    "id": summary.id,
                    "content": summary.content,
                    "after_message_id": session.messages[summary.position - 1]["id"],
                    "visibility": visibility,
                })
            return {
                "messages": [
                    {
                        **message,
                        "visibility": _visibility(index, **boundaries),
                        "activities": [
                            dict(activity)
                            for activity in session.activities[message["id"]]
                        ],
                    }
                    for index, message in enumerate(session.messages)
                ],
                "summaries": summaries,
            }

    def start_turn(self, *, user_content: str, provider: str, model: str) -> str:
        self._validate_message_text(user_content, label="user_content")
        self._validate_message_text(provider, label="provider")
        self._validate_message_text(model, label="model")
        with self._lock:
            session = self._session_locked()
            messages = session.messages
            session_activities = session.activities
            if any(message["status"] == "streaming" for message in messages):
                raise RuntimeError("AI chat session already streaming a turn")
            if session.is_summarizing:
                raise RuntimeError("AI chat session is summarizing its earlier turns")
            # Switching provider keeps the conversation: one privacy policy covers every
            # provider (synchronize_disclosure_boundary resets it when what the AI may see
            # changes; the maintainer, 2026-10-24). Nothing is trimmed: summaries keep the
            # conversation within the model's context (agent/chat_compaction.py).
            user_message_id = str(uuid4())
            assistant_message_id = str(uuid4())
            messages.extend(
                [
                    {
                        "id": user_message_id,
                        "role": "user",
                        "content": user_content,
                        "thinking": "",
                        "status": "complete",
                        "error": "",
                        "provider": provider,
                        "model": model,
                    },
                    {
                        "id": assistant_message_id,
                        "role": "assistant",
                        "content": "",
                        "thinking": "",
                        "status": "streaming",
                        "error": "",
                        "provider": provider,
                        "model": model,
                    },
                ]
            )
            session_activities[user_message_id] = []
            session_activities[assistant_message_id] = []
            session.web_references[assistant_message_id] = []
            # Saved now: a restart before the answer ends keeps the question (interrupted).
            self._save_locked()
            return assistant_message_id

    def append_activity(
        self,
        *,
        turn_id: str,
        action: str,
        status: str,
        label: str,
        approx_input_tokens: int,
        output_tokens_received: int,
        duration_ms: float,
    ) -> None:
        self._validate_message_text(turn_id, label="turn_id")
        self._validate_message_text(action, label="action")
        if status not in {"started", "completed"}:
            raise ValueError(f"Unsupported AI activity status: {status}")
        self._validate_message_text(label, label="label")
        if (
            not isinstance(approx_input_tokens, int)
            or isinstance(approx_input_tokens, bool)
            or approx_input_tokens < 1
        ):
            raise ValueError("AI activity approximate input tokens must be positive")
        if (
            not isinstance(output_tokens_received, int)
            or isinstance(output_tokens_received, bool)
            or output_tokens_received < 0
        ):
            raise ValueError("AI activity output tokens must be non-negative")
        if (
            not isinstance(duration_ms, (int, float))
            or isinstance(duration_ms, bool)
            or not math.isfinite(duration_ms)
            or duration_ms < 0
        ):
            raise ValueError("AI activity duration must be non-negative and finite")
        with self._lock:
            session = self._require_session_locked()
            self._require_streaming_turn_locked(session, turn_id)
            if turn_id not in session.activities:
                raise RuntimeError("AI activity list missing for streaming turn")
            # Saved with the answer when it ends (complete_turn, fail_turn).
            session.activities[turn_id].append(
                {
                    "action": action,
                    "status": status,
                    "label": label,
                    "approx_input_tokens": approx_input_tokens,
                    "output_tokens_received": output_tokens_received,
                    "duration_ms": float(duration_ms),
                }
            )

    def record_web_references(self, *, turn_id: str, references: tuple[WebCitationReference, ...]) -> None:
        """The web pages the streaming answer cites so far; saved when the answer ends
        (complete_turn, fail_turn), as its activities are."""
        self._validate_message_text(turn_id, label="turn_id")
        if not isinstance(references, tuple) or not all(isinstance(reference, WebCitationReference)
                                                        for reference in references):
            raise TypeError("references must be a tuple of WebCitationReference")
        if len({reference.evidence_id for reference in references}) != len(references):
            raise ValueError("an answer cites each web page once")
        with self._lock:
            session = self._require_session_locked()
            self._require_streaming_turn_locked(session, turn_id)
            session.web_references[turn_id] = [_web_reference_saved(reference) for reference in references]

    def web_references(self, *, message_id: str) -> tuple[WebCitationReference, ...]:
        """The web pages an answer cites, to show its links whenever it is shown again."""
        self._validate_message_text(message_id, label="message_id")
        with self._lock:
            saved = self._require_session_locked().web_references[message_id]
            return tuple(_web_reference_from_saved(reference) for reference in saved)

    def append_delta(self, *, turn_id: str, delta_kind: str, text: str) -> None:
        self._validate_message_text(turn_id, label="turn_id")
        if delta_kind not in {"thinking", "content"}:
            raise ValueError(f"Unsupported AI delta kind: {delta_kind}")
        if not isinstance(text, str) or text == "":
            raise ValueError("AI delta text must be a non-empty string")
        with self._lock:
            message = self._require_streaming_turn_locked(self._require_session_locked(), turn_id)
            updated_text = message[delta_kind] + text
            if len(updated_text) > _MAX_MESSAGE_CHARACTERS:
                raise RuntimeError(f"AI {delta_kind} exceeded {_MAX_MESSAGE_CHARACTERS} characters")
            # Saved when the answer ends: not every few words.
            message[delta_kind] = updated_text

    def complete_turn(
        self,
        *,
        turn_id: str,
        final_content: str,
        actions: list[dict[str, object]],
        request_tokens: dict[str, int],
    ) -> None:
        self._validate_message_text(turn_id, label="turn_id")
        self._validate_message_text(final_content, label="final_content")
        if not isinstance(actions, list) or not all(isinstance(action, dict) for action in actions):
            raise TypeError("actions must be a list of action log entries")
        if not isinstance(request_tokens, dict) or set(request_tokens) != set(NO_REQUEST):
            raise ValueError(f"request_tokens must have {sorted(NO_REQUEST)}")
        with self._lock:
            session = self._require_session_locked()
            message = self._require_streaming_turn_locked(session, turn_id)
            message["content"] = final_content
            message["status"] = "complete"
            session.action_logs[turn_id] = [dict(action) for action in actions]
            session.last_request = dict(request_tokens)
            self._save_locked()

    def last_request(self) -> dict[str, int]:
        """The make-up of the latest answer's last request; NO_REQUEST before any answer."""
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return dict(NO_REQUEST)
            return dict(session.last_request)

    def text_meter(self) -> TextMeter:
        """The meter an answer's requests report to: it counts for the conversation as it is
        now."""
        with self._lock:
            return _ConversationTextMeter(store=self, session_id=self._session_locked().id)

    def count_text_sent(self, *, session_id: str, pieces: tuple[TextPiece, ...]) -> None:
        """Adds the pieces not counted before. Saved with the conversation when its turn ends."""
        with self._lock:
            session = self._existing_session_locked()
            if session is None or session.id != session_id:
                return
            for piece in pieces:
                if piece.digest in session.counted_text_pieces:
                    continue
                session.counted_text_pieces.add(piece.digest)
                session.text_sent_bytes += piece.size_bytes

    def count_text_received(self, *, session_id: str, size_bytes: int) -> None:
        if not isinstance(size_bytes, int) or isinstance(size_bytes, bool) or size_bytes < 0:
            raise ValueError("Text received is a count of bytes")
        with self._lock:
            session = self._existing_session_locked()
            if session is None or session.id != session_id:
                return
            session.text_received_bytes += size_bytes

    def text_counts(self) -> dict[str, int]:
        """{sent_bytes, received_bytes} for the conversation; NO_TEXT when there is none."""
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return dict(NO_TEXT)
            return {"sent_bytes": session.text_sent_bytes, "received_bytes": session.text_received_bytes}

    def live_mark(self) -> str:
        """Changes whenever what the chat shows changes: views load it again (step 5). A chat
        nobody used yet shows what an empty one does, so starting it changes no mark (2026-11-15:
        the history meter's read started it, and every view loaded the chat again a second after
        it opened)."""
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                session = _new_chat_session()
            parts: list[object] = [
                len(session.messages), len(session.summaries), session.held_back_until, session.history_start,
                session.is_summarizing,
            ]
            if session.messages:
                last = session.messages[-1]
                parts.extend([last["id"], last["status"], len(last["content"]), len(last["thinking"]),
                              len(session.activities[last["id"]])])
            return ":".join(str(part) for part in parts)

    def is_streaming(self, *, turn_id: str) -> bool:
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return False
            return any(message['id'] == turn_id and message['status'] == 'streaming'
                       for message in session.messages)

    def fail_turn(self, *, turn_id: str, error: str) -> None:
        self._validate_message_text(turn_id, label="turn_id")
        self._validate_message_text(error, label="error")
        with self._lock:
            message = self._require_streaming_turn_locked(self._require_session_locked(), turn_id)
            message["status"] = "error"
            message["error"] = error
            self._save_locked()

    def synchronize_disclosure_boundary(self, *, disclosure: HistoryDisclosure) -> bool:
        """Retain the display transcript, but never replay a previous disclosure context:
        the history resets when the privacy rules change or a note the AI could see has
        become private (also while MetaList was stopped: the notes it could see are saved).
        A new note, a deleted one or one made visible changes nothing the AI saw (the
        maintainer, 2026-10-30). True when it reset."""
        if not isinstance(disclosure, HistoryDisclosure) or disclosure.policy_key == "":
            raise ValueError("A disclosure boundary is required")
        with self._lock:
            session = self._session_locked()
            is_reset = session.disclosure_policy_key != disclosure.policy_key
            if not session.permitted_note_ids.isdisjoint(disclosure.hidden_note_ids):
                # A note the AI could see at the last turn is private now.
                is_reset = True
            if is_reset:
                # The summary drew on the turns it replaced, so it goes with them.
                session.history_start = len(session.messages)
                session.held_back_until = len(session.messages)
                session.active_summary = None
                session.disclosure_policy_key = disclosure.policy_key
            is_changed = any((is_reset, session.permitted_note_ids != disclosure.permitted_note_ids))
            session.permitted_note_ids = disclosure.permitted_note_ids
            if is_changed and session.messages:
                self._save_locked()
            return is_reset

    def provider_messages(self) -> list[dict[str, str]]:
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return []
            messages = session.messages
            assert len(messages) % _MESSAGES_PER_TURN == 0, "AI chat history must contain complete turn pairs"
            provider_messages: list[dict[str, str]] = []
            if session.active_summary is not None:
                assert session.active_summary.position == session.history_start, "the summary ends where the turns start"
                provider_messages.append(summary_message(session.active_summary.content))
            for index in range(session.history_start, len(messages), _MESSAGES_PER_TURN):
                provider_messages.extend(_turn_as_sent(messages, index))
            return provider_messages

    def summary_source(self) -> SummarySource:
        """The summary and the turns the model sees directly, for making a new summary.
        A turn being answered is left out: it is never summarized."""
        with self._lock:
            session = self._session_locked()
            messages = session.messages
            end = len(messages)
            if end > 0 and messages[-1]["status"] == "streaming":
                end -= _MESSAGES_PER_TURN
            summary = ""
            if session.active_summary is not None:
                summary = session.active_summary.content
            turns = [
                TurnToSummarize(messages=_turn_as_sent(messages, index),
                                actions=_turn_actions(session, messages[index + 1]))
                for index in range(session.history_start, end, _MESSAGES_PER_TURN)
            ]
            return SummarySource(summary=summary, turns=turns, history_start=session.history_start,
                                 session_id=session.id)

    def apply_summary(self, *, content: str, turn_count: int, history_start: int, session_id: str) -> bool:
        """Replace the summary and the first turn_count turns the model sees with a new
        summary. False, changing nothing, when the chat was cleared or its history moved
        since summary_source() (a privacy change held it all back): that summary must not
        be sent."""
        self._validate_message_text(content, label="summary")
        if not isinstance(turn_count, int) or isinstance(turn_count, bool) or turn_count < 1:
            raise ValueError("A summary replaces at least one turn")
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return False
            if session.id != session_id or session.history_start != history_start:
                return False
            position = history_start + turn_count * _MESSAGES_PER_TURN
            if position > len(session.messages) or session.messages[position - 1]["status"] == "streaming":
                raise RuntimeError("A summary cannot replace the turn being answered")
            summary = ChatSummary(id=str(uuid4()), content=content, position=position)
            session.summaries.append(summary)
            session.active_summary = summary
            session.history_start = position
            self._save_locked()
            return True

    def begin_summary(self) -> bool:
        """Start making a summary on request; False when a turn is being answered or
        a summary is already being made."""
        with self._lock:
            session = self._session_locked()
            if session.is_summarizing or any(message["status"] == "streaming" for message in session.messages):
                return False
            session.is_summarizing = True
            return True

    def is_summarizing(self) -> bool:
        with self._lock:
            session = self._existing_session_locked()
            return session is not None and session.is_summarizing

    def end_summary(self) -> None:
        with self._lock:
            session = self._existing_session_locked()
            # Clear Chat may have removed the conversation meanwhile.
            if session is None:
                return
            if not session.is_summarizing:
                raise RuntimeError("No summary is being made")
            session.is_summarizing = False

    def summary_content(self, *, summary_id: str) -> str | None:
        """A summary's text for Copy Response; None when the chat has no such summary."""
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return None
            for summary in session.summaries:
                if summary.id == summary_id:
                    return summary.content
            return None

    def earlier_actions(self) -> list[dict[str, object]]:
        """What the agent did for each completed answer the model still sees, in the
        order of provider_messages(): {answer, question, actions}. Failed requests
        appear in provider_messages() with their explanation but have no record here."""
        with self._lock:
            session = self._existing_session_locked()
            if session is None:
                return []
            messages = session.messages
            session_action_logs = session.action_logs
            earlier: list[dict[str, object]] = []
            for index in range(session.history_start, len(messages), _MESSAGES_PER_TURN):
                user_message, assistant_message = messages[index], messages[index + 1]
                if assistant_message["status"] != "complete":
                    continue
                if assistant_message["id"] not in session_action_logs:
                    raise RuntimeError("Completed AI answer has no action log")
                earlier.append({
                    "answer": len(earlier) + 1,
                    "question": user_message["content"][:_ACTION_LOG_QUESTION_CHARACTERS],
                    "actions": [dict(action) for action in session_action_logs[assistant_message["id"]]],
                })
            return earlier

    def _require_session_locked(self) -> _ChatSession:
        session = self._existing_session_locked()
        if session is None:
            raise RuntimeError("AI chat session missing")
        return session

    @staticmethod
    def _require_streaming_turn_locked(session: _ChatSession, turn_id: str) -> dict[str, str]:
        for message in session.messages:
            if message["id"] != turn_id:
                continue
            if message["role"] != "assistant":
                raise RuntimeError("AI turn id does not identify an assistant message")
            if message["status"] != "streaming":
                raise RuntimeError("AI turn is not streaming")
            return message
        raise RuntimeError("AI streaming turn missing")

    @staticmethod
    def _validate_message_text(value: str, *, label: str) -> None:
        if not isinstance(label, str) or label == "":
            raise ValueError("label must be a non-empty string")
        if not isinstance(value, str) or value.strip() == "":
            raise ValueError(f"{label} must be a non-empty string")
        if len(value) > _MAX_MESSAGE_CHARACTERS:
            raise ValueError(f"{label} exceeds {_MAX_MESSAGE_CHARACTERS} characters")


def _encryption_service(*, token: str, explicit_service: EncryptionService | None):
    if explicit_service is not None:
        if explicit_service.dek is None:
            raise RuntimeError("explicit encryption service must have an active DEK")
        return explicit_service
    if token:
        return get_encryption_service_with_token(token)
    return get_encryption_service()


# --- The conversation as saved -------------------------------------------------------------
# A JSON object; SAVED_FORMAT names its shape, for a later change to it to read. Format 2
# (2026-11-13) adds each answer's web pages; format 1 saved none, so its answers have none.
# Format 3 (2026-11-27) adds how much text was sent and received; an earlier format saved no
# count, so its conversation counts from when it is next used.
SAVED_FORMAT = 3
_FORMAT_WITHOUT_WEB_REFERENCES = 1
_FORMAT_WITHOUT_TEXT_COUNTS = 2
_SAVED_KEYS_FORMAT_1 = frozenset({
    "format", "id", "messages", "activities", "action_logs", "history_start", "disclosure_policy_key",
    "permitted_note_ids", "summaries", "active_summary_id", "held_back_until", "last_request",
})
_SAVED_KEYS_FORMAT_2 = _SAVED_KEYS_FORMAT_1 | {"web_references"}
_TEXT_COUNT_KEYS = frozenset({"text_sent_bytes", "text_received_bytes", "counted_text_pieces"})
_SAVED_KEYS = _SAVED_KEYS_FORMAT_2 | _TEXT_COUNT_KEYS
_SAVED_KEYS_BY_FORMAT = {
    _FORMAT_WITHOUT_WEB_REFERENCES: _SAVED_KEYS_FORMAT_1,
    _FORMAT_WITHOUT_TEXT_COUNTS: _SAVED_KEYS_FORMAT_2,
    SAVED_FORMAT: _SAVED_KEYS,
}
_WEB_REFERENCE_FIELDS = ("evidence_id", "final_url", "title", "source_kind", "source_page_evidence_id")
_WEB_SOURCE_KINDS: dict[str, Literal["opened_page", "page_link"]] = {
    "opened_page": "opened_page", "page_link": "page_link",
}
# What an answer the server stopped during says (a restart, an upgrade, a crash).
INTERRUPTED_ERROR = "MetaList stopped before this answer finished. Ask again to get one."


def _saved_session(session: _ChatSession) -> dict[str, object]:
    active_summary_id = None
    if session.active_summary is not None:
        active_summary_id = session.active_summary.id
    return {
        "format": SAVED_FORMAT,
        "id": session.id,
        "messages": session.messages,
        "activities": session.activities,
        "action_logs": session.action_logs,
        "history_start": session.history_start,
        "disclosure_policy_key": session.disclosure_policy_key,
        "permitted_note_ids": sorted(session.permitted_note_ids),
        "summaries": [{"id": summary.id, "content": summary.content, "position": summary.position}
                      for summary in session.summaries],
        "active_summary_id": active_summary_id,
        "held_back_until": session.held_back_until,
        "last_request": session.last_request,
        "web_references": session.web_references,
        "text_sent_bytes": session.text_sent_bytes,
        "text_received_bytes": session.text_received_bytes,
        "counted_text_pieces": sorted(session.counted_text_pieces),
    }


def _web_reference_saved(reference: WebCitationReference) -> dict[str, str]:
    return {field: getattr(reference, field) for field in _WEB_REFERENCE_FIELDS}


def _web_reference_from_saved(saved: dict[str, str]) -> WebCitationReference:
    assert set(saved) == set(_WEB_REFERENCE_FIELDS), "a saved web reference has every field"
    if saved["source_kind"] not in _WEB_SOURCE_KINDS:
        raise RuntimeError(f"A saved web reference has an unknown kind: {saved['source_kind']}")
    return WebCitationReference(evidence_id=saved["evidence_id"], final_url=saved["final_url"],
                                title=saved["title"], source_kind=_WEB_SOURCE_KINDS[saved["source_kind"]],
                                source_page_evidence_id=saved["source_page_evidence_id"])


def _saved_web_references(saved: dict[str, object], messages: list[dict[str, str]]) -> dict[str, list[dict[str, str]]]:
    """Each answer's web pages; none for an answer saved in format 1, which kept none."""
    if saved["format"] == _FORMAT_WITHOUT_WEB_REFERENCES:
        return {message["id"]: [] for message in messages if message["role"] == "assistant"}
    web_references = saved["web_references"]
    assert isinstance(web_references, dict), "saved web references are by message id"
    for references in web_references.values():
        for reference in references:
            _web_reference_from_saved(reference)
    return web_references


def _saved_text_counts(saved: dict[str, object]) -> tuple[int, int, set[str]]:
    """(sent, received, the pieces counted); nothing for a chat saved before text was counted."""
    if saved["format"] in {_FORMAT_WITHOUT_WEB_REFERENCES, _FORMAT_WITHOUT_TEXT_COUNTS}:
        return 0, 0, set()
    sent, received, pieces = saved["text_sent_bytes"], saved["text_received_bytes"], saved["counted_text_pieces"]
    assert isinstance(sent, int) and isinstance(received, int) and sent >= 0 and received >= 0, \
        "saved text counts are counts of bytes"
    assert isinstance(pieces, list) and all(isinstance(piece, str) for piece in pieces), \
        "the saved pieces counted are digests"
    return sent, received, set(pieces)


def _session_from_saved(saved: object) -> _ChatSession:
    """The saved conversation, an answer still streaming when it was saved as interrupted, and
    no summary being made (that work ended with the server)."""
    if not isinstance(saved, dict):
        raise RuntimeError("The saved AI conversation does not have the expected shape")
    if saved["format"] not in _SAVED_KEYS_BY_FORMAT:
        raise RuntimeError(f"The saved AI conversation has format {saved['format']}, not {SAVED_FORMAT}")
    if set(saved) != _SAVED_KEYS_BY_FORMAT[saved["format"]]:
        raise RuntimeError("The saved AI conversation does not have the expected shape")
    text_sent_bytes, text_received_bytes, counted_text_pieces = _saved_text_counts(saved)
    messages = saved["messages"]
    assert isinstance(messages, list) and len(messages) % _MESSAGES_PER_TURN == 0, "saved turns come in pairs"
    for message in messages:
        if message["status"] == "streaming":
            message["status"] = "error"
            message["error"] = INTERRUPTED_ERROR
    summaries = [ChatSummary(id=summary["id"], content=summary["content"], position=summary["position"])
                 for summary in saved["summaries"]]
    active = [summary for summary in summaries if summary.id == saved["active_summary_id"]]
    assert len(active) == int(saved["active_summary_id"] is not None), "the active summary is one of the summaries"
    active_summary = None
    if active:
        active_summary = active[0]
    return _ChatSession(
        id=saved["id"], messages=messages, activities=saved["activities"], action_logs=saved["action_logs"],
        history_start=saved["history_start"], disclosure_policy_key=saved["disclosure_policy_key"],
        permitted_note_ids=frozenset(saved["permitted_note_ids"]), summaries=summaries,
        active_summary=active_summary, held_back_until=saved["held_back_until"], is_summarizing=False,
        last_request=saved["last_request"], web_references=_saved_web_references(saved, messages),
        text_sent_bytes=text_sent_bytes, text_received_bytes=text_received_bytes,
        counted_text_pieces=counted_text_pieces,
    )


ai_chat_store = AiChatSessionStore()
