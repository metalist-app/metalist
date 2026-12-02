"""On the hosted service a vault holds so many notes and so many bytes of files, by its plan
(docs/ready-to-build/deployment-profiles.md §4). The container's environment gives both limits;
a hosted start without them stops. Elsewhere there is no limit.

Past a limit, what would add notes or files is refused whole, before anything changes, and says
how much it needs and how much room is left. Nothing else is refused: editing, moving, tagging,
deleting, Undo, restoring a snapshot, export, Lock and unlock all go on as ever. So does Replace
Password, though it keeps the old password in a new note: changing a password is never refused."""

from collections.abc import Mapping
from dataclasses import dataclass
import os

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.services.file_registry import file_registry
from app.services.input_errors import InputRejected
from app.services.store import store
from app.utils.byte_sizes import GIB, KIB, MIB

NOTE_LIMIT_VARIABLE_NAME = "METALIST_NOTE_LIMIT"
FILE_BYTES_LIMIT_VARIABLE_NAME = "METALIST_FILE_BYTES_LIMIT"
_ONE = 1


@dataclass(frozen=True, slots=True)
class StorageLimits:
    note_limit: int
    file_bytes_limit: int


@dataclass(frozen=True, slots=True)
class StorageUse:
    note_count: int
    note_limit: int
    file_bytes: int
    file_bytes_limit: int


def _limit_written(environ: Mapping[str, str], name: str) -> int:
    if name not in environ:
        raise RuntimeError(f"{DEPLOYMENT_VARIABLE_NAME}=hosted needs {name}: a hosted vault never runs without its limits")
    written = environ[name]
    if not written.isascii() or not written.isdigit() or int(written) < _ONE:
        raise RuntimeError(f"{name} must be a whole number, 1 or more, got: {written!r}")
    return int(written)


def resolve_storage_limits(*, environ: Mapping[str, str]) -> StorageLimits | None:
    """The vault's limits, or None where it has none (anywhere but the hosted service)."""
    if resolve_deployment_profile(environ=environ) != HOSTED_DEPLOYMENT:
        return None
    return StorageLimits(
        note_limit=_limit_written(environ, NOTE_LIMIT_VARIABLE_NAME),
        file_bytes_limit=_limit_written(environ, FILE_BYTES_LIMIT_VARIABLE_NAME),
    )


def readable_size(byte_count: int) -> str:
    assert byte_count >= 0, byte_count
    if byte_count >= GIB:
        return f"{byte_count / GIB:.1f} GB"
    if byte_count >= MIB:
        return f"{byte_count / MIB:.1f} MB"
    return f"{byte_count / KIB:.0f} KB"


def _counted_notes(count: int) -> str:
    if count == _ONE:
        return "1 note"
    return f"{count:,} notes"


def notes_refusal(*, limits: StorageLimits, note_count: int, new_note_count: int) -> str | None:
    """Why `new_note_count` more notes cannot be added, or None when they fit."""
    assert note_count >= 0 and new_note_count >= 0, (note_count, new_note_count)
    left = max(limits.note_limit - note_count, 0)
    if new_note_count <= left:
        return None
    return (
        f"This would add {_counted_notes(new_note_count)}, and this vault has room for {left:,} more "
        f"(its limit is {limits.note_limit:,} notes). "
        "Delete notes you no longer need, or upgrade or add storage, to make room."
    )


def file_bytes_refusal(*, limits: StorageLimits, file_bytes: int, new_file_bytes: int) -> str | None:
    """Why `new_file_bytes` more bytes of files cannot be stored, or None when they fit."""
    assert file_bytes >= 0 and new_file_bytes >= 0, (file_bytes, new_file_bytes)
    left = max(limits.file_bytes_limit - file_bytes, 0)
    if new_file_bytes <= left:
        return None
    return (
        f"This would add {readable_size(new_file_bytes)} of files, and this vault has room for {readable_size(left)} more "
        f"(its limit is {readable_size(limits.file_bytes_limit)} of files). "
        "Trim unused files or delete some, or upgrade or add storage, to make room."
    )


def storage_use() -> StorageUse | None:
    """What the vault holds against its limits, or None where it has none."""
    limits = resolve_storage_limits(environ=os.environ)
    if limits is None:
        return None
    return StorageUse(
        note_count=store.note_count(), note_limit=limits.note_limit,
        file_bytes=file_registry.total_size_bytes(), file_bytes_limit=limits.file_bytes_limit,
    )


def require_room_for_notes(new_note_count: int) -> None:
    """Refuse, before anything changes, what would take the vault past its limit of notes."""
    limits = resolve_storage_limits(environ=os.environ)
    if limits is None:
        return
    refusal = notes_refusal(limits=limits, note_count=store.note_count(), new_note_count=new_note_count)
    if refusal is not None:
        raise InputRejected(refusal)


def require_room_for_file_bytes(new_file_bytes: int) -> None:
    """Refuse a new file whose size would take the vault past its limit of files. Files count at
    their own size, as they were before they were encrypted."""
    limits = resolve_storage_limits(environ=os.environ)
    if limits is None:
        return
    refusal = file_bytes_refusal(limits=limits, file_bytes=file_registry.total_size_bytes(), new_file_bytes=new_file_bytes)
    if refusal is not None:
        raise InputRejected(refusal)
