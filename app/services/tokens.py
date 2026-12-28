"""Token management service for multi-client authentication."""

import hashlib
import secrets
import string
from functools import wraps
from threading import RLock
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Mapping, Optional

from app.services.session_timeout_service import get_session_timeout_minutes
from app.utils.time_units import SECONDS_PER_MINUTE

# Random bytes in each authentication token (256 bits).
_TOKEN_RANDOM_BYTES = 32
# Random bytes naming this server process's run (128 bits).
_RUN_ID_RANDOM_BYTES = 16
# Set only for the process a restore re-executes: the run it continues (continue_run_after_restore).
RESTORED_RUN_VARIABLE = "METALIST_RUN_CONTINUED_AFTER_RESTORE"


def environ_for_restart(*, environ: Mapping[str, str], keeps_run: str | None) -> dict[str, str]:
    """The environment a re-executed server starts with: a restore's keeps the run it ends
    (keeps_run), so the views it signs out go to Session locked as after a Lock, rather than
    signing back in and sending text typed before the restore; any other restart starts a new run."""
    restarted = {name: value for name, value in environ.items() if name != RESTORED_RUN_VARIABLE}
    if keeps_run is not None:
        restarted[RESTORED_RUN_VARIABLE] = keeps_run
    return restarted


def _synchronized(method):
    @wraps(method)
    def locked(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)
    return locked


# The AI's working state is the vault's, shared by every sign-in (get_session_key).
VAULT_AI_SESSION_KEY = "vault"

class TokenService:
    """Service for managing authentication tokens in memory."""

    def __init__(self):
        # In-memory storage: {token_hash: {client_info, expires_at, created_at}}
        self._lock = RLock()
        self.tokens: Dict[str, Dict[str, Any]] = {}
        # This server process's run: its sign-ins end with it. A view whose sign-in the server no
        # longer knows tells by it whether the server restarted (the view signs back in and keeps
        # its unsent text) or the sign-in was ended, by a Lock or a timeout (_timed_out below).
        # Unchanged by reset(), which ends sign-ins without a restart.
        self.run_id = secrets.token_hex(_RUN_ID_RANDOM_BYTES)
        # The sign-ins the idle timeout ended, by token hash: a page that comes back signed out
        # hears that nobody ended its sign-in, and keeps the text it could not save for the login
        # (auth.js). Forgotten by a restore, over whose notes no earlier text may be sent.
        self._timed_out: set[str] = set()

    def _hash_token(self, token: str) -> str:
        """Hash a token for storage.

        Args:
            token: Plain text token

        Returns:
            SHA-256 hash of the token
        """
        return hashlib.sha256(token.encode()).hexdigest()

    @_synchronized
    def reset(self) -> None:
        self.tokens.clear()
        self._timed_out.clear()

    def _end_timed_out(self, token_hash: str) -> None:
        del self.tokens[token_hash]
        self._timed_out.add(token_hash)

    @_synchronized
    def has_timed_out(self, token: str) -> bool:
        """Whether the idle timeout ended this sign-in (not a Lock, a restore or a restart)."""
        return not self.verify_token(token) and self._hash_token(token) in self._timed_out

    @_synchronized
    def forget_timed_out(self) -> None:
        """A restore replaced the notes: text typed before it is not kept for a later login."""
        self._timed_out.clear()

    @_synchronized
    def continue_run_after_restore(self, *, environ: Mapping[str, str]) -> None:
        """At start: a process a restore re-executed keeps the run the restore ended."""
        if RESTORED_RUN_VARIABLE not in environ:
            return
        continued = environ[RESTORED_RUN_VARIABLE]
        if len(continued) != len(self.run_id) or any(character not in string.hexdigits for character in continued):
            raise ValueError(f"{RESTORED_RUN_VARIABLE} must name a server run")
        self.run_id = continued

    def _build_expiry_datetime(self, *, now: datetime) -> datetime | None:
        timeout_minutes = get_session_timeout_minutes()
        if timeout_minutes == 0:
            return None
        return now + timedelta(minutes=timeout_minutes)

    @_synchronized
    def create_token(
        self,
        client_info: str,
        dek: Optional[bytes],
    ) -> str:
        """A new sign-in for one browser or device; every other stays signed in (multi-view
        editing, 2026-11-14: before, signing in ended every other sign-in). Every tab of the
        browser shares it through the vault's cookie.

        Args:
            client_info: Information about the client (user agent, IP, etc.)
            dek: Data Encryption Key (stored in memory for note encryption)

        Returns:
            New authentication token
        """
        # Generate cryptographically secure token
        token = secrets.token_urlsafe(_TOKEN_RANDOM_BYTES)
        token_hash = self._hash_token(token)
        now = datetime.now(timezone.utc)

        # Store token info including keys for encryption
        self.tokens[token_hash] = {
            "client_info": client_info,
            "created_at": now,
            "expires_at": self._build_expiry_datetime(now=now),
            "last_activity": now,
            "dek": dek,  # Store DEK for note encryption
        }

        # Clean up expired tokens periodically
        self.cleanup_expired_tokens()

        return token

    @_synchronized
    def verify_token(self, token: str) -> bool:
        """Check if token is valid and not expired.

        Args:
            token: Token to verify

        Returns:
            True if token is valid, False otherwise
        """
        if not token:
            return False

        token_hash = self._hash_token(token)

        if token_hash not in self.tokens:
            return False

        token_info = self.tokens[token_hash]

        # Check if expired
        expires_at = token_info["expires_at"]
        if expires_at is not None and datetime.now(timezone.utc) > expires_at:
            self._end_timed_out(token_hash)
            return False

        return True

    @_synchronized
    def refresh_token(self, token: str) -> Optional[str]:
        """Extend token expiry on activity (sliding window).

        Args:
            token: Token to refresh

        Returns:
            Same token if refreshed, None if invalid
        """
        if not self.verify_token(token):
            return None

        token_hash = self._hash_token(token)
        now = datetime.now(timezone.utc)

        # Update expiry time (sliding window)
        self.tokens[token_hash]["expires_at"] = self._build_expiry_datetime(now=now)
        self.tokens[token_hash]["last_activity"] = now

        return token

    @_synchronized
    def refresh_active_tokens_for_current_timeout(self) -> None:
        if not self.tokens:
            return

        now = datetime.now(timezone.utc)
        expires_at = self._build_expiry_datetime(now=now)
        for token_info in self.tokens.values():
            token_info["expires_at"] = expires_at
            token_info["last_activity"] = now

    @_synchronized
    def revoke_token(self, token: str) -> bool:
        """Invalidate specific token.

        Args:
            token: Token to revoke

        Returns:
            True if token was revoked, False if not found
        """
        if not token:
            return False

        token_hash = self._hash_token(token)

        if token_hash in self.tokens:
            del self.tokens[token_hash]
            return True

        return False

    @_synchronized
    def revoke_all_tokens(self) -> int:
        """Clear all tokens (used on password change).

        Returns:
            Number of tokens revoked
        """
        count = len(self.tokens)
        self.tokens.clear()
        return count

    @_synchronized
    def revoke_all_tokens_except(self, token: str) -> int:
        """End every other sign-in, keeping this one (a password change keeps the device it was
        changed on, multi-view editing §9). Returns how many ended."""
        keep = self._hash_token(token)
        if keep not in self.tokens:
            raise RuntimeError("the sign-in to keep is not signed in")
        ended = [token_hash for token_hash in self.tokens if token_hash != keep]
        for token_hash in ended:
            del self.tokens[token_hash]
        return len(ended)

    @_synchronized
    def cleanup_expired_tokens(self) -> int:
        """Remove expired tokens from memory.

        Returns:
            Number of tokens removed
        """
        now = datetime.now(timezone.utc)
        expired = []

        for token_hash, info in self.tokens.items():
            expires_at = info["expires_at"]
            if expires_at is not None and now > expires_at:
                expired.append(token_hash)

        for token_hash in expired:
            self._end_timed_out(token_hash)

        return len(expired)

    @_synchronized
    def has_active_tokens(self) -> bool:
        self.cleanup_expired_tokens()
        return bool(self.tokens)

    @_synchronized
    def get_token_info(self, token: str) -> Optional[Dict[str, Any]]:
        """Get information about a token.

        Args:
            token: Token to get info for

        Returns:
            Token information dictionary or None if not found
        """
        if not token:
            return None

        token_hash = self._hash_token(token)

        if token_hash in self.tokens:
            info = self.tokens[token_hash].copy()
            if "dek" in info:
                del info["dek"]
            return info

        return None

    @_synchronized
    def get_session_key(self, token: str) -> str:
        """The key of the AI's working state (a key entered for the session, web pages opened,
        summaries, debug traces), for a currently valid sign-in. The vault's, one for every sign-in
        (multi-view editing step 5, case 10): every device shows one conversation, so it works
        from one state; the last sign-in's end clears it."""
        if not self.verify_token(token):
            raise RuntimeError("AI session key requires a valid authentication token")
        return VAULT_AI_SESSION_KEY

    @_synchronized
    def get_dek(self, token: str) -> Optional[bytes]:
        """Get the DEK for a valid token.

        Args:
            token: Token to get encryption keys for

        Returns:
            DEK bytes or None if not found/invalid
        """
        if not self.verify_token(token):
            return None

        token_hash = self._hash_token(token)
        if token_hash not in self.tokens:
            return None
        return self.tokens[token_hash]["dek"]

    @_synchronized
    def list_active_sessions(self) -> list:
        """List all active sessions.

        Returns:
            List of active session information
        """
        sessions = []
        now = datetime.now(timezone.utc)

        for token_hash, info in self.tokens.items():
            expires_at = info["expires_at"]
            if expires_at is not None and now > expires_at:
                continue
            expires_in_minutes = None
            if expires_at is not None:
                expires_in_minutes = int(
                    (expires_at - now).total_seconds() / SECONDS_PER_MINUTE
                )
            sessions.append({
                "client_info": info["client_info"],
                "created_at": info["created_at"].isoformat(),
                "last_activity": info["last_activity"].isoformat(),
                "expires_in_minutes": expires_in_minutes,
                "timeout_disabled": expires_at is None,
            })

        return sessions


# Global token service instance (singleton)
token_service = TokenService()
