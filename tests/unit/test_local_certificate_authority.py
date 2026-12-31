"""MetaList's own root and the vault certificates it signs (app/security/local_certificate_authority.py,
server_runtime.ensure_default_tls_pair, the /metalist-root.cer download).

An iPhone fully trusts only a certificate marked as an authority, so MetaList's self-signed
certificate warned at every visit however it was installed (2026-12-03). These check that a client
trusting only the root accepts the vault's certificate at the computer's .local name and its
address, that replacing the vault's certificate keeps the root a phone installed, and that the root
vouches for no name outside a home network.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import ipaddress
import os
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.x509.oid import ExtendedKeyUsageOID
from cryptography.x509.verification import PolicyBuilder, Store, VerificationError
import pytest

import app.server_runtime as server_runtime
from app.security import local_certificate_authority as authority
from app.server_runtime import default_root_certificate_der, ensure_default_tls_pair, resolve_https_redirect_url

HOST_NAMES = frozenset({"testbox", "testbox.local"})
LOCAL_NAME = "testbox.local"
HOME_ADDRESS = "10.0.0.31"
# Read and write for the owner alone.
OWNER_ONLY = 0o600
NEW_HOME_ADDRESS = "10.0.0.76"


@pytest.fixture
def certs(tmp_path, monkeypatch):
    folder = tmp_path / "certs"
    monkeypatch.setattr(server_runtime, "_DEFAULT_CERT_PATH", folder / "metalist-cert.pem")
    monkeypatch.setattr(server_runtime, "_DEFAULT_KEY_PATH", folder / "metalist-key.pem")
    monkeypatch.setattr(server_runtime, "own_host_names", lambda: HOST_NAMES)
    monkeypatch.setattr(server_runtime, "multicast_dns_name", lambda: "Testbox.local")
    return folder


def _certificate(path) -> x509.Certificate:
    return x509.load_pem_x509_certificate(path.read_bytes())


def _handshake(*, folder, server_hostname: str) -> None:
    """Verify the vault certificate as a client that trusts only MetaList's root and checks the
    name does (RFC 5280 path validation, name constraints included), as a phone that installed
    the root. Raises VerificationError when it would refuse."""
    root = _certificate(folder / authority.ROOT_CERT_FILE_NAME)
    server = _certificate(folder / "metalist-cert.pem")
    if server_hostname[0].isdigit():
        subject: x509.DNSName | x509.IPAddress = x509.IPAddress(ipaddress.ip_address(server_hostname))
    else:
        subject = x509.DNSName(server_hostname)
    verifier = PolicyBuilder().store(Store([root])).build_server_verifier(subject)
    verifier.verify(server, [])


def test_a_first_start_makes_a_root_and_a_vault_certificate_it_signs(certs, monkeypatch) -> None:
    # Every system: MetaList asks for the root's key to be its owner's alone. Windows keeps only a
    # read-only flag in a mode, so there the file's own mode is not checked: a file under the
    # person's folder is private by that folder's permissions.
    asked_modes: dict[str, int] = {}
    real_chmod = os.chmod
    monkeypatch.setattr(server_runtime.os, "chmod", lambda path, mode: (asked_modes.__setitem__(Path(path).name, mode), real_chmod(path, mode)))
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    root = _certificate(certs / authority.ROOT_CERT_FILE_NAME)
    server = _certificate(certs / "metalist-cert.pem")
    assert root.extensions.get_extension_for_class(x509.BasicConstraints).value.ca is True
    assert root.extensions.get_extension_for_class(x509.KeyUsage).value.key_cert_sign is True
    assert root.subject.rfc4514_string() == "CN=MetaList on Testbox,O=MetaList"
    assert server.issuer == root.subject
    assert server.extensions.get_extension_for_class(x509.BasicConstraints).value.ca is False
    assert server.not_valid_after_utc - server.not_valid_before_utc == timedelta(days=825)
    assert list(server.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value) == [ExtendedKeyUsageOID.SERVER_AUTH]
    names = server.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert names.get_values_for_type(x509.DNSName) == ["localhost", LOCAL_NAME]
    assert names.get_values_for_type(x509.IPAddress) == [ipaddress.ip_address("10.0.0.31"), ipaddress.ip_address("127.0.0.1")]
    assert asked_modes[authority.ROOT_KEY_FILE_NAME] == OWNER_ONLY
    if os.name != "nt":
        assert (certs / authority.ROOT_KEY_FILE_NAME).stat().st_mode & 0o777 == OWNER_ONLY


@pytest.mark.parametrize("server_hostname", [LOCAL_NAME, HOME_ADDRESS, "localhost"])
def test_a_client_trusting_only_the_root_accepts_the_vault(certs, server_hostname) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    _handshake(folder=certs, server_hostname=server_hostname)


def test_a_client_trusting_only_the_root_refuses_a_name_the_vault_does_not_carry(certs) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    with pytest.raises(VerificationError):
        _handshake(folder=certs, server_hostname="10.0.0.99")


def test_a_new_address_gets_a_new_vault_certificate_under_the_same_root(certs) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})
    root_bytes = (certs / authority.ROOT_CERT_FILE_NAME).read_bytes()
    root_key_bytes = (certs / authority.ROOT_KEY_FILE_NAME).read_bytes()
    first_server_bytes = (certs / "metalist-cert.pem").read_bytes()

    ensure_default_tls_pair(environ={"METALIST_LAN_IP": NEW_HOME_ADDRESS})

    assert (certs / authority.ROOT_CERT_FILE_NAME).read_bytes() == root_bytes
    assert (certs / authority.ROOT_KEY_FILE_NAME).read_bytes() == root_key_bytes
    assert (certs / "metalist-cert.pem").read_bytes() != first_server_bytes
    _handshake(folder=certs, server_hostname=NEW_HOME_ADDRESS)
    _handshake(folder=certs, server_hostname=LOCAL_NAME)


def test_a_start_with_nothing_changed_rewrites_nothing(certs) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})
    before = {path.name: path.read_bytes() for path in certs.iterdir()}

    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    assert {path.name: path.read_bytes() for path in certs.iterdir()} == before


def test_a_self_signed_certificate_from_before_is_replaced_by_one_the_root_signs(certs) -> None:
    now = datetime.now(timezone.utc)
    old = authority.make_root(computer_name="old", now=now)
    certs.mkdir(parents=True)
    (certs / "metalist-cert.pem").write_bytes(authority.certificate_pem(old.certificate))
    (certs / "metalist-key.pem").write_bytes(authority.private_key_pem(old.private_key))

    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    assert _certificate(certs / "metalist-cert.pem").issuer == _certificate(certs / authority.ROOT_CERT_FILE_NAME).subject
    _handshake(folder=certs, server_hostname=LOCAL_NAME)


def test_an_expiring_root_is_made_anew_and_the_vault_certificate_with_it(certs, monkeypatch) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})
    old_root_bytes = (certs / authority.ROOT_CERT_FILE_NAME).read_bytes()
    later = datetime.now(timezone.utc) + timedelta(days=authority.ROOT_VALID_DAYS - 10)
    root = server_runtime._load_own_pair(
        cert_path=certs / authority.ROOT_CERT_FILE_NAME, key_path=certs / authority.ROOT_KEY_FILE_NAME,
    )

    assert authority.root_replace_reason(root, now=later) is not None
    assert authority.root_replace_reason(root, now=datetime.now(timezone.utc)) is None
    (certs / authority.ROOT_CERT_FILE_NAME).write_text("unreadable", encoding="utf-8")
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    assert (certs / authority.ROOT_CERT_FILE_NAME).read_bytes() != old_root_bytes
    _handshake(folder=certs, server_hostname=LOCAL_NAME)


def test_the_root_vouches_only_for_home_network_names() -> None:
    root = authority.make_root(computer_name="testbox", now=datetime.now(timezone.utc))
    constraints = root.certificate.extensions.get_extension_for_class(x509.NameConstraints)

    assert constraints.critical is True
    assert [name.value for name in constraints.value.permitted_subtrees if isinstance(name, x509.DNSName)] == ["localhost", "local"]
    assert ipaddress.ip_network("8.8.8.0/24") not in [name.value for name in constraints.value.permitted_subtrees]
    assert constraints.value.excluded_subtrees is None


def test_names_the_root_may_not_vouch_for_are_left_out() -> None:
    names = authority.server_names(host_names=frozenset({"testbox", "testbox.local"}), network_address="203.0.113.5")

    assert sorted(str(name.value) for name in names) == ["127.0.0.1", "localhost", "testbox.local"]


def test_the_root_download_is_exempt_from_the_switch_to_https(certs) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    assert resolve_https_redirect_url(
        environ={}, request_scheme="http", request_host=HOME_ADDRESS, request_path="/metalist-root.cer", request_query="",
    ) is None
    assert resolve_https_redirect_url(
        environ={}, request_scheme="http", request_host=HOME_ADDRESS, request_path="/notes", request_query="",
    ) == "https://10.0.0.31:8443/notes"


def test_the_root_download_hands_out_the_root_as_a_phone_installs_it(certs) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    root = _certificate(certs / authority.ROOT_CERT_FILE_NAME)
    assert default_root_certificate_der(environ={}) == root.public_bytes(serialization.Encoding.DER)


@pytest.mark.parametrize("environ", [
    {"METALIST_AUTO_GENERATE_TLS": "0"},
    {"METALIST_TLS_CERT": "/own/cert.pem", "METALIST_TLS_KEY": "/own/key.pem"},
])
def test_the_root_download_has_nothing_where_metalist_uses_no_certificate_of_its_own(certs, environ) -> None:
    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    assert default_root_certificate_der(environ=environ) is None


# A certificate's name (its common name) holds at most 64 characters (RFC 5280, ub-common-name).
# A computer with a long name (GitHub's macOS runners: 70 characters and more) made a first start
# fail before it served anything (2026-12-05). The names a browser checks are the certificate's
# alternative names, which keep the full .local name; the common name is a label, cut to fit.
# 59 characters: as long as a real name gets (one DNS label holds at most 63).
LONG_COMPUTER_NAME = "Mac-" + "a1b2c3d4e5f6" * 4 + "-runner"
COMMON_NAME_MOST_CHARACTERS = 64


def _common_name(certificate: x509.Certificate) -> str:
    return certificate.subject.get_attributes_for_oid(x509.oid.NameOID.COMMON_NAME)[0].value


def test_a_computer_with_a_long_name_gets_a_root_and_a_vault_certificate(certs, monkeypatch) -> None:
    long_local_name = f"{LONG_COMPUTER_NAME.lower()}.local"
    monkeypatch.setattr(server_runtime, "own_host_names", lambda: frozenset({LONG_COMPUTER_NAME, long_local_name}))
    monkeypatch.setattr(server_runtime, "multicast_dns_name", lambda: f"{LONG_COMPUTER_NAME}.local")

    ensure_default_tls_pair(environ={"METALIST_LAN_IP": HOME_ADDRESS})

    root = _certificate(certs / authority.ROOT_CERT_FILE_NAME)
    server = _certificate(certs / "metalist-cert.pem")
    assert len(_common_name(root)) <= COMMON_NAME_MOST_CHARACTERS
    assert _common_name(root).startswith("MetaList on Mac-")
    assert len(_common_name(server)) <= COMMON_NAME_MOST_CHARACTERS
    _handshake(folder=certs, server_hostname=long_local_name)


@pytest.mark.parametrize(("detected", "listed"), [
    ("10.0.0.225", "10.0.0.225"),
    ("fd00::5", "[fd00::5]"),
    # The certificate never names a public address, so the startup does not offer it.
    ("203.0.113.7", None),
    (None, None),
])
def test_the_startup_s_network_address_is_one_the_certificate_names(monkeypatch, detected, listed) -> None:
    monkeypatch.setattr(server_runtime, "_detect_lan_ip", lambda *, environ: detected)
    assert server_runtime.current_network_address(environ={}) == listed
