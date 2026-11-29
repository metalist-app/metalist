"""What the phone is not offered (docs/ready-to-build/phone-same-app.md §2): editing tag relationships
and rules, managing vaults, creating reminders and AI keys. The phone says it is one (the
X-Metalist-Phone header, session-auth.js) and the server refuses it these routes. A guard against
the phone app's own mistakes, not a security boundary: a desktop may use them (§10)."""

from __future__ import annotations

import re

PHONE_HEADER = "x-metalist-phone"
PHONE_REFUSAL = "Not available on the phone"

_REFUSED_ON_PHONE = tuple((method, re.compile(pattern)) for method, pattern in (
    ("POST", r"/ontology/rules"),
    ("PUT", r"/ontology/rules/[^/]+"),
    ("DELETE", r"/ontology/rules/[^/]+"),
    ("POST", r"/ontology/(rename|delete)-tag"),
    ("POST", r"/reminders"),
    ("POST", r"/auth/namespaces/.+"),
    ("PUT", r"/ai/[^/]+/credential"),
    ("DELETE", r"/ai/[^/]+/credential"),
    ("POST", r"/ai/[^/]+/credential/check"),
    ("POST", r"/ai/openai/cost/reset"),
))


def refuses_phone(*, method: str, route_path: str) -> bool:
    """Whether a phone is refused this request; route_path is the path after the API prefix."""
    if not route_path.startswith("/"):
        raise ValueError(f"a route path starts with /, not {route_path!r}")
    return any(method == refused_method and pattern.fullmatch(route_path) is not None
               for refused_method, pattern in _REFUSED_ON_PHONE)
