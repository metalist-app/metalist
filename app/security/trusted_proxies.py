"""Which direct clients are proxies whose word about the real client MetaList takes
(METALIST_FORWARDED_ALLOW_IPS: addresses and ranges, comma-separated, or * for every client).
The web server reads the same setting for its plain listener; this is for MetaList's own HTTPS
listener, which stands in front of it."""

from dataclasses import dataclass
import ipaddress

_EVERYONE = "*"


@dataclass(frozen=True, slots=True)
class TrustedProxies:
    trusts_everyone: bool
    networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]


NO_TRUSTED_PROXIES = TrustedProxies(trusts_everyone=False, networks=())


def read_trusted_proxies(written: str) -> TrustedProxies:
    """The setting as written. An entry that is no address or range raises ValueError, at start."""
    assert isinstance(written, str)
    entries = [entry.strip() for entry in written.split(",") if entry.strip() != ""]
    if entries == [_EVERYONE]:
        return TrustedProxies(trusts_everyone=True, networks=())
    return TrustedProxies(
        trusts_everyone=False, networks=tuple(ipaddress.ip_network(entry, strict=False) for entry in entries),
    )


def is_trusted_proxy(proxies: TrustedProxies, client_ip: str) -> bool:
    if proxies.trusts_everyone:
        return True
    address = ipaddress.ip_address(client_ip)
    return any(address.version == network.version and address in network for network in proxies.networks)
