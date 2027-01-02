"""On the hosted service a database connection's cache is sized from the container's environment
(docs/ready-to-build/deployment-profiles.md §4): a process there has a hard memory limit and no
swap. On the person's own computer it is as it always was."""

from contextlib import closing
import sqlite3

import pytest

from app.db.cache_size import CACHE_VARIABLE_NAME, HOSTED_CACHE_MIB, cache_size_pragma, reading_once
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME

HOSTED = {DEPLOYMENT_VARIABLE_NAME: "hosted"}


@pytest.mark.parametrize("profile", [{}, {DEPLOYMENT_VARIABLE_NAME: "personal"}, {DEPLOYMENT_VARIABLE_NAME: "self-hosted"}])
def test_off_hosted_the_cache_is_unchanged_whatever_the_variable_says(profile: dict[str, str]) -> None:
    # A positive cache_size is in pages: half a million, about 2 GB at SQLite's 4 KiB pages.
    assert cache_size_pragma(environ=profile) == "PRAGMA cache_size=500000"
    assert cache_size_pragma(environ={**profile, CACHE_VARIABLE_NAME: "32"}) == "PRAGMA cache_size=500000"


def test_on_hosted_the_cache_is_small_unless_the_container_says_otherwise() -> None:
    # A negative cache_size is in KiB.
    assert HOSTED_CACHE_MIB == 64
    assert cache_size_pragma(environ=HOSTED) == "PRAGMA cache_size=-65536"
    assert cache_size_pragma(environ={**HOSTED, CACHE_VARIABLE_NAME: "256"}) == "PRAGMA cache_size=-262144"


@pytest.mark.parametrize("wrong", ["", "0", "-64", "64MiB", "1.5", " 64"])
def test_a_cache_size_that_is_no_positive_whole_number_stops_the_hosted_start(wrong: str) -> None:
    with pytest.raises(RuntimeError, match=CACHE_VARIABLE_NAME):
        cache_size_pragma(environ={**HOSTED, CACHE_VARIABLE_NAME: wrong})


def _cache_size(connection: sqlite3.Connection) -> int:
    return connection.execute("PRAGMA cache_size").fetchone()[0]


@pytest.mark.parametrize(("profile", "usual"), [({}, 500000), ({**HOSTED, CACHE_VARIABLE_NAME: "256"}, -262144)])
def test_a_read_of_the_whole_vault_keeps_a_small_cache_and_then_the_usual_one(profile: dict[str, str], usual: int) -> None:
    with closing(sqlite3.connect(":memory:")) as connection:
        connection.execute(cache_size_pragma(environ=profile))
        with reading_once(connection, environ=profile):
            assert _cache_size(connection) == -2048
        assert _cache_size(connection) == usual

        with pytest.raises(RuntimeError, match="a damaged note"), reading_once(connection, environ=profile):
            raise RuntimeError("a damaged note")
        assert _cache_size(connection) == usual
