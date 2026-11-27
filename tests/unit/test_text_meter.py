"""How much text a conversation has sent and received (docs/ui/ai-chat.md, "How much text a
chat has sent"): each piece of text counts once, the count is saved with the conversation,
a summary of a long chat does not reset it, and Clear Chat ends it."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest
from pydantic import BaseModel

from app.contracts import produces
from app.db.ai_chat_sql import fetch_ai_chat_row, upsert_ai_chat_row
from app.db.session import begin_writer
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services.agent.ai_send import send_structured, send_text_stream, send_tool_turn
from app.services.agent.context import AgentContextBuilder
from app.services.agent.inference import InferenceResponse
from app.services.agent.note_aliases import NoteAliases
from app.services.agent.skill_settings import DEFAULT_AGENT_SKILLS
from app.services.agent.text_meter import EARLIER_ACTIONS_HEADER, NOT_COUNTED, TextPiece, pieces_sent, text_bytes
from app.services.agent.web_settings import AgentWebSettings
from app.services.ai_chat import NO_TEXT, SAVED_FORMAT, AiChatSessionStore
from test_agent_scoped_runtime import _snapshot

INSTRUCTIONS = {"role": "system", "content": "You answer questions about the user's notes."}
QUESTION = {"role": "user", "content": "Summarize my Lisbon notes"}
ASKS_TO_READ = {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "name": "read", "arguments": "{}"}]}
NOTE_READ = {"role": "tool", "tool_call_id": "c1", "name": "read", "content": "Tram 28, custard tarts. Café."}
ANSWER = {"role": "assistant", "content": "Trams and tarts."}
FOLLOW_UP = {"role": "user", "content": "And Porto?"}
REQUEST = {"total": 900, "instructions": 500, "history": 100, "this_turn": 300}
PREVIOUS_FORMAT = 2


def _size(*messages: dict[str, object]) -> int:
    return sum(len(str(message["content"]).encode("utf-8")) for message in messages)


@pytest.fixture
def vault(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    set_encryption_required(False)
    try:
        yield
    finally:
        clear_encryption_key()
        set_encryption_required(False)
        SafeSession.use_file_db()


def _restarted() -> AiChatSessionStore:
    store = AiChatSessionStore()
    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:text_meter"):
            store.bootstrap(connection=session.connection())
    finally:
        session.close()
    return store


def _answered(store: AiChatSessionStore, question: str, answer: str) -> None:
    turn = store.start_turn(user_content=question, provider="openai", model="gpt-5.6-sol")
    store.complete_turn(turn_id=turn, final_content=answer, actions=[], request_tokens=REQUEST)


def test_a_piece_is_a_user_or_tool_message_counted_in_bytes() -> None:
    pieces = pieces_sent([INSTRUCTIONS, QUESTION, ASKS_TO_READ, NOTE_READ])

    assert [piece.size_bytes for piece in pieces] == [_size(QUESTION), _size(NOTE_READ)]
    # Bytes, not characters: é is two.
    assert text_bytes("Café") == len("Café") + 1
    assert pieces_sent([QUESTION]) == pieces_sent([dict(QUESTION)])
    assert isinstance(pieces[0], TextPiece)
    assert pieces[0].digest != pieces[1].digest


def test_the_agents_record_of_its_earlier_answers_is_not_new_text() -> None:
    """It goes along with every question, one answer longer each time (context.py)."""
    record = {"role": "user", "content": EARLIER_ACTIONS_HEADER + '{"answers": [{"answer": 1}]}'}

    assert pieces_sent([INSTRUCTIONS, record, FOLLOW_UP]) == pieces_sent([FOLLOW_UP])
    messages = AgentContextBuilder().build_agent_messages(
        canonical_messages=[QUESTION, ANSWER, FOLLOW_UP], skills=DEFAULT_AGENT_SKILLS,
        web_settings=AgentWebSettings(mode="none"), snapshot=_snapshot(large_tail=False), available_urls=(),
        note_aliases=NoteAliases.from_snapshot(_snapshot(large_tail=False)),
        earlier_actions=[{"answer": 1, "question": "Summarize", "actions": []}],
    )
    sent = [message for message in messages if message["role"] == "user"]
    assert any(str(message["content"]).startswith(EARLIER_ACTIONS_HEADER) for message in sent)
    assert len(pieces_sent(messages)) == len(sent) - 1


def test_a_question_answered_in_several_steps_counts_each_piece_once(vault) -> None:
    store = AiChatSessionStore()
    assert store.text_counts() == NO_TEXT
    meter = store.text_meter()

    # Step 1 sends the question; step 2 sends it again with the note that was read.
    meter.sent([INSTRUCTIONS, QUESTION])
    meter.received("read{}")
    meter.sent([INSTRUCTIONS, QUESTION, ASKS_TO_READ, NOTE_READ])
    meter.received(str(ANSWER["content"]))

    assert store.text_counts() == {"sent_bytes": _size(QUESTION, NOTE_READ),
                                   "received_bytes": len("read{}") + _size(ANSWER)}


def test_a_later_message_adds_only_what_is_new(vault) -> None:
    store = AiChatSessionStore()
    meter = store.text_meter()
    meter.sent([INSTRUCTIONS, QUESTION, ASKS_TO_READ, NOTE_READ])

    # The earlier turn goes along with the next question; a retry sends everything again.
    later = [INSTRUCTIONS, QUESTION, ANSWER, FOLLOW_UP]
    store.text_meter().sent(later)
    store.text_meter().sent(later)

    assert store.text_counts()["sent_bytes"] == _size(QUESTION, NOTE_READ, FOLLOW_UP)


def test_the_count_survives_a_restart_and_what_was_counted_stays_counted(vault) -> None:
    store = AiChatSessionStore()
    meter = store.text_meter()
    meter.sent([INSTRUCTIONS, QUESTION, NOTE_READ])
    meter.received(str(ANSWER["content"]))
    _answered(store, str(QUESTION["content"]), str(ANSWER["content"]))
    counted = store.text_counts()
    assert counted["sent_bytes"] > 0

    after = _restarted()

    assert after.text_counts() == counted
    after.text_meter().sent([INSTRUCTIONS, QUESTION, ANSWER, FOLLOW_UP])
    assert after.text_counts()["sent_bytes"] == counted["sent_bytes"] + _size(FOLLOW_UP)


def test_a_summary_of_a_long_chat_does_not_reset_the_count(vault) -> None:
    store = AiChatSessionStore()
    store.text_meter().sent([QUESTION, NOTE_READ])
    _answered(store, str(QUESTION["content"]), str(ANSWER["content"]))
    counted = store.text_counts()

    source = store.summary_source()
    assert store.apply_summary(content="They asked about Lisbon.", turn_count=1,
                               history_start=source.history_start, session_id=source.session_id)

    assert store.text_counts() == counted
    assert _restarted().text_counts() == counted


def test_clear_chat_ends_the_count_with_the_conversation(vault) -> None:
    store = AiChatSessionStore()
    before_clear = store.text_meter()
    before_clear.sent([QUESTION, NOTE_READ])
    _answered(store, str(QUESTION["content"]), str(ANSWER["content"]))

    store.clear()

    assert store.text_counts() == NO_TEXT
    assert _restarted().text_counts() == NO_TEXT
    # An answer still on its way when the chat was cleared adds nothing to the new chat.
    before_clear.sent([FOLLOW_UP])
    before_clear.received("late")
    assert store.text_counts() == NO_TEXT
    # In the new chat the same text is new text again.
    store.text_meter().sent([QUESTION])
    assert store.text_counts()["sent_bytes"] == _size(QUESTION)


def test_a_chat_saved_before_text_was_counted_still_opens_and_counts_from_then(vault) -> None:
    """Format 2 (before 2026-11-27) kept no count: the chat opens, and counts what is sent from now on."""
    store = AiChatSessionStore()
    _answered(store, str(QUESTION["content"]), str(ANSWER["content"]))
    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:text_meter"):
            saved = json.loads(str(fetch_ai_chat_row(session.connection())["state_json"]))
    finally:
        session.close()
    assert saved["format"] == SAVED_FORMAT
    for key in ("text_sent_bytes", "text_received_bytes", "counted_text_pieces"):
        del saved[key]
    saved["format"] = PREVIOUS_FORMAT
    with begin_writer() as connection:
        upsert_ai_chat_row(connection, state_json=json.dumps(saved), state_encryption_nonce=None,
                           state_encryption_tag=None, updated_at=datetime.now(timezone.utc))

    opened = _restarted()

    assert opened.snapshot() == store.snapshot()
    assert opened.text_counts() == NO_TEXT
    opened.text_meter().sent([FOLLOW_UP])
    assert opened.text_counts()["sent_bytes"] == _size(FOLLOW_UP)


class _Reply(BaseModel):
    summary: str


class _Model:
    """An adapter that answers with fixed text."""

    async def infer_structured(self, **_request) -> InferenceResponse:
        return InferenceResponse(content='{"summary": "Trams."}', thinking="thought", usage={}, attempts=[])

    async def stream_text(self, **_request):
        yield {"type": "thinking_delta", "text": "thinking"}
        yield {"type": "content_delta", "text": "Trams "}
        yield {"type": "content_delta", "text": "and tarts."}
        yield {"type": "done", "usage": {}}

    async def stream_tool_turn(self, **_request):
        yield {"type": "provider_started"}
        yield {"type": "tool_call", "id": "c1", "name": "read", "arguments": '{"id": 7}'}
        yield {"type": "content_delta", "text": "Reading."}
        yield {"type": "done", "usage": {}, "finish_reason": "tool_calls"}


def _disclosable(*messages: dict[str, object]) -> list[dict[str, object]]:
    return produces(list(messages), "cloud_disclosable")


async def _drain(stream) -> None:
    async for _event in stream:
        pass


def test_every_way_of_sending_counts_what_it_sends_and_what_comes_back(vault) -> None:
    async def run() -> dict[str, int]:
        store = AiChatSessionStore()
        meter = store.text_meter()
        send = {"base_url": "http://model.test", "model": "m", "thinking_level": "low"}
        await send_structured(_Model(), **send, messages=_disclosable(INSTRUCTIONS, QUESTION),
                              response_model=_Reply, on_progress=lambda _progress: None, text_meter=meter)
        await _drain(send_text_stream(_Model(), **send, messages=_disclosable(INSTRUCTIONS, NOTE_READ),
                                      on_request=lambda _request: None, text_meter=meter))
        await _drain(send_tool_turn(_Model(), **send, messages=_disclosable(INSTRUCTIONS, FOLLOW_UP), tools=(),
                                    on_request=lambda _request: None, text_meter=meter))
        return store.text_counts()

    counts = asyncio.run(run())

    assert counts["sent_bytes"] == _size(QUESTION, NOTE_READ, FOLLOW_UP)
    # The answers and the tools asked for; not the model's thinking.
    assert counts["received_bytes"] == sum(map(len, ['{"summary": "Trams."}', "Trams and tarts.", 'read{"id": 7}Reading.']))


def test_text_that_belongs_to_no_conversation_is_not_counted(vault) -> None:
    async def run() -> dict[str, int]:
        store = AiChatSessionStore()
        send = {"base_url": "http://model.test", "model": "m", "thinking_level": "low"}
        await _drain(send_text_stream(_Model(), **send, messages=_disclosable(INSTRUCTIONS, QUESTION),
                                      on_request=lambda _request: None, text_meter=NOT_COUNTED))
        return store.text_counts()

    assert asyncio.run(run()) == NO_TEXT


def test_a_stream_that_is_stopped_counts_what_had_arrived(vault) -> None:
    async def run() -> dict[str, int]:
        store = AiChatSessionStore()
        send = {"base_url": "http://model.test", "model": "m", "thinking_level": "low"}
        stream = send_text_stream(_Model(), **send, messages=_disclosable(QUESTION),
                                  on_request=lambda _request: None, text_meter=store.text_meter())
        async for event in stream:
            if event["type"] == "content_delta":
                break
        await stream.aclose()
        return store.text_counts()

    assert asyncio.run(run()) == {"sent_bytes": _size(QUESTION), "received_bytes": len("Trams ")}
