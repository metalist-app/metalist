"""Which TLS 1.3 key exchange this install really uses, read from a handshake in memory.

Python can't say which group a connection used before 3.15, and can't be told to use the
post-quantum one. So MetaList lets a client and a listener of its own exchange their first
messages in memory and reads the two facts that are sent in the clear (RFC 8446 section 4.1):
the groups the client offers, and the group the listener chooses. That is what this Python's
OpenSSL does as it is configured on this computer, where a comparison of version numbers would
only guess (docs/ready-to-build/post-quantum-key-exchange.md, section 2).

Nothing leaves the process: no socket is opened and no certificate is checked.
"""

from __future__ import annotations

import ssl
from typing import Final

from app.services.exception_capture import CapturedExceptionContext

# The hybrid post-quantum group: ML-KEM-768 with X25519 (IANA "TLS Supported Groups").
X25519MLKEM768 = 0x11EC

# Widths of the integers TLS writes (RFC 8446 section 3.3).
_UINT8_BYTES = 1
_UINT16_BYTES = 2
_UINT24_BYTES = 3

# The record layer (RFC 8446 section 5.1): a type, a version and a length, then that many bytes.
_HANDSHAKE_RECORD = 22
_RECORD_VERSION_BYTES = 2

# Handshake messages (RFC 8446 section 4): a type and a length, then the message.
_CLIENT_HELLO = 1
_SERVER_HELLO = 2
_HELLO_VERSION_BYTES = 2
_HELLO_RANDOM_BYTES = 32
_CIPHER_SUITE_BYTES = 2
_COMPRESSION_METHOD_BYTES = 1

# Extensions (RFC 8446 section 4.2).
_SUPPORTED_GROUPS_EXTENSION = 10
_KEY_SHARE_EXTENSION = 51
_GROUP_BYTES = 2

_BYTE_ORDER: Final = "big"

# The name the in-memory client asks for. It never leaves the process.
_PROBE_SERVER_NAME = "key-exchange-check.invalid"


class _Reader:
    """Reads TLS's length-prefixed fields off the front of a message, in order."""

    def __init__(self, message: bytes) -> None:
        self._message = message
        self._position = 0

    def has_more(self) -> bool:
        return self._position < len(self._message)

    def take(self, byte_count: int) -> bytes:
        end = self._position + byte_count
        assert end <= len(self._message), "a TLS message ended inside one of its own fields"
        taken = self._message[self._position:end]
        self._position = end
        return taken

    def take_number(self, byte_count: int) -> int:
        return int.from_bytes(self.take(byte_count), _BYTE_ORDER)

    def take_field(self, length_byte_count: int) -> bytes:
        return self.take(self.take_number(length_byte_count))


def _first_flight(tls: ssl.SSLObject, outgoing: ssl.MemoryBIO) -> bytes:
    """What this side sends before it needs to hear from the other side."""
    waiting = CapturedExceptionContext(
        ssl.SSLWantReadError, boundary="app/security/tls_key_exchange.py:_first_flight:want_read",
    )
    with waiting:
        tls.do_handshake()
    assert waiting.captured_exception is not None, "a TLS handshake can't finish on its first message"
    return outgoing.read()


def _first_handshake_message(flight: bytes, *, expected_type: int) -> bytes:
    """The body of the first handshake message in what one side sent."""
    records = _Reader(flight)
    handshake = b""
    while records.has_more():
        record_type = records.take_number(_UINT8_BYTES)
        records.take(_RECORD_VERSION_BYTES)
        payload = records.take_field(_UINT16_BYTES)
        if record_type != _HANDSHAKE_RECORD:
            break
        handshake += payload
    message = _Reader(handshake)
    message_type = message.take_number(_UINT8_BYTES)
    assert message_type == expected_type, f"expected TLS handshake message {expected_type}, got {message_type}"
    return message.take_field(_UINT24_BYTES)


def _extensions(hello: _Reader) -> dict[int, bytes]:
    """A hello's extensions by type. A TLS 1.2 hello may end without any."""
    found: dict[int, bytes] = {}
    if not hello.has_more():
        return found
    extensions = _Reader(hello.take_field(_UINT16_BYTES))
    while extensions.has_more():
        extension_type = extensions.take_number(_UINT16_BYTES)
        found[extension_type] = extensions.take_field(_UINT16_BYTES)
    return found


def offered_groups(client_hello_flight: bytes) -> tuple[int, ...]:
    """The key exchange groups a client's first message offers, in the client's order."""
    hello = _Reader(_first_handshake_message(client_hello_flight, expected_type=_CLIENT_HELLO))
    hello.take(_HELLO_VERSION_BYTES)
    hello.take(_HELLO_RANDOM_BYTES)
    hello.take_field(_UINT8_BYTES)  # the session id
    hello.take_field(_UINT16_BYTES)  # the cipher suites
    hello.take_field(_UINT8_BYTES)  # the compression methods
    extensions = _extensions(hello)
    if _SUPPORTED_GROUPS_EXTENSION not in extensions:
        return ()
    groups = _Reader(_Reader(extensions[_SUPPORTED_GROUPS_EXTENSION]).take_field(_UINT16_BYTES))
    offered: list[int] = []
    while groups.has_more():
        offered.append(groups.take_number(_GROUP_BYTES))
    return tuple(offered)


def chosen_group(server_hello_flight: bytes) -> int | None:
    """The group a listener's answer chooses; None when it answers with TLS 1.2, which names none here.

    An answer that asks the client to start again with another group (a HelloRetryRequest) is a
    ServerHello too, and names the group it wants in the same place.
    """
    hello = _Reader(_first_handshake_message(server_hello_flight, expected_type=_SERVER_HELLO))
    hello.take(_HELLO_VERSION_BYTES)
    hello.take(_HELLO_RANDOM_BYTES)
    hello.take_field(_UINT8_BYTES)  # the session id
    hello.take(_CIPHER_SUITE_BYTES)
    hello.take(_COMPRESSION_METHOD_BYTES)
    extensions = _extensions(hello)
    if _KEY_SHARE_EXTENSION not in extensions:
        return None
    return _Reader(extensions[_KEY_SHARE_EXTENSION]).take_number(_GROUP_BYTES)


def client_hello_flight(client_context: ssl.SSLContext) -> bytes:
    """The first message a connection made with this context sends."""
    incoming = ssl.MemoryBIO()
    outgoing = ssl.MemoryBIO()
    client = client_context.wrap_bio(incoming, outgoing, server_side=False, server_hostname=_PROBE_SERVER_NAME)
    return _first_flight(client, outgoing)


def groups_offered_by(client_context: ssl.SSLContext) -> tuple[int, ...]:
    """The groups a connection made with this context offers: what MetaList's outbound calls can use."""
    return offered_groups(client_hello_flight(client_context))


def group_chosen_by(listener_context: ssl.SSLContext, *, client_context: ssl.SSLContext) -> int | None:
    """The group a listener with this context chooses for a client with that one."""
    incoming = ssl.MemoryBIO()
    outgoing = ssl.MemoryBIO()
    listener = listener_context.wrap_bio(incoming, outgoing, server_side=True)
    incoming.write(client_hello_flight(client_context))
    return chosen_group(_first_flight(listener, outgoing))
