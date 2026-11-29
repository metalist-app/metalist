"""What the phone is not offered (docs/ready-to-build/phone-same-app.md §2, §9): the server refuses a
phone editing tag relationships and rules, managing vaults, creating reminders and AI keys; every
other route, editing notes included, is open to it."""
from __future__ import annotations

import pytest

from app.api.phone_client import refuses_phone


@pytest.mark.parametrize(("method", "route_path"), [
    ("POST", "/ontology/rules"),
    ("PUT", "/ontology/rules/rule-1"),
    ("DELETE", "/ontology/rules/rule-1"),
    ("POST", "/ontology/rename-tag"),
    ("POST", "/ontology/delete-tag"),
    ("POST", "/reminders"),
    ("POST", "/auth/namespaces/open"),
    ("POST", "/auth/namespaces/delete"),
    ("PUT", "/ai/openai/credential"),
    ("DELETE", "/ai/anthropic/credential"),
    ("POST", "/ai/openai/credential/check"),
    ("POST", "/ai/openai/cost/reset"),
])
def test_the_phone_is_refused_what_it_is_not_offered(method: str, route_path: str) -> None:
    assert refuses_phone(method=method, route_path=route_path)


@pytest.mark.parametrize(("method", "route_path"), [
    ("PUT", "/notes/note-1/save"),
    ("POST", "/notes/view"),
    ("GET", "/ontology/rules"),
    ("POST", "/reminders/reminder-1/done"),
    ("POST", "/ai/chat"),
    ("GET", "/auth/status"),
])
def test_everything_else_is_open_to_the_phone(method: str, route_path: str) -> None:
    assert not refuses_phone(method=method, route_path=route_path)


def test_a_route_path_starts_with_a_slash() -> None:
    with pytest.raises(ValueError):
        refuses_phone(method="POST", route_path="reminders")
