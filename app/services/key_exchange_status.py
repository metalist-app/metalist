"""Whether this install's connections use post-quantum key exchange, and what to say when they
don't (docs/ready-to-build/post-quantum-key-exchange.md, sections 3 and 6).

Read from a handshake in memory (app/security/tls_key_exchange.py), never from version numbers:
the same OpenSSL version can offer the group on one system and not on another (RHEL 9.7). It is
only ever said when connections can't; nothing here claims they are protected.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import ssl

from app.security.tls_key_exchange import X25519MLKEM768, group_chosen_by, groups_offered_by

# How every place that says it can't tells the person to fix it (the maintainer, 2026-12-02).
FIX_COMMAND = "uv tool install --managed-python --python 3.14 --force metalist"


@dataclass(frozen=True)
class KeyExchangeStatus:
    """This install's TLS library, and whether its outbound calls offer the post-quantum group."""

    openssl_version: str
    uses_post_quantum: bool


@lru_cache(maxsize=1)
def key_exchange_status() -> KeyExchangeStatus:
    """What this process's Python offers when it calls out (an AI provider, a link title, the
    update check), read once: it can't change while the process runs."""
    offered = groups_offered_by(ssl.create_default_context())
    return KeyExchangeStatus(openssl_version=ssl.OPENSSL_VERSION, uses_post_quantum=X25519MLKEM768 in offered)


def listener_uses_post_quantum(listener_context: ssl.SSLContext) -> bool:
    """Whether a listener with this context chooses the post-quantum group for a client of this
    Python that offers it: what a browser that can gets from this vault."""
    return group_chosen_by(listener_context, client_context=ssl.create_default_context()) == X25519MLKEM768


def shared_vault_warning(openssl_version: str) -> str:
    """The startup line for a vault other computers can reach whose listener can't."""
    return (
        "Connections to this vault from other computers are not protected against a future quantum "
        f"computer: this install's Python uses {openssl_version}, which can't use post-quantum key "
        f"exchange (OpenSSL 3.5 or later can). To fix it, install MetaList again with: {FIX_COMMAND}"
    )
