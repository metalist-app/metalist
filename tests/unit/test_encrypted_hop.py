"""The encrypted hop between the hosted service's proxy and a vault's process (the maintainer,
2026-12-01; docs/ready-to-build/deployment-profiles.md §4): with a certificate the container
serves HTTPS alone on its own address, and what a trusted proxy says about the real client is
kept, so failed sign-ins count against that client and not against the proxy."""

import pytest

import main as main_entrypoint
from app import server_runtime
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME
from app.security.trusted_proxies import NO_TRUSTED_PROXIES, is_trusted_proxy, read_trusted_proxies

HOSTED = {DEPLOYMENT_VARIABLE_NAME: "hosted"}
FROM_THE_PROXY = (
    ("Host", "notes.example.com"),
    ("X-Forwarded-For", "203.0.113.9"),
    ("X-Forwarded-Proto", "https"),
    ("X-Forwarded-Host", "elsewhere.example.com"),
    ("Forwarded", "for=198.51.100.1"),
)


def _forwarded(client_ip: str, trusted: str) -> dict[str, str]:
    return main_entrypoint._build_https_proxy_forward_headers(
        incoming_headers=FROM_THE_PROXY, client_ip=client_ip, trusted_proxies=read_trusted_proxies(trusted))


def test_trusted_proxies_are_addresses_and_ranges() -> None:
    proxies = read_trusted_proxies("10.0.0.0/16, 192.0.2.7 ,::1")
    assert [is_trusted_proxy(proxies, address) for address in ("10.0.3.4", "192.0.2.7", "::1")] == [True, True, True]
    assert [is_trusted_proxy(proxies, address) for address in ("10.1.0.1", "192.0.2.8", "203.0.113.9", "fe80::1")] == [False] * 4
    assert is_trusted_proxy(read_trusted_proxies("*"), "203.0.113.9") is True
    assert is_trusted_proxy(NO_TRUSTED_PROXIES, "127.0.0.1") is False
    assert read_trusted_proxies("") == NO_TRUSTED_PROXIES
    with pytest.raises(ValueError):
        read_trusted_proxies("10.0.0.0/16, not-an-address")


def test_what_a_trusted_proxy_says_about_the_client_is_kept_and_the_proxy_added() -> None:
    assert _forwarded("10.0.3.4", "10.0.0.0/16") == {
        "Host": "notes.example.com",
        # The web server reads this from the right, past every trusted address: the client is 203.0.113.9.
        "X-Forwarded-For": "203.0.113.9, 10.0.3.4",
        "X-Forwarded-Proto": "https",
    }


def test_what_anyone_else_says_about_the_client_is_dropped_as_before() -> None:
    # A client that is no trusted proxy cannot name another address as its own.
    assert _forwarded("198.51.100.20", "10.0.0.0/16") == {
        "Host": "notes.example.com", "X-Forwarded-For": "198.51.100.20", "X-Forwarded-Proto": "https"}
    assert _forwarded("10.0.3.4", "") == {
        "Host": "notes.example.com", "X-Forwarded-For": "10.0.3.4", "X-Forwarded-Proto": "https"}


def test_a_trusted_proxy_that_names_no_client_is_itself_the_client() -> None:
    headers = main_entrypoint._build_https_proxy_forward_headers(
        incoming_headers=(("Host", "notes.example.com"),), client_ip="10.0.3.4", trusted_proxies=read_trusted_proxies("10.0.0.0/16"))
    assert headers == {"Host": "notes.example.com", "X-Forwarded-For": "10.0.3.4", "X-Forwarded-Proto": "https"}


def test_the_https_listener_trusts_only_proxies_named_outright() -> None:
    """Unset, the plain listener trusts this computer, as it always has; the HTTPS listener trusts
    nobody, so on a person's own computer nothing changes."""
    assert server_runtime.https_listener_trusted_proxies(environ={}) == NO_TRUSTED_PROXIES
    named = server_runtime.https_listener_trusted_proxies(environ={"METALIST_FORWARDED_ALLOW_IPS": "10.0.0.0/16"})
    assert named == read_trusted_proxies("10.0.0.0/16")
    assert [is_trusted_proxy(named, address) for address in ("10.0.3.4", "127.0.0.1")] == [True, False]


def test_behind_its_own_https_listener_the_server_trusts_that_listener() -> None:
    """The HTTPS listener hands requests on from this computer. Named proxies alone left it
    untrusted, so every client looked like this computer itself."""
    assert server_runtime.plain_listener_forwarded_allow_ips(configured="10.0.0.0/16", has_https_listener=True) == "10.0.0.0/16,127.0.0.1,::1"
    assert server_runtime.plain_listener_forwarded_allow_ips(configured="10.0.0.0/16", has_https_listener=False) == "10.0.0.0/16"
    assert server_runtime.plain_listener_forwarded_allow_ips(configured="*", has_https_listener=True) == "*"


def test_on_hosted_with_a_certificate_plain_http_is_for_this_computer_alone() -> None:
    serves = server_runtime.plain_listener_host
    assert serves(environ=HOSTED, bind_host="0.0.0.0", https_port=8443) == "127.0.0.1"
    # Without a certificate the proxy speaks plain HTTP to the container, as before.
    assert serves(environ=HOSTED, bind_host="0.0.0.0", https_port=None) == "0.0.0.0"
    # On a person's own computer both ports are where the vault is shared, as before.
    for elsewhere in ({}, {DEPLOYMENT_VARIABLE_NAME: "self-hosted"}):
        assert serves(environ=elsewhere, bind_host="0.0.0.0", https_port=8443) == "0.0.0.0"
        assert serves(environ=elsewhere, bind_host="127.0.0.1", https_port=8443) == "127.0.0.1"
