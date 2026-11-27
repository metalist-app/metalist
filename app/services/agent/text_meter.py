"""How much text a conversation has sent to its AI and received from it
(docs/ui/ai-chat.md, "How much text a chat has sent").

Each piece of text counts once. A piece is one message MetaList wrote for the model: the
question with the view, a note or page that was read, a batch of notes. The instructions
(system messages) are MetaList's own text, the same every time, and are not counted; the
model's own messages sent back to it were counted as received, and so was what its record
of its earlier answers is made from. A piece sent again (the history with the next question,
a retry, a note read twice) is the same text and adds nothing: pieces are told apart by a
digest of their text, kept with the conversation.
"""

from __future__ import annotations

import hashlib
from collections.abc import AsyncGenerator, AsyncIterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol

# The roles whose text MetaList sends as new text: the user's side and what tools read.
_SENT_ROLES = frozenset({"user", "tool"})
# Enough of a SHA-256 digest to tell a conversation's pieces apart (64 bits).
_DIGEST_HEX_CHARACTERS = 16
_TEXT_ENCODING = "utf-8"
# How the agent's own record of its earlier answers opens (context.py). It goes along with
# every question, one answer longer each time: like the earlier turns it stands for, it is
# not new text.
EARLIER_ACTIONS_HEADER = "EARLIER_ACTIONS\n"


@dataclass(frozen=True, slots=True)
class TextPiece:
    digest: str
    size_bytes: int


def text_bytes(text: str) -> int:
    if not isinstance(text, str):
        raise TypeError("Text is counted as a string")
    return len(text.encode(_TEXT_ENCODING))


def pieces_sent(messages: Sequence[Mapping[str, object]]) -> tuple[TextPiece, ...]:
    """The pieces of text a request sends, in order: one per user or tool message."""
    pieces = []
    for message in messages:
        if message["role"] not in _SENT_ROLES:
            continue
        content = message["content"]
        if not isinstance(content, str):
            raise TypeError("A message sent to the model has text content")
        if content.startswith(EARLIER_ACTIONS_HEADER):
            continue
        encoded = content.encode(_TEXT_ENCODING)
        pieces.append(TextPiece(digest=hashlib.sha256(encoded).hexdigest()[:_DIGEST_HEX_CHARACTERS],
                                size_bytes=len(encoded)))
    return tuple(pieces)


class TextMeter(Protocol):
    """Told of every request a conversation sends and of the text that comes back."""

    def sent(self, messages: Sequence[Mapping[str, object]]) -> None: ...

    def received(self, text: str) -> None: ...


class _NotCounted:
    """For text that belongs to no conversation's count: a title suggested for an export, and
    a long chat's summary, which sends back only what was counted when it was first sent."""

    def sent(self, messages: Sequence[Mapping[str, object]]) -> None:
        pieces_sent(messages)

    def received(self, text: str) -> None:
        text_bytes(text)


NOT_COUNTED: TextMeter = _NotCounted()

_CONTENT_DELTA = "content_delta"
_TOOL_CALL = "tool_call"


def _event_text(event: Mapping[str, object]) -> str:
    """What the model wrote in one stream event: answer text, or a tool it asks for."""
    if event["type"] == _CONTENT_DELTA:
        return str(event["text"])
    if event["type"] == _TOOL_CALL:
        return str(event["name"]) + str(event["arguments"])
    return ""


async def metered_stream(
    stream: AsyncIterator[dict[str, object]], meter: TextMeter,
) -> AsyncIterator[dict[str, object]]:
    """The provider's stream, its text counted as received once it ends, however it ends:
    what arrived before a failure or a Stop was received all the same."""
    received = []
    try:
        async for event in stream:
            received.append(_event_text(event))
            yield event
    finally:
        meter.received("".join(received))
        # Stopped before its end: the provider's stream is closed with this one.
        if isinstance(stream, AsyncGenerator):
            await stream.aclose()
