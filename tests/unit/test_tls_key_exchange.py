"""The key exchange check reads the groups a client offers and the one a listener chooses."""

from datetime import datetime, timedelta, timezone
import ssl

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
import pytest

import main as main_entrypoint
from app.api.routes import auth as auth_routes
from app.security import tls_key_exchange
from app.services import key_exchange_status as status_module
from app.security.tls_key_exchange import X25519MLKEM768

X25519 = 0x001D
SECP256R1 = 0x0017
HANDSHAKE_RECORD = 22
CHANGE_CIPHER_SPEC_RECORD = 20
APPLICATION_DATA_RECORD = 23
CLIENT_HELLO = 1
SERVER_HELLO = 2
SERVER_NAME_EXTENSION = 0
SUPPORTED_GROUPS_EXTENSION = 10
KEY_SHARE_EXTENSION = 51
OPENSSL_WITH_ML_KEM = (3, 5)


def _number(value: int, byte_count: int) -> bytes:
    return value.to_bytes(byte_count, "big")


def _field(content: bytes, length_byte_count: int) -> bytes:
    return _number(len(content), length_byte_count) + content


def _record(record_type: int, payload: bytes) -> bytes:
    return _number(record_type, 1) + b"\x03\x03" + _field(payload, 2)


def _handshake(message_type: int, body: bytes) -> bytes:
    return _number(message_type, 1) + _field(body, 3)


def _extension(extension_type: int, content: bytes) -> bytes:
    return _number(extension_type, 2) + _field(content, 2)


def _client_hello(extensions: bytes) -> bytes:
    body = (
        b"\x03\x03" + bytes(32) + _field(bytes(32), 1)
        + _field(b"\x13\x01\x13\x02", 2) + _field(b"\x00", 1) + _field(extensions, 2)
    )
    return _handshake(CLIENT_HELLO, body)


def _server_hello(extensions: bytes) -> bytes:
    body = b"\x03\x03" + bytes(32) + _field(bytes(32), 1) + b"\x13\x01" + b"\x00" + _field(extensions, 2)
    return _handshake(SERVER_HELLO, body)


def _groups_extension(groups: list[int]) -> bytes:
    listed = b"".join(_number(group, 2) for group in groups)
    return _extension(SUPPORTED_GROUPS_EXTENSION, _field(listed, 2))


def _listener_context(tmp_path) -> ssl.SSLContext:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    now = datetime.now(timezone.utc)
    certificate = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1)).not_valid_after(now + timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    cert_path, key_path = tmp_path / "cert.pem", tmp_path / "key.pem"
    cert_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
    ))
    # As main.py's HTTPS listener makes its own: the certificate loaded, nothing else set.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
    return context


def test_offered_groups_are_read_in_the_clients_order() -> None:
    extensions = (
        _extension(SERVER_NAME_EXTENSION, b"ignored")
        + _groups_extension([X25519MLKEM768, X25519, SECP256R1])
    )
    flight = _record(HANDSHAKE_RECORD, _client_hello(extensions))

    assert tls_key_exchange.offered_groups(flight) == (X25519MLKEM768, X25519, SECP256R1)


def test_a_client_hello_without_groups_offers_none() -> None:
    flight = _record(HANDSHAKE_RECORD, _client_hello(_extension(SERVER_NAME_EXTENSION, b"ignored")))

    assert tls_key_exchange.offered_groups(flight) == ()


def test_the_chosen_group_is_read_from_the_answers_key_share() -> None:
    key_share = _extension(KEY_SHARE_EXTENSION, _number(X25519MLKEM768, 2) + _field(bytes(1120), 2))
    flight = (
        _record(HANDSHAKE_RECORD, _server_hello(key_share))
        + _record(CHANGE_CIPHER_SPEC_RECORD, b"\x01")
        + _record(APPLICATION_DATA_RECORD, b"encrypted, and never read")
    )

    assert tls_key_exchange.chosen_group(flight) == X25519MLKEM768


def test_an_answer_asking_the_client_to_start_again_names_the_group_it_wants() -> None:
    # A HelloRetryRequest's key share holds the group alone (RFC 8446 section 4.2.8).
    flight = _record(HANDSHAKE_RECORD, _server_hello(_extension(KEY_SHARE_EXTENSION, _number(X25519, 2))))

    assert tls_key_exchange.chosen_group(flight) == X25519


def test_a_hello_split_over_two_records_is_read_whole() -> None:
    hello = _server_hello(_extension(KEY_SHARE_EXTENSION, _number(X25519, 2) + _field(bytes(32), 2)))
    flight = _record(HANDSHAKE_RECORD, hello[:20]) + _record(HANDSHAKE_RECORD, hello[20:])

    assert tls_key_exchange.chosen_group(flight) == X25519


def test_a_tls_12_answer_names_no_group() -> None:
    body = b"\x03\x03" + bytes(32) + _field(bytes(32), 1) + b"\xc0\x2f" + b"\x00"
    flight = _record(HANDSHAKE_RECORD, _handshake(SERVER_HELLO, body))

    assert tls_key_exchange.chosen_group(flight) is None


def test_a_message_of_another_kind_is_refused() -> None:
    flight = _record(HANDSHAKE_RECORD, _client_hello(_groups_extension([X25519])))

    with pytest.raises(AssertionError, match="expected TLS handshake message 2"):
        tls_key_exchange.chosen_group(flight)


def test_this_pythons_own_client_and_listener_agree_on_a_group_the_client_offered(tmp_path) -> None:
    client_context = ssl.create_default_context()

    offered = tls_key_exchange.groups_offered_by(client_context)
    chosen = tls_key_exchange.group_chosen_by(_listener_context(tmp_path), client_context=client_context)

    assert X25519 in offered
    assert chosen in offered


def test_the_post_quantum_group_is_never_read_where_openssl_has_none() -> None:
    offered = tls_key_exchange.groups_offered_by(ssl.create_default_context())

    if ssl.OPENSSL_VERSION_INFO[:2] < OPENSSL_WITH_ML_KEM:
        assert X25519MLKEM768 not in offered


def test_a_client_held_to_one_group_gets_that_group(tmp_path) -> None:
    client_context = ssl.create_default_context()
    client_context.set_ecdh_curve("prime256v1")

    assert tls_key_exchange.groups_offered_by(client_context) == (SECP256R1,)
    assert tls_key_exchange.group_chosen_by(_listener_context(tmp_path), client_context=client_context) == SECP256R1


def test_a_listener_held_to_tls_12_chooses_no_group(tmp_path) -> None:
    listener_context = _listener_context(tmp_path)
    listener_context.maximum_version = ssl.TLSVersion.TLSv1_2

    chosen = tls_key_exchange.group_chosen_by(listener_context, client_context=ssl.create_default_context())

    assert chosen is None


def test_the_check_opens_no_connection(monkeypatch, tmp_path) -> None:
    def refuse_socket(*_args, **_kwargs) -> None:
        raise AssertionError("the key exchange check must not open a socket")

    monkeypatch.setattr("socket.socket", refuse_socket)

    client_context = ssl.create_default_context()
    tls_key_exchange.groups_offered_by(client_context)
    tls_key_exchange.group_chosen_by(_listener_context(tmp_path), client_context=client_context)


# --- What MetaList says with it (post-quantum-key-exchange.md, sections 3 and 6) ---



def test_the_listener_check_reads_what_this_install_really_does(tmp_path) -> None:
    context = _listener_context(tmp_path)
    expected = tls_key_exchange.group_chosen_by(context, client_context=ssl.create_default_context()) == X25519MLKEM768
    assert status_module.listener_uses_post_quantum(context) is expected
    assert status_module.key_exchange_status().openssl_version == ssl.OPENSSL_VERSION


def test_the_startup_line_says_why_and_how_to_fix_it() -> None:
    line = status_module.shared_vault_warning("OpenSSL 3.0.13 30 Jan 2024")
    assert "not protected against a future quantum computer" in line
    assert "OpenSSL 3.0.13 30 Jan 2024" in line and "OpenSSL 3.5 or later" in line
    assert line.endswith("install MetaList again with: uv tool install --managed-python --python 3.14 --force metalist")


@pytest.mark.parametrize(("host", "profile", "can", "says"), [
    ("0.0.0.0", None, False, True),          # shared, and it can't: one line
    ("0.0.0.0", None, True, False),          # shared, and it can: nothing
    ("127.0.0.1", None, False, False),       # on this computer only: nothing
    ("0.0.0.0", "hosted", False, False),     # the hosted service's proxy ends TLS: nothing
    ("0.0.0.0", "self-hosted", False, True),
])
def test_a_shared_vault_that_cannot_says_so_once_at_start(
    monkeypatch, capsys, tmp_path, host: str, profile: str | None, can: bool, says: bool,
) -> None:
    if profile is None:
        monkeypatch.delenv("METALIST_DEPLOYMENT", raising=False)
    else:
        monkeypatch.setenv("METALIST_DEPLOYMENT", profile)
    monkeypatch.setattr(main_entrypoint, "listener_uses_post_quantum", lambda context: can)

    main_entrypoint._say_when_a_shared_vault_cannot_use_post_quantum(host=host, listener_context=_listener_context(tmp_path))

    printed = capsys.readouterr().out
    assert ("future quantum computer" in printed) is says
    assert printed.count("\n") == int(says)


@pytest.mark.parametrize(("profile", "authenticated", "shown"), [
    (None, False, True),            # personal: as the app version, before sign-in too
    (None, True, True),
    ("self-hosted", False, False),  # a server: only to someone signed in
    ("self-hosted", True, True),
    ("hosted", False, False),
    ("hosted", True, True),
])
def test_version_info_shows_the_two_rows_only_to_someone_signed_in_on_a_server(
    monkeypatch, profile: str | None, authenticated: bool, shown: bool,
) -> None:
    if profile is None:
        monkeypatch.delenv("METALIST_DEPLOYMENT", raising=False)
    else:
        monkeypatch.setenv("METALIST_DEPLOYMENT", profile)

    answered = auth_routes._key_exchange_shown(authenticated=authenticated)

    if not shown:
        assert answered is None
        return
    assert answered == {
        "openssl_version": ssl.OPENSSL_VERSION,
        "uses_post_quantum": status_module.key_exchange_status().uses_post_quantum,
        "fix_command": "uv tool install --managed-python --python 3.14 --force metalist",
    }
