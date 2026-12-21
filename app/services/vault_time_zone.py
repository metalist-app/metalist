"""A vault's own time zone (the maintainer, 2026-12-19): the zone its tag rules and its searches
count days in.

A rule such as `@created<2026-12-13 => old` gives a note a tag, and a note's tags must not
depend on who is looking or on where the server runs. So a rule's day is the vault's: it starts
at midnight in the zone kept here, on a personal MetaList and on the hosted service alike (whose
servers run in UTC). A search's `@created` and `@updated` count the same days (2026-12-20), so a
search and a rule always agree about a note. What a person sees (Today, the Date range, the day
groups, the dates on notes) still follows their own browser (viewer_time.py).

- The first browser to open the vault sets it (`set_if_unset`), and a setting changes it
  (`set_zone`). Nothing else does: someone travelling keeps their tags until they say otherwise.
- A named IANA zone is kept, never an offset, so daylight saving is right for old notes too.
- Until a browser has opened the vault it has none, and rules and searches count on the
  server's own clock, as rules did before version 24.

Kept in app_settings.vault_time_zone (database version 24), encrypted like the other settings
while the vault has a password: it says where its owner lives. Read once into memory (at
startup, on unlock, after a restore); SQLite is written, never read, after that.
"""

from __future__ import annotations

from datetime import datetime, tzinfo
from threading import RLock

from app.db.session import begin_writer
from app.db.settings_sql import fetch_settings, insert_default_settings, update_vault_time_zone
from app.security.encryption import get_encryption_service, is_encryption_required
from app.services.viewer_time import in_server_zone, is_zone_name, zone_named

# A vault no browser has opened yet.
NO_VAULT_ZONE = None


class VaultTimeZoneStore:
    """The vault's zone in memory, between its reads from app_settings."""

    def __init__(self) -> None:
        self._lock = RLock()
        self._zone_name: str | None = NO_VAULT_ZONE
        # (stored text, nonce, tag) read while the vault was locked; None once decrypted.
        self._encrypted: tuple[str, bytes, bytes] | None = None
        self._is_loaded = False

    def bootstrap(self, *, connection) -> None:
        """Read the saved zone (at startup, after locking, after a restore)."""
        settings = fetch_settings(connection)
        with self._lock:
            self._zone_name = NO_VAULT_ZONE
            self._encrypted = None
            self._is_loaded = True
            # A vault no setting has been saved in yet has no settings row.
            if settings is None:
                return
            stored = settings["vault_time_zone"]
            nonce = settings["vault_time_zone_encryption_nonce"]
            tag = settings["vault_time_zone_encryption_tag"]
            if (nonce is None) != (tag is None):
                raise RuntimeError("vault_time_zone has incomplete encryption metadata")
            if stored is None:
                if nonce is not None:
                    raise RuntimeError("vault_time_zone has encryption metadata without a payload")
                return
            if not isinstance(stored, str):
                raise TypeError("vault_time_zone must be stored as a string")
            if nonce is None:
                self._zone_name = _checked_zone_name(stored)
                return
            if not isinstance(nonce, bytes) or not isinstance(tag, bytes):
                raise TypeError("vault_time_zone encryption nonce and tag must be bytes")
            self._encrypted = (stored, nonce, tag)
            self._try_decrypt_locked(require_success=False)

    def ensure_decrypted(self, *, token: str) -> None:
        """On unlock: the zone read while locked becomes readable."""
        if not isinstance(token, str):
            raise TypeError("token must be a string")
        with self._lock:
            self._try_decrypt_locked(require_success=True)

    def reset(self) -> None:
        """Forget the zone in memory (locking, a restore), never on disk: bootstrap() reads it again."""
        with self._lock:
            self._zone_name = NO_VAULT_ZONE
            self._encrypted = None
            self._is_loaded = False

    def zone_name(self) -> str | None:
        """The vault's zone by its IANA name; NO_VAULT_ZONE for a vault no browser has opened,
        and while it cannot be read (not loaded yet, or locked)."""
        with self._lock:
            return self._zone_name

    def set_zone(self, *, name: str) -> bool:
        """The zone chosen in the setting. Whether it changed: the caller then decides the
        tags of the rules that read a date again."""
        zone_named(name)
        with self._lock:
            self._require_readable_locked()
            if self._zone_name == name:
                return False
            self._save_locked(name)
            return True

    def set_if_unset(self, *, name: str) -> bool:
        """The first browser to open the vault gives it its zone; a later one changes nothing.
        Whether this one set it."""
        zone_named(name)
        with self._lock:
            self._require_readable_locked()
            if self._zone_name is not NO_VAULT_ZONE:
                return False
            self._save_locked(name)
            return True

    def _require_readable_locked(self) -> None:
        if not self._is_loaded:
            raise RuntimeError("The vault's time zone has not been read yet")
        if self._encrypted is not None:
            raise RuntimeError("The vault's time zone is encrypted and the vault is locked")

    def _save_locked(self, name: str) -> None:
        stored, nonce, tag = _sealed(name)
        with begin_writer() as connection:
            insert_default_settings(connection)
            update_vault_time_zone(
                connection, vault_time_zone=stored, vault_time_zone_encryption_nonce=nonce,
                vault_time_zone_encryption_tag=tag,
            )
        self._zone_name = name

    def _try_decrypt_locked(self, *, require_success: bool) -> None:
        if not self._is_loaded:
            raise RuntimeError("The vault's time zone has not been read yet")
        if self._encrypted is None:
            return
        service = get_encryption_service()
        if service is None:
            if require_success:
                raise RuntimeError("The vault's time zone is encrypted and the vault is locked")
            return
        stored, nonce, tag = self._encrypted
        plaintext = service.decrypt_from_storage(stored, nonce, tag)
        if not isinstance(plaintext, str):
            raise TypeError("the decrypted vault time zone must be a string")
        self._zone_name = _checked_zone_name(plaintext)
        self._encrypted = None


def _checked_zone_name(name: str) -> str:
    """A saved zone is one MetaList wrote: anything else is damage, not input."""
    if not is_zone_name(name):
        raise RuntimeError("The vault's saved time zone is not a time zone")
    return name


def _sealed(name: str) -> tuple[str, bytes | None, bytes | None]:
    """A zone's name as stored: encrypted while the vault has a password."""
    service = get_encryption_service()
    if service is not None:
        return service.encrypt_for_storage(name)
    if is_encryption_required():
        raise RuntimeError("Saving the vault's time zone requires an active DEK")
    return name, None, None


vault_time_zone_store = VaultTimeZoneStore()


def vault_zone() -> tzinfo | None:
    """The vault's zone; NO_VAULT_ZONE until a browser has opened the vault."""
    name = vault_time_zone_store.zone_name()
    if name is NO_VAULT_ZONE:
        return NO_VAULT_ZONE
    return zone_named(name)


def in_vault_zone(moment: datetime) -> datetime:
    """A stored time on the vault's own clock, whoever is looking and wherever the server runs:
    what @created and @updated read, in a rule and in a search (note_date_terms.py).
    On the server's clock for a vault no browser has opened yet."""
    if moment.tzinfo is None:
        raise ValueError("A stored time carries its zone")
    zone = vault_zone()
    if zone is NO_VAULT_ZONE:
        return in_server_zone(moment)
    return moment.astimezone(zone)
