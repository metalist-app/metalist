"""The vault's one AI conversation as every view follows it (multi-view editing step 5): what its
own address answers (`GET /ai/chat/live`), and what comes with a view's status check, so a page with
nothing going on in the chat asks nothing of its own (docs/design/hosted-search-stall.md, "One
status check a second")."""

from __future__ import annotations

from app.services.ai_chat import ai_chat_store
from app.services.ai_chat_live import ai_chat_live
from app.services.edit_locks import edit_locks


def chat_as_followed(*, view_id: str) -> dict[str, object]:
    """A mark that changes when what the chat shows changes, the questions waiting, whether an
    answer is being written, the AI's question, and a question another view is typing."""
    return {
        **ai_chat_live.state(view_id=view_id),
        "mark": ai_chat_store.live_mark(),
        "composer": edit_locks.composer_for(view_id=view_id),
    }
