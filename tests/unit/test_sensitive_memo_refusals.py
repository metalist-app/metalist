"""A memo that refuses an entry says so (2026-11-26).

A memo of private data measures each entry and keeps none over its limit. That was silent: in a
vault with many tag rules the tag suggestions' entries were all refused, because the rules they
referred to were counted into them, and every list was worked out from scratch with nothing in
the log to show it."""

from __future__ import annotations

import pytest

import app.api.routes.ontology as ontology_routes
from app.security import sensitive_cache
from app.security.sensitive_cache import SensitiveMemo, Uncounted
from app.services.resource_limits import retained_bytes
from app.services.tag_ontology import compile_rules, parse_rules_text

_SMALL_LIMIT_BYTES = 1024
_TOO_LARGE = "x" * (_SMALL_LIMIT_BYTES * 2)
_MANY_RULES = 400


@pytest.fixture
def logged(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, dict[str, object]]]:
    events: list[tuple[str, str, dict[str, object]]] = []
    monkeypatch.setattr(
        sensitive_cache.safe_log, "log_event", lambda level, event, **fields: events.append((level, event, fields)),
    )
    return events


def test_an_entry_over_the_limit_is_not_kept_and_is_logged_once(logged: list) -> None:
    memo = SensitiveMemo(name="test", maxsize=4, max_bytes=_SMALL_LIMIT_BYTES)

    memo.store("first", _TOO_LARGE)
    memo.store("second", _TOO_LARGE)

    assert memo.lookup("first") == (False, None)
    assert len(logged) == 1, "said once, not at every request"
    level, event, fields = logged[0]
    assert (level, event, fields["memo"], fields["limit_bytes"]) == ("WARNING", "memo.entry_refused", "test", _SMALL_LIMIT_BYTES)
    assert fields["entry_bytes"] > _SMALL_LIMIT_BYTES


def test_an_entry_within_the_limit_is_kept_without_a_word(logged: list) -> None:
    memo = SensitiveMemo(name="test", maxsize=4, max_bytes=_SMALL_LIMIT_BYTES)

    memo.store("key", "small")

    assert memo.lookup("key") == (True, "small")
    assert logged == []


def test_a_memo_needs_a_name_the_log_knows() -> None:
    with pytest.raises(ValueError, match="not a memo the log knows"):
        SensitiveMemo(name="made up", maxsize=4, max_bytes=_SMALL_LIMIT_BYTES)


def test_what_an_entry_holds_uncounted_does_not_put_it_over_the_limit(logged: list) -> None:
    memo = SensitiveMemo(name="test", maxsize=4, max_bytes=_SMALL_LIMIT_BYTES)

    memo.store("key", ("small", Uncounted(_TOO_LARGE)))

    found, kept = memo.lookup("key")
    assert found and kept[1].value is _TOO_LARGE
    assert logged == []


def test_a_related_tags_order_does_not_count_the_rules_it_was_made_from() -> None:
    """The Tag Relationships field's suggestions: kept per focus tag, with the rules they came from."""
    rules = compile_rules(
        rules=parse_rules_text(
            text="".join(f"tag-{number} => group-{number % 7}\n" for number in range(_MANY_RULES)), filename="test",
        ),
        filename="test",
    )
    order = ontology_routes._RelatedOrder(
        index_revision=1, shared=Uncounted(rules), linked=("kefir",), named_alike=(), by_use=("dairy",),
    )

    assert retained_bytes(order) < retained_bytes(rules)
    assert order.shared.value is rules
