"""MetaList's own certificate authority: the root a phone trusts once, and the vault certificates
it signs (docs/security/README.md, "MetaList's certificate").

An iPhone lets a person fully trust only a certificate marked as an authority, so a self-signed
server certificate warned at every visit however it was installed (found 2026-12-03). MetaList
therefore makes a root once, marked as an authority and limited by name constraints to the names
and addresses of a home network, so that its key, kept in the data folder, can vouch for no real
website. Every vault certificate is signed by it: replacing one (a renewal, a new address, a
renamed computer) asks nothing more of the phone.

Pure: nothing here reads or writes a file. server_runtime.ensure_default_tls_pair does that.
"""
from __future__ import annotations

import ipaddress
from dataclasses import dataclass
from datetime import datetime, timedelta

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.asymmetric.types import CertificatePublicKeyTypes, PrivateKeyTypes, PublicKeyTypes
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

ROOT_CERT_FILE_NAME = "metalist-root-cert.pem"
ROOT_KEY_FILE_NAME = "metalist-root-key.pem"
_RSA_PUBLIC_EXPONENT = 65537
_RSA_KEY_SIZE_BITS = 2048
# A root is installed on each phone by hand, so it lasts long: ten years.
ROOT_VALID_DAYS = 3650
# Apple refuses TLS server certificates valid longer than 825 days (support.apple.com/103769).
SERVER_VALID_DAYS = 825
# A vault reads its certificate only when it starts, so either is renewed well before its end.
RENEW_DAYS_BEFORE_EXPIRY = 30
# Starts a minute early for clocks slightly behind; Apple counts the days from this start.
_CLOCK_SKEW = timedelta(minutes=1)
# The root signs server certificates only, never another authority.
_ROOT_PATH_LENGTH = 0
_ORGANIZATION = "MetaList"
# A certificate's common name holds at most this many characters (RFC 5280, ub-common-name). It is
# a label: browsers check the alternative names, which keep the full .local name.
_COMMON_NAME_MOST_CHARACTERS = 64
_LOCALHOST = "localhost"
# Multicast DNS (RFC 6762): a name under it is answered on the local network only.
_LOCAL_DOMAIN = "local"
_LOCAL_SUFFIX = f".{_LOCAL_DOMAIN}"
# Where a computer serving its own vaults can be reached: itself and the private ranges of a home
# network (RFC 1918, RFC 3927, RFC 4193, RFC 4291). The root vouches for nothing outside them.
PERMITTED_NETWORKS = (
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
)


@dataclass(frozen=True)
class IssuedPair:
    certificate: x509.Certificate
    private_key: rsa.RSAPrivateKey


def is_permitted_name(name: str) -> bool:
    """Whether the root may vouch for this host name: localhost or a name under .local."""
    folded = name.casefold()
    return any((folded == _LOCALHOST, folded.endswith(_LOCAL_SUFFIX)))


def is_permitted_address(address: str) -> bool:
    parsed = ipaddress.ip_address(address)
    return any(parsed in network for network in PERMITTED_NETWORKS)


def server_names(*, host_names: frozenset[str], network_address: str | None) -> frozenset[x509.GeneralName]:
    """The names a vault certificate carries: localhost, this computer's .local names, 127.0.0.1
    and its address on the network when that is a home-network one. A name the root may not vouch
    for (a bare host name, a public address) is left out: a browser checking the name constraints
    would refuse the whole certificate for it."""
    names: set[x509.GeneralName] = {
        x509.DNSName(_LOCALHOST),
        x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
    }
    for host_name in host_names:
        if is_permitted_name(host_name):
            names.add(x509.DNSName(host_name.casefold()))
    if network_address is not None and is_permitted_address(network_address):
        names.add(x509.IPAddress(ipaddress.ip_address(network_address)))
    if not any(isinstance(name, x509.DNSName) and name.value.endswith(_LOCAL_SUFFIX) for name in names):
        raise RuntimeError(f"No .local name among this computer's names: {sorted(host_names)}")
    return frozenset(names)


def public_key_der(public_key: CertificatePublicKeyTypes | PublicKeyTypes) -> bytes:
    return public_key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )


def key_matches(certificate: x509.Certificate, private_key: PrivateKeyTypes) -> bool:
    return public_key_der(certificate.public_key()) == public_key_der(private_key.public_key())


def _expiry_reason(certificate: x509.Certificate, *, now: datetime) -> str | None:
    if now >= certificate.not_valid_after_utc - timedelta(days=RENEW_DAYS_BEFORE_EXPIRY):
        return f"expires {certificate.not_valid_after_utc:%Y-%m-%d}"
    return None


def _is_authority(certificate: x509.Certificate) -> bool:
    constraints = certificate.extensions.get_extension_for_class(x509.BasicConstraints).value
    return constraints.ca


def root_replace_reason(root: IssuedPair, *, now: datetime) -> str | None:
    """Why a readable root must be made anew, or None while it serves. A new root has to be
    installed on each phone again, so only an expiring one is replaced."""
    if not key_matches(root.certificate, root.private_key):
        raise RuntimeError("a root is loaded with its own key")
    if not _has_extension(root.certificate, x509.BasicConstraints):
        return "root is not an authority"
    if not _is_authority(root.certificate):
        return "root is not an authority"
    return _expiry_reason(root.certificate, now=now)


def server_replace_reason(
    server: IssuedPair, *, root: x509.Certificate, wanted_names: frozenset[x509.GeneralName], now: datetime,
) -> str | None:
    """Why a readable vault certificate must be made anew, or None while it serves: not issued by
    the current root (a self-signed one from before 2026-12-03, or a root made anew), missing a
    name the computer has now, or expiring. A new one costs the phone nothing."""
    if not key_matches(server.certificate, server.private_key):
        return "key does not match the certificate"
    if not _is_issued_by(server.certificate, root):
        return "not signed by MetaList's root"
    if not _has_extension(server.certificate, x509.SubjectAlternativeName):
        return "certificate names nothing"
    carried = frozenset(server.certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value)
    if not wanted_names <= carried:
        return "this computer has a name or address the certificate does not carry"
    return _expiry_reason(server.certificate, now=now)


def _has_extension(certificate: x509.Certificate, extension_class: type[x509.ExtensionType]) -> bool:
    return any(isinstance(extension.value, extension_class) for extension in certificate.extensions)


def _is_issued_by(certificate: x509.Certificate, root: x509.Certificate) -> bool:
    """Both were made here, so the issuer's name and key identifier settle it: a file that names
    the root without being signed by it was written by someone who could also write the key."""
    if certificate.issuer != root.subject:
        return False
    if not _has_extension(certificate, x509.AuthorityKeyIdentifier):
        return False
    authority_key = certificate.extensions.get_extension_for_class(x509.AuthorityKeyIdentifier).value
    return authority_key.key_identifier == x509.SubjectKeyIdentifier.from_public_key(root.public_key()).digest


def _common_name(label: str) -> x509.NameAttribute:
    """A certificate's name, cut to fit (2026-12-05: a computer with a long name, as GitHub's macOS
    runners have, made the first start fail)."""
    return x509.NameAttribute(NameOID.COMMON_NAME, label[:_COMMON_NAME_MOST_CHARACTERS])


def make_root(*, computer_name: str, now: datetime) -> IssuedPair:
    """A new root, named for the computer so a phone's settings say whose it is."""
    if computer_name.strip() == "":
        raise ValueError("computer_name must not be empty")
    private_key = rsa.generate_private_key(public_exponent=_RSA_PUBLIC_EXPONENT, key_size=_RSA_KEY_SIZE_BITS)
    name = x509.Name([
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, _ORGANIZATION),
        _common_name(f"MetaList on {computer_name}"),
    ])
    not_valid_before = now - _CLOCK_SKEW
    permitted: list[x509.GeneralName] = [x509.DNSName(_LOCALHOST), x509.DNSName(_LOCAL_DOMAIN)]
    permitted.extend(x509.IPAddress(network) for network in PERMITTED_NETWORKS)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(not_valid_before)
        .not_valid_after(not_valid_before + timedelta(days=ROOT_VALID_DAYS))
        .add_extension(x509.BasicConstraints(ca=True, path_length=_ROOT_PATH_LENGTH), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=False, content_commitment=False, key_encipherment=False,
                data_encipherment=False, key_agreement=False, key_cert_sign=True, crl_sign=True,
                encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        # RFC 5280 §4.2.1.10: a CA's name constraints are marked critical.
        .add_extension(x509.NameConstraints(permitted_subtrees=permitted, excluded_subtrees=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(private_key.public_key()), critical=False)
        .sign(private_key=private_key, algorithm=hashes.SHA256())
    )
    return IssuedPair(certificate=certificate, private_key=private_key)


def make_server_certificate(*, root: IssuedPair, names: frozenset[x509.GeneralName], now: datetime) -> IssuedPair:
    """A vault certificate signed by the root, named for the computer's .local name. It ends no
    later than the root: a phone refuses a certificate whose issuer has expired."""
    local_names = sorted(name.value for name in names if isinstance(name, x509.DNSName) and name.value.endswith(_LOCAL_SUFFIX))
    if not local_names:
        raise ValueError("a vault certificate needs this computer's .local name")
    private_key = rsa.generate_private_key(public_exponent=_RSA_PUBLIC_EXPONENT, key_size=_RSA_KEY_SIZE_BITS)
    not_valid_before = now - _CLOCK_SKEW
    not_valid_after = min(not_valid_before + timedelta(days=SERVER_VALID_DAYS), root.certificate.not_valid_after_utc)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([_common_name(local_names[0])]))
        .issuer_name(root.certificate.subject)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(not_valid_before)
        .not_valid_after(not_valid_after)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True, content_commitment=False, key_encipherment=True,
                data_encipherment=False, key_agreement=False, key_cert_sign=False, crl_sign=False,
                encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectAlternativeName(sorted(names, key=_name_order)), critical=False)
        # Apple requires serverAuth on every TLS server certificate (support.apple.com/103769).
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(private_key.public_key()), critical=False)
        .add_extension(
            # The root's own key, typed as the RSA key it is (its certificate's key type is any).
            x509.AuthorityKeyIdentifier.from_issuer_public_key(root.private_key.public_key()), critical=False,
        )
        .sign(private_key=root.private_key, algorithm=hashes.SHA256())
    )
    return IssuedPair(certificate=certificate, private_key=private_key)


def _name_order(name: x509.GeneralName) -> tuple[str, str]:
    return (type(name).__name__, str(name.value))


def certificate_pem(certificate: x509.Certificate) -> bytes:
    return certificate.public_bytes(serialization.Encoding.PEM)


def private_key_pem(private_key: rsa.RSAPrivateKey) -> bytes:
    return private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.TraditionalOpenSSL,
        encryption_algorithm=serialization.NoEncryption(),
    )
