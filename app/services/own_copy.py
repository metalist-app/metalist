"""A hosted vault's own copy, sent to its owner's browser
(docs/future-plans/hosted-own-copy.md; the maintainer, 2026-12-03).

The copy is the vault as one archive in the backup format (`<vault>-<time>.metalist-backup.tar.gz`),
so it restores into a MetaList on the person's own computer, with the vault's password. It is
made from the live vault and sent as it is made: no archive is ever a file on the service's
disk, and no snapshot is left for the service.

What a download does, in order:

1. Both databases are copied while no change runs, so they agree, and the stored files the
   catalog names are pinned (a file an edit retires meanwhile stays until the download ends).
   The copies go into a work folder in the vault's own folder: the container's TMPDIR is a small
   memory-backed one (commit-and-shutdown-protocol.md §4.1), and a database can be large.
2. The archive is sent, a piece at a time, each member's checksum taken as it goes out. So the
   download starts as soon as the databases are copied, however large the stored files are
   (the hosted service, 2026-12-03: a connection that sends nothing for a minute or two is
   cut by home routers and mobile carriers).
3. The manifest, which says each member's size and checksum, is the archive's last member. A
   restore finds it by name. A download cut off has no manifest, so it is never taken for a
   whole copy.
4. The work folder is removed and the stored files unpinned, however the download ended.
5. Only a download sent whole restarts the reminder's clock (client_state_service.py), with the
   moment the copy was taken: that is how old the person's copy is.

A stop in the middle leaves the work folder; the next start that serves the vault removes it.

The page starts a download with a link, which can carry no header, so it asks for a ticket
first (the request that also says the size) and the link carries the ticket: good once, for
ten minutes, for the session that asked.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime
import hmac
from pathlib import Path
import secrets
import shutil
from threading import Lock
import time

from app.services import safe_log
from app.services.archive_stream import ArchiveMember, SentMember, tar_gz_pieces_closing_with
from app.services.backup_service import (
    archive_manifest_member,
    archive_members_of,
    copy_vault_for_archive,
    unpin_vault_copied_for_archive,
)
from app.services.bulk_operation import bulk_operation_guard
from app.services.client_state_service import remember_own_copy_downloaded
from app.services.input_errors import InputRejected
from app.services.tokens import token_service

# In the vault's folder, beside its databases; one folder inside it per download running.
WORK_FOLDER_NAME = "own-copy-work"
_SECONDS_PER_MINUTE = 60
# Long enough to read the dialog and press Download; a ticket left over is of no use after.
_TICKET_MINUTES = 10
TICKET_SECONDS = _TICKET_MINUTES * _SECONDS_PER_MINUTE
_TICKET_RANDOM_BYTES = 32
_DOWNLOAD_NAME_RANDOM_BYTES = 8


@dataclass(frozen=True)
class _Ticket:
    text: str
    # The session that asked for it: the download is that session's.
    token: str
    good_until: float


class OwnCopyTickets:
    """The one ticket waiting to be used. A vault's server has one owner, so a new ticket takes
    the place of one not used yet."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._waiting: _Ticket | None = None

    def issue(self, *, token: str, now_seconds: float) -> str:
        ticket = _Ticket(
            text=secrets.token_urlsafe(_TICKET_RANDOM_BYTES), token=token, good_until=now_seconds + TICKET_SECONDS,
        )
        with self._lock:
            self._waiting = ticket
        return ticket.text

    def redeem(self, *, ticket: str, now_seconds: float) -> str:
        """The session a ticket was issued to; the ticket is used up. One that is unknown, used
        or too old is refused in words: the person presses the command again."""
        with self._lock:
            waiting = self._waiting
            is_the_waiting_one = waiting is not None and hmac.compare_digest(
                ticket.encode("utf-8"), waiting.text.encode("utf-8"),
            )
            if is_the_waiting_one:
                self._waiting = None
        if waiting is None or not is_the_waiting_one or now_seconds > waiting.good_until:
            raise InputRejected("This download is no longer waiting. Choose Download Your Own Copy… again.")
        return waiting.token


own_copy_tickets = OwnCopyTickets()


def work_folder_of(database_path: Path) -> Path:
    return database_path.parent / WORK_FOLDER_NAME


def _new_download_folder(database_path: Path) -> Path:
    folder = work_folder_of(database_path) / secrets.token_hex(_DOWNLOAD_NAME_RANDOM_BYTES)
    folder.mkdir(parents=True)
    return folder


def delete_work_a_stop_left(*, database_path: Path) -> int:
    """At a start that serves the vault, when no download can be running: the database copies of
    downloads a stop cut off. Returns how many downloads' copies went."""
    work_folder = work_folder_of(database_path)
    if not work_folder.exists():
        return 0
    left = sorted(work_folder.iterdir())
    shutil.rmtree(work_folder)
    if left:
        safe_log.log_event("INFO", "own_copy.work_deleted", count=len(left))
    return len(left)


def _remember_sent(*, taken_at: datetime, token: str) -> None:
    """The copy was sent whole: the reminder's clock restarts from the moment it was taken. A
    session signed out while its download ran has no preferences to write to any more; its
    copy was still sent."""
    if not token_service.verify_token(token):
        return
    with bulk_operation_guard.holding_the_one_writer():
        remember_own_copy_downloaded(moment=taken_at, token=token)


def own_copy_pieces(*, database_path: Path, now_utc: datetime, token: str) -> Iterator[bytes]:
    """The vault's own copy as it is sent. Nothing happens until the first piece is asked for,
    so a response that never starts leaves nothing behind."""
    began = time.perf_counter()
    download_folder = _new_download_folder(database_path)
    try:
        with bulk_operation_guard.holding_the_one_writer():
            copied = copy_vault_for_archive(database_path=database_path, directory=download_folder)
        if copied.missing_files:
            # The copy goes out without them and says so; the hosted service hears of it here.
            safe_log.log_event("ERROR", "own_copy.stored_files_missing", count=len(copied.missing_files))
        try:
            def manifest_of(sent: tuple[SentMember, ...]) -> ArchiveMember:
                return archive_manifest_member(copied, now_utc=now_utc, sent=sent)

            yield from tar_gz_pieces_closing_with(
                archive_members_of(copied), modified_at=int(now_utc.timestamp()), closing_member=manifest_of,
            )
        finally:
            unpin_vault_copied_for_archive(database_path=database_path, copied=copied)
    finally:
        shutil.rmtree(download_folder)
    _remember_sent(taken_at=now_utc, token=token)
    safe_log.log_event("INFO", "own_copy.sent", seconds=time.perf_counter() - began)
