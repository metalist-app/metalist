"""How much memory a database connection may use for its cache
(docs/ready-to-build/deployment-profiles.md §4). On the person's own computer it is generous, as
it always was. On the hosted service a process has a hard memory limit and no swap, so the cache
is small unless the container's environment gives a size."""

from collections.abc import Mapping

from app.deployment_profile import HOSTED_DEPLOYMENT, resolve_deployment_profile

CACHE_VARIABLE_NAME = "METALIST_DATABASE_CACHE_MIB"
# SQLite counts a positive cache_size in pages: about 2 GB at its 4 KiB pages.
_OWN_COMPUTER_CACHE_PAGES = 500000
# Until the container says otherwise (the hosted service's suggestion, 2026-12-01).
HOSTED_CACHE_MIB = 64
_KIB_PER_MIB = 1024


def cache_size_pragma(*, environ: Mapping[str, str]) -> str:
    """The PRAGMA that sizes a connection's cache. SQLite counts a negative cache_size in KiB."""
    if resolve_deployment_profile(environ=environ) != HOSTED_DEPLOYMENT:
        return f"PRAGMA cache_size={_OWN_COMPUTER_CACHE_PAGES}"
    if CACHE_VARIABLE_NAME not in environ:
        return f"PRAGMA cache_size=-{HOSTED_CACHE_MIB * _KIB_PER_MIB}"
    written = environ[CACHE_VARIABLE_NAME]
    if not written.isascii() or not written.isdigit() or int(written) < 1:
        raise RuntimeError(f"{CACHE_VARIABLE_NAME} must be a whole number of MiB, 1 or more, got: {written!r}")
    return f"PRAGMA cache_size=-{int(written) * _KIB_PER_MIB}"
