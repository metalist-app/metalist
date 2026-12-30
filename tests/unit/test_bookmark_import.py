"""Importing a browser's bookmarks export (docs/design/bookmark-import.md). The sample
is made up in the structure of a real Firefox export (checked 2026-11-02): the outermost list
is the Bookmarks Menu itself, the toolbar a folder marked PERSONAL_TOOLBAR_FOLDER."""

from __future__ import annotations

from datetime import datetime, timezone
import json

import pytest

import app.api.routes.imports as imports_routes
from app.services import applied_changes
from app.services.bookmark_import import (
    BOOKMARKLET,
    BROWSER_PAGE,
    COMPUTER_FILE,
    NO_ADDRESS,
    SMART_FOLDER,
    is_bookmarks_export,
    read_bookmarks,
)
from app.services.input_errors import InputRejected
from app.services.note_store import store
from app.services.store import store as tree
from app.usecases.import_bookmarks import CmdImportBookmarks, CmdPreviewBookmarkImport
from tests.unit.test_super_tag_last_values import live_database  # noqa: F401 (the fixture)

# 2019-03-03 12:00 UTC and 2020-01-02 00:00 UTC, in seconds as browsers write them.
_MARCH_2019 = 1551614400
_JANUARY_2020 = 1577923200
_IMPORTED_AT = datetime(2026, 11, 2, 10, 0, tzinfo=timezone.utc)

_FIREFOX_LIKE = f"""<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file. -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks Menu</H1>

<DL><p>
    <DT><H3 ADD_DATE="{_MARCH_2019}" LAST_MODIFIED="{_MARCH_2019}">Recipes</H3>
    <DL><p>
        <DT><H3 ADD_DATE="{_MARCH_2019}" LAST_MODIFIED="{_MARCH_2019}">Soups &amp; Stews</H3>
        <DL><p>
            <DT><A HREF="https://example.com/leek-soup" ADD_DATE="{_MARCH_2019}" LAST_MODIFIED="{_JANUARY_2020}" ICON_URI="https://example.com/favicon.ico" ICON="data:image/png;base64,AAAA">Leek soup &amp; bread</A>
        </DL><p>
        <DT><A HREF="https://example.org/lasagna" ADD_DATE="{_JANUARY_2020}" LAST_MODIFIED="{_JANUARY_2020}" TAGS="dinner,family favourites">Mom's lasagna</A>
    </DL><p>
    <DT><A HREF="https://example.net/menu-top" ADD_DATE="{_JANUARY_2020}" LAST_MODIFIED="{_JANUARY_2020}">Loose in the menu</A>
    <DT><A HREF="file:///Users/someone/Documents/plan.pdf" ADD_DATE="{_JANUARY_2020}">A file</A>
    <DT><A HREF="about:config" ADD_DATE="{_JANUARY_2020}">Config</A>
    <DT><A HREF="javascript:alert(1)" ADD_DATE="{_JANUARY_2020}">A bookmarklet</A>
    <DT><A HREF="place:sort=8&amp;maxResults=10" ADD_DATE="{_JANUARY_2020}">Most Visited</A>
    <DT><A HREF="" ADD_DATE="{_JANUARY_2020}">Nowhere</A>
    <DT><H3 ADD_DATE="{_MARCH_2019}" LAST_MODIFIED="{_MARCH_2019}" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks Toolbar</H3>
    <DL><p>
        <DT><A HREF="https://example.com/leek-soup" ADD_DATE="{_JANUARY_2020}" LAST_MODIFIED="{_JANUARY_2020}">Leek soup again</A>
        <DT><A HREF="https://example.com/on-the-bar" ADD_DATE="{_JANUARY_2020}" LAST_MODIFIED="{_JANUARY_2020}">On the bar</A>
        <DT><H3 ADD_DATE="{_MARCH_2019}" LAST_MODIFIED="{_MARCH_2019}">Work</H3>
        <DL><p>
            <DT><A HREF="https://example.com/standup" ADD_DATE="{_JANUARY_2020}" LAST_MODIFIED="{_JANUARY_2020}">Standup notes</A>
            <DT><A HREF="https://example.com/standup" ADD_DATE="{_JANUARY_2020}" LAST_MODIFIED="{_JANUARY_2020}">Standup notes</A>
        </DL><p>
    </DL><p>
    <DT><A HREF="https://example.com/untitled" ADD_DATE="{_JANUARY_2020}"></A>
</DL><p>
"""


def _by_address():
    return {bookmark.address: bookmark for bookmark in read_bookmarks(_FIREFOX_LIKE).bookmarks}


def test_an_export_is_recognized_by_its_first_line_not_its_name() -> None:
    assert is_bookmarks_export(_FIREFOX_LIKE)
    assert is_bookmarks_export("﻿\n  <!doctype netscape-bookmark-file-1>\n<DL></DL>")
    assert not is_bookmarks_export("<!DOCTYPE html><html><body><a href='https://example.com'>x</a></body></html>")


def test_a_web_page_is_refused_with_a_sentence() -> None:
    with pytest.raises(InputRejected, match="isn't a bookmarks export"):
        read_bookmarks("<!DOCTYPE html><html></html>")


def test_only_website_addresses_come_in_in_the_files_order() -> None:
    assert list(_by_address()) == [
        "https://example.com/leek-soup", "https://example.org/lasagna", "https://example.net/menu-top",
        "https://example.com/on-the-bar", "https://example.com/standup", "https://example.com/untitled",
    ]


def test_the_rest_is_left_out_with_why() -> None:
    left_out = [(item.title, item.kind) for item in read_bookmarks(_FIREFOX_LIKE).left_out]

    assert left_out == [
        ("A file", COMPUTER_FILE), ("Config", BROWSER_PAGE), ("A bookmarklet", BOOKMARKLET),
        ("Most Visited", SMART_FOLDER), ("Nowhere", NO_ADDRESS),
    ]


def test_the_toolbar_is_no_folder_level_and_the_menus_own_folders_are_kept() -> None:
    bookmarks = _by_address()

    assert bookmarks["https://example.com/on-the-bar"].folders == ((),)
    assert bookmarks["https://example.com/standup"].folders == (("Work",),)
    assert bookmarks["https://example.org/lasagna"].folders == (("Recipes",),)
    assert bookmarks["https://example.net/menu-top"].folders == ((),)


def test_one_address_is_one_bookmark_with_every_folder_holding_it() -> None:
    soup = _by_address()["https://example.com/leek-soup"]

    assert soup.folders == (("Recipes", "Soups & Stews"), ())
    assert soup.title == "Leek soup & bread"
    assert soup.added_at == datetime.fromtimestamp(_MARCH_2019, tz=timezone.utc)
    # Twice in one folder: that folder once.
    assert _by_address()["https://example.com/standup"].folders == (("Work",),)


def test_firefox_tags_are_read() -> None:
    assert _by_address()["https://example.org/lasagna"].tags == ("dinner", "family favourites")


def test_the_summary_counts_what_comes_in_and_what_is_left_out(live_database) -> None:  # noqa: F811
    preview = CmdPreviewBookmarkImport(file_text=_FIREFOX_LIKE, folder_prefix="Bookmarks", imported_at=_IMPORTED_AT).execute()

    assert preview["prefixFolder"] == "Bookmarks/"
    assert preview["bookmarkCount"] == 6
    assert preview["folderCount"] == 3
    assert preview["leftOut"] == [
        ["A file", COMPUTER_FILE], ["Config", BROWSER_PAGE], ["A bookmarklet", BOOKMARKLET],
        ["Most Visited", SMART_FOLDER], ["Nowhere", NO_ADDRESS],
    ]


def test_each_bookmark_is_one_note_at_the_top_its_title_linked(live_database) -> None:  # noqa: F811
    result = CmdImportBookmarks(
        file_text=_FIREFOX_LIKE, folder_prefix="Bookmarks", token="", imported_at=_IMPORTED_AT,
    ).execute()

    assert result["noteCount"] == 6
    assert result["sourceTag"] == "imported:source=bookmarks:at=" + _IMPORTED_AT.astimezone().strftime("%Y-%m-%dT%H:%M")
    roots = [store.get_note(note_id) for note_id in tree.children(None)]
    assert len(roots) == 6
    soup, lasagna, menu_top, on_the_bar, standup, untitled = roots
    assert soup.content == '<a href="https://example.com/leek-soup">Leek soup &amp; bread</a>'
    assert soup.tags.split() == ["Bookmarks/Recipes/Soups-&-Stews/", "Bookmarks/", result["sourceTag"]]
    assert lasagna.tags.split() == ["Bookmarks/Recipes/", "dinner", "family-favourites", result["sourceTag"]]
    assert menu_top.tags.split() == ["Bookmarks/", result["sourceTag"]]
    assert on_the_bar.tags.split() == ["Bookmarks/", result["sourceTag"]]
    assert standup.tags.split() == ["Bookmarks/Work/", result["sourceTag"]]
    assert untitled.content == "https://example.com/untitled"
    assert soup.created_at == datetime.fromtimestamp(_MARCH_2019, tz=timezone.utc)
    assert soup.updated_at == datetime.fromtimestamp(_JANUARY_2020, tz=timezone.utc)


def test_bookmarks_say_whether_they_made_a_new_folder(live_database) -> None:  # noqa: F811
    # The second brings one bookmark the first did not have.
    results = [
        CmdImportBookmarks(
            file_text=file_text, folder_prefix="Bookmarks", token="", imported_at=_IMPORTED_AT,
        ).execute()
        for file_text in (_FIREFOX_LIKE, _with_one_more(_FIREFOX_LIKE))
    ]

    assert [result["isNewFolder"] for result in results] == [True, False]


# Reported 2026-11-27: importing the same file again silently added every bookmark again.
_LATER = datetime(2026, 11, 27, 15, 40, tzinfo=timezone.utc)
def _import(file_text: str, *, folder: str, at: datetime) -> dict:
    return CmdImportBookmarks(
        file_text=file_text, folder_prefix=folder, token="", imported_at=at,
    ).execute()


def _with_one_more(file_text: str) -> str:
    """The export with a bookmark added since, at its end."""
    closing = "</DL><p>\n"
    assert file_text.endswith(closing)
    return file_text[:-len(closing)] + '    <DT><A HREF="https://example.com/new-since" ADD_DATE="1577923200">New since</A>\n' + closing


def test_importing_again_says_what_is_already_there_and_adds_only_the_new_ones(live_database) -> None:  # noqa: F811
    _import(_FIREFOX_LIKE, folder="Bookmarks", at=_IMPORTED_AT)
    assert len(tree.children(None)) == 6

    again = _with_one_more(_FIREFOX_LIKE)
    preview = CmdPreviewBookmarkImport(file_text=again, folder_prefix="Bookmarks", imported_at=_LATER).execute()
    assert (preview["bookmarkCount"], preview["alreadyThereCount"]) == (7, 6)
    assert preview["importedBefore"] == _IMPORTED_AT.astimezone().strftime("%Y-%m-%dT%H:%M")

    result = _import(again, folder="Bookmarks", at=_LATER)
    assert (result["noteCount"], result["skippedCount"]) == (1, 6)
    assert len(tree.children(None)) == 7
    assert "new-since" in store.get_note(result["firstRootId"]).content


def test_an_import_asked_about_again_says_what_came_in_and_adds_nothing(live_database, monkeypatch) -> None:  # noqa: F811
    """The connection dropped while the import worked: the page asks again with its change ID."""
    monkeypatch.setattr(imports_routes, "require_request_auth_token", lambda request: "")
    monkeypatch.setattr(imports_routes, "build_catalog_in_background", lambda: None)

    def asked() -> dict:
        token = applied_changes.enter_request("3f0c8a52-6a1d-4b7e-9c55-0d2f4e6a8b10")
        try:
            return imports_routes.import_bookmarks(request=None, body={"fileText": _FIREFOX_LIKE, "prefixFolder": "Saved"})
        finally:
            applied_changes.leave_request(token)

    first = asked()
    notes = set(store.snapshot())
    again = asked()

    assert first["noteCount"] == len(notes) > 0
    assert json.loads(again.body) == {**first, "alreadyApplied": True}
    assert set(store.snapshot()) == notes


def test_nothing_new_is_refused_with_a_sentence(live_database) -> None:  # noqa: F811
    _import(_FIREFOX_LIKE, folder="Bookmarks", at=_IMPORTED_AT)
    with pytest.raises(InputRejected, match="Every bookmark in this file is already in Bookmarks/: there is nothing new to import"):
        _import(_FIREFOX_LIKE, folder="Bookmarks", at=_LATER)
    assert len(tree.children(None)) == 6


def test_bookmarks_in_another_folder_are_not_already_there(live_database) -> None:  # noqa: F811
    _import(_FIREFOX_LIKE, folder="Bookmarks", at=_IMPORTED_AT)
    preview = CmdPreviewBookmarkImport(file_text=_FIREFOX_LIKE, folder_prefix="Work-bookmarks", imported_at=_LATER).execute()
    assert (preview["alreadyThereCount"], preview["importedBefore"]) == (0, "")
    first = CmdPreviewBookmarkImport(file_text=_FIREFOX_LIKE, folder_prefix="Elsewhere", imported_at=_IMPORTED_AT).execute()
    assert first["alreadyThereCount"] == 0


# Bookmarks dropped while the `journal` search was showing came in tagged `journal`, among the
# journal entries (the maintainer, 2026-11-11): the request carries no search, and the notes get
# the import's own tags alone.
def test_a_dropped_import_takes_none_of_the_searchs_tags(live_database, monkeypatch) -> None:  # noqa: F811
    monkeypatch.setattr(imports_routes, "require_request_auth_token", lambda request: "")
    monkeypatch.setattr(imports_routes, "build_catalog_in_background", lambda: None)

    result = imports_routes.import_bookmarks.__wrapped__(request=None, body={
        "fileText": _FIREFOX_LIKE, "prefixFolder": "Bookmarks",
    })

    menu_top = store.get_note(tree.children(None)[2])
    assert menu_top.tags.split() == ["Bookmarks/", result["sourceTag"]]
