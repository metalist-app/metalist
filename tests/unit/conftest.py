"""Checks that the rendered-HTML pass removes nothing the renderers emit.

The pass (app/security/rendered_html.py) is a safety net: every tag and attribute the
renderers produce is on its allowlist, so for MetaList's own output it changes only the
spelling (quoting, entities, how empty elements are closed), never the markup. A
renderer that adds a tag or attribute the allowlist lacks would lose it silently in the
browser. This conftest runs that comparison on every pass in the unit suite, so it fails
the test that rendered it instead.
"""

from __future__ import annotations

import re
from html.parser import HTMLParser

import nh3
import pytest

from app.db.file_session import begin_file_writer
from app.models.database import SafeSession
from app.security import rendered_html
from app.services import auth_cache_state
from app.services import file_storage
from app.services import link_titles
from app.services.agent import provider_limits
from app.services.agent import runtime as agent_runtime_module
from app.services.file_text_search import file_texts
from app.services.pdf_first_pages import pdf_first_pages


# Elements that never have an end tag in HTML.
_VOID_ELEMENTS = frozenset({
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
})


# An attribute name as written (SVG's viewBox keeps its case in the parsed page).
_ATTRIBUTE_NAME_RE = re.compile(r"""\s([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=""")
_URL_SCHEME_RE = re.compile(r"^\s*([A-Za-z][A-Za-z0-9+.-]*):")


class _TokenCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tokens: list[tuple[object, ...]] = []
        self.attributes_by_tag: dict[str, set[str]] = {}
        self.url_schemes: set[str] = set()

    def _add_text(self, text: str) -> None:
        if len(self.tokens) > 0 and self.tokens[-1][0] == "text":
            self.tokens[-1] = ("text", f"{self.tokens[-1][1]}{text}")
            return
        self.tokens.append(("text", text))

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        names = self.attributes_by_tag.setdefault(tag, set())
        names.update(_ATTRIBUTE_NAME_RE.findall(self.get_starttag_text()))
        names.update(name for name, _value in attrs)
        for _name, value in attrs:
            if value is not None and _URL_SCHEME_RE.match(value):
                self.url_schemes.add(_URL_SCHEME_RE.match(value).group(1).casefold())
        # Both sides are nh3's writing, so every attribute has a value; an empty style
        # attribute styles nothing, and the pass drops it.
        normalized = tuple(sorted(
            (name, value) for name, value in attrs if not (name == "style" and value.strip() == "")
        ))
        self.tokens.append(("start", tag, normalized))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag not in _VOID_ELEMENTS:
            self.tokens.append(("end", tag))

    def handle_endtag(self, tag: str) -> None:
        if tag in _VOID_ELEMENTS:
            return
        self.tokens.append(("end", tag))

    def handle_data(self, data: str) -> None:
        self._add_text(data)

    def handle_comment(self, data: str) -> None:
        # The pass strips comments; renderers emit none that the page relies on.
        return


def _collect(html: str) -> _TokenCollector:
    collector = _TokenCollector()
    collector.feed(html)
    collector.close()
    return collector


def _parsed_as_the_page_would(html: str) -> str:
    """The rendered HTML through the same HTML5 parser and writer as the pass, keeping
    every tag and attribute it has: it differs from the pass's output only by what the
    allowlist removed (a <div> inside a <p> closes the <p> in both)."""
    collector = _collect(html)
    return nh3.Cleaner(
        tags=set(collector.attributes_by_tag),
        clean_content_tags=set(),
        attributes={tag: set(names) for tag, names in collector.attributes_by_tag.items()},
        strip_comments=True,
        link_rel=None,
        url_schemes=collector.url_schemes,
    ).clean(html)


def assert_pass_removed_nothing(*, rendered: str, sanitized: str) -> None:
    before = _collect(_parsed_as_the_page_would(rendered)).tokens
    after = _collect(sanitized).tokens
    if before == after:
        return
    for index, (expected, actual) in enumerate(zip(before, after)):
        if expected != actual:
            raise AssertionError(
                f"the rendered-HTML pass changed the renderer's markup at token {index}: "
                f"rendered {expected!r}, sent {actual!r}. Add what the renderer emits to "
                f"app/security/rendered_html.py, or stop emitting it.\nrendered: {rendered[:2000]}"
            )
    raise AssertionError(
        f"the rendered-HTML pass changed the number of tokens ({len(before)} rendered, "
        f"{len(after)} sent).\nrendered: {rendered[:2000]}"
    )


class _CheckedCleaner:
    def __init__(self, cleaner) -> None:
        self._cleaner = cleaner

    def clean(self, html: str) -> str:
        sanitized = self._cleaner.clean(html)
        assert_pass_removed_nothing(rendered=html, sanitized=sanitized)
        return sanitized


class _RecordedLookups:
    """The background workers for link-title and site-icon lookups, in a unit test: each lookup
    asked for is recorded, none runs. Unit tests run outside the server's test mode, so a
    render that met an unknown link started a real lookup, which could reach the network and
    ran on into the next test (CI, 2026-10-26; tests/unit/test_no_background_lookups.py)."""

    def __init__(self) -> None:
        self.submitted: list[tuple[object, tuple[object, ...]]] = []

    def submit(self, job, *args) -> None:
        self.submitted.append((job, args))


class _SavedRateLimitsInMemory:
    """The vault's saved rate limits for unit tests (saved_rate_limits.py writes app_settings)."""

    def __init__(self) -> None:
        self.saved: dict[tuple[str, str], object] = {}
        self.saves: list[tuple[tuple[str, str], object]] = []

    def load(self, *, base_url: str, model: str):
        return self.saved.get((base_url, model))

    def save(self, *, base_url: str, model: str, limits) -> None:
        self.saved[(base_url, model)] = limits
        self.saves.append(((base_url, model), limits))


@pytest.fixture(autouse=True)
def saved_rate_limits(monkeypatch):
    """A unit test's AI calls save and read rate limits in memory, not in a vault it may not have."""
    store = _SavedRateLimitsInMemory()
    monkeypatch.setattr(provider_limits, "_SAVED_LIMITS", store)
    return store


class _SavedTimingsInMemory:
    """The vault's saved model timings for unit tests (saved_rate_limits.py writes app_settings)."""

    def __init__(self) -> None:
        self.saved: dict[tuple[str, str], object] = {}
        self.saves: list[tuple[tuple[str, str], object]] = []

    def load(self, *, base_url: str, model: str):
        return self.saved.get((base_url, model))

    def save(self, *, base_url: str, model: str, timing) -> None:
        self.saved[(base_url, model)] = timing
        self.saves.append(((base_url, model), timing))


@pytest.fixture(autouse=True)
def saved_model_timings(monkeypatch):
    """A unit test's summaries save and read model timings in memory, not in a vault it may not have."""
    store = _SavedTimingsInMemory()
    monkeypatch.setattr(agent_runtime_module, "_SAVED_TIMINGS", store)
    return store


@pytest.fixture(autouse=True)
def _no_background_lookups(monkeypatch):
    monkeypatch.setattr(link_titles, "_FETCHER_EXECUTOR", _RecordedLookups())


@pytest.fixture(autouse=True)
def _no_background_file_texts(monkeypatch):
    """A file stored in a unit test starts no background text extraction (file_text_search.py):
    it ran on into the next tests against databases they had replaced (2026-11-01). A test that
    wants files' text calls file_texts.refresh() itself; no filters carry over between tests."""
    monkeypatch.setattr(file_texts, "refresh_in_background", lambda: None)
    file_texts.clear()
    yield
    file_texts.clear()


_START_IN_MEMORY = SafeSession.use_memory_db.__func__


def _in_memory_with_no_files(cls):
    """A fresh in-memory notes database comes with an empty file catalog, as a new vault does."""
    started = _START_IN_MEMORY(cls)
    with begin_file_writer() as connection:
        connection.execute("DELETE FROM files")
    return started


@pytest.fixture(autouse=True)
def _no_files_from_earlier_tests(monkeypatch):
    """The in-memory file catalog lives for the whole test process, and since a file whose contents
    are already stored is that file (docs/design/file-storage.md, "The same file twice"), storing
    one reads the other files' seals: a file an earlier test sealed with its own key can't be read
    with this test's (2026-12-07). So a test that starts an in-memory notes database finds no files
    from earlier tests. Only the in-memory catalog is emptied, never a vault's file on disk."""
    monkeypatch.setattr(SafeSession, "use_memory_db", classmethod(_in_memory_with_no_files))


@pytest.fixture(autouse=True)
def _no_background_first_pages(monkeypatch):
    """A PDF stored in a unit test draws no first page in the background (pdf_first_pages.py), for
    the same reason as file texts: a test that wants first pages calls pdf_first_pages.refresh()."""
    monkeypatch.setattr(pdf_first_pages, "refresh_in_background", lambda: None)


@pytest.fixture(autouse=True)
def _page_ready_starts_no_file_jobs(monkeypatch):
    """page_is_ready() in a unit test starts neither file job above, nor the count of stored copies. The listeners registered when
    the modules were imported hold the real methods, which the two fixtures above do not replace:
    a first-pages job started by a reference-suggestions test ran on into later tests and found
    their database locked (Windows, CI, 2026-11-15)."""
    file_jobs = (file_texts, pdf_first_pages)
    kept = [listener for listener in auth_cache_state._ready_listeners
            if getattr(listener, "__self__", None) not in file_jobs
            and listener is not file_storage._log_stored_copies_once_loaded]
    assert len(kept) < len(auth_cache_state._ready_listeners), "the file jobs register themselves for page ready"
    monkeypatch.setattr(auth_cache_state, "_ready_listeners", kept)


@pytest.fixture
def unchecked_rendered_html_pass():
    """For a test that feeds the pass unsafe markup on purpose, so it is meant to remove some."""
    return


@pytest.fixture(autouse=True)
def _rendered_html_pass_removes_nothing(request, monkeypatch):
    if "unchecked_rendered_html_pass" in request.fixturenames:
        return
    cleaner = rendered_html._build_rendered_cleaner()
    monkeypatch.setattr(rendered_html, "_build_rendered_cleaner", lambda: _CheckedCleaner(cleaner))
    exported_cleaner = rendered_html._build_exported_cleaner()
    monkeypatch.setattr(rendered_html, "_build_exported_cleaner", lambda: _CheckedCleaner(exported_cleaner))
