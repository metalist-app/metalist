from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar
import os
from pathlib import Path
import sys
from threading import RLock
from time import perf_counter
from typing import Iterator, Optional

from app.db.vault_claim import require_claim_held_to_commit
from app.config import DATABASE_URL, SQL_TRACE_ENABLED
from app.db.cache_size import cache_size_pragma
from app.db.durability import synchronous_pragma
from app.db.live_recovery import recover_pending_change
from app.db.schema import initialize_schema
from app.services import safe_log
from app.services.request_history import RequestStep, measuring, record_step

_MEMORY_URI = "file:metalist_memory?mode=memory&cache=shared"
_MODE_BANNER_RULE_WIDTH = 50
_ROLLBACK_STACK_FRAME_LIMIT = 50


def _resolve_db_path(url: str) -> Path:
    if not url.startswith("sqlite:///"):
        raise ValueError(f"Unsupported DATABASE_URL: {url}")
    raw_path = url.replace("sqlite:///", "", 1)
    path = Path(raw_path)
    if not path.is_absolute():
        path = Path.cwd() / path
    return path


def _is_select(statement: str) -> bool:
    snippet = statement.lstrip().lower()
    return snippet.startswith("select")


def _configure_sql_logging(conn: sqlite3.Connection) -> None:
    if not SQL_TRACE_ENABLED:
        return
    # Every statement, by its first keyword only (its text holds note data); DEBUG, below the
    # log's level, so polling traffic does not drown the log.
    conn.set_trace_callback(
        lambda statement: safe_log.log_event("DEBUG", "sqlite.statement", statement=safe_log.sql_verb(statement)),
    )

class SafeSession:
    _db_path = _resolve_db_path(DATABASE_URL)
    _read_guard_lock = RLock()
    _reads_enabled = True
    _context_reads_allowed: ContextVar[bool] = ContextVar("database_reads_allowed", default=False)
    _schema_lock = RLock()
    _bootstrapped_databases = set()
    _use_memory = False
    _memory_anchor: Optional[sqlite3.Connection] = None

    def __init__(self) -> None:
        with measuring(RequestStep.DATABASE_OPEN):
            self._connection = self._create_connection()
        self._closed = False

    @classmethod
    def _create_connection(cls) -> sqlite3.Connection:
        if not cls._use_memory:
            with measuring(RequestStep.RECOVERY_CHECK):
                recover_pending_change(cls._db_path)
            cls._db_path.parent.mkdir(parents=True, exist_ok=True)
        # Two simultaneous journal_mode calls on EFS blocked for up to 30 s.
        # Serialize setup through the schema check, never the session's lifetime.
        # Recovery stays outside this lock (it can invalidate schema bootstrap).
        started = perf_counter()
        with cls._schema_lock:
            record_step(RequestStep.SETUP_WAIT, perf_counter() - started)
            return cls._open_database()

    @classmethod
    def _open_database(cls) -> sqlite3.Connection:
        with measuring(RequestStep.SQLITE_CONNECT):
            if cls._use_memory:
                target = _MEMORY_URI
            else:
                target = str(cls._db_path)
            conn = sqlite3.connect(
                target,
                uri=cls._use_memory,
                check_same_thread=False,
                isolation_level="DEFERRED",
            )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        with measuring(RequestStep.JOURNAL_MODE):
            conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA secure_delete=ON")
        conn.execute(synchronous_pragma(environ=os.environ))
        conn.execute("PRAGMA temp_store=MEMORY")
        conn.execute(cache_size_pragma(environ=os.environ))
        with measuring(RequestStep.SCHEMA_CHECK):
            if cls._use_memory:
                key = ('memory', id(cls._memory_anchor))
            else:
                stat = cls._db_path.stat()
                key = (str(cls._db_path), stat.st_dev, stat.st_ino)
            if key not in cls._bootstrapped_databases:
                initialize_schema(conn)
                conn.commit()
                cls._bootstrapped_databases.add(key)
        _configure_sql_logging(conn)
        return conn

    @classmethod
    def use_memory_db(cls):
        cls._bootstrapped_databases.clear()
        if cls._memory_anchor:
            cls._memory_anchor.close()
            cls._memory_anchor = None
        cls._use_memory = True
        anchor = sqlite3.connect(
            _MEMORY_URI,
            uri=True,
            check_same_thread=False,
            isolation_level="DEFERRED",
        )
        anchor.row_factory = sqlite3.Row
        anchor.execute("PRAGMA foreign_keys = ON")
        anchor.execute("PRAGMA secure_delete=ON")
        initialize_schema(anchor)
        anchor.commit()
        cls._bootstrapped_databases.add(('memory', id(anchor)))
        _configure_sql_logging(anchor)
        cls._memory_anchor = anchor
        print("\n" + "=" * _MODE_BANNER_RULE_WIDTH)
        print("TEST MODE: IN-MEMORY DATABASE")
        print("All data is temporary")
        print("=" * _MODE_BANNER_RULE_WIDTH + "\n")
        return {"status": "ok", "message": "Using in-memory database"}

    @classmethod
    def use_file_db(cls):
        cls._bootstrapped_databases.clear()
        cls._use_memory = False
        if cls._memory_anchor:
            cls._memory_anchor.close()
            cls._memory_anchor = None
        cls._db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(
            str(cls._db_path),
            check_same_thread=False,
            isolation_level="DEFERRED",
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA secure_delete=ON")
        initialize_schema(conn)
        conn.commit()
        stat = cls._db_path.stat()
        cls._bootstrapped_databases.add((str(cls._db_path), stat.st_dev, stat.st_ino))
        _configure_sql_logging(conn)
        conn.close()
        print("\n" + "=" * _MODE_BANNER_RULE_WIDTH)
        print("PRODUCTION MODE: FILE DATABASE")
        print("=" * _MODE_BANNER_RULE_WIDTH + "\n")
        return {"status": "ok", "message": "Using file database"}

    @classmethod
    @contextmanager
    def turn_to_open(cls) -> Iterator[None]:
        """Held by code that opens the notes database itself, beside the sessions, while the
        server runs: no session's connection is being set up meanwhile. On network storage an
        open that met one made both wait for seconds (docs/design/hosted-search-stall.md)."""
        with cls._schema_lock:
            yield

    @classmethod
    def invalidate_schema_bootstrap(cls) -> None:
        with cls._schema_lock:
            cls._bootstrapped_databases.clear()

    @classmethod
    def enable_read_guard(cls) -> None:
        with cls._read_guard_lock:
            cls._reads_enabled = False

    @classmethod
    def disable_read_guard(cls) -> None:
        with cls._read_guard_lock:
            cls._reads_enabled = True

    @classmethod
    def reads_allowed(cls) -> bool:
        if cls._context_reads_allowed.get():
            return True
        return cls._reads_enabled

    @classmethod
    @contextmanager
    def allow_reads(cls, reason: str) -> Iterator[None]:
        token = cls._context_reads_allowed.set(True)
        try:
            yield
        finally:
            cls._context_reads_allowed.reset(token)

    def commit(self) -> None:
        # A write is committed only while this process holds the vault's claim (vault_claim.py).
        is_write = self._connection.in_transaction and not type(self)._use_memory
        if is_write:
            with measuring(RequestStep.CLAIM_CHECK):
                require_claim_held_to_commit(type(self)._db_path.parent)
        with measuring(RequestStep.DATABASE_COMMIT):
            self._connection.commit()
        if is_write:
            # And said to be saved only if it held it all along.
            with measuring(RequestStep.CLAIM_CHECK):
                require_claim_held_to_commit(type(self)._db_path.parent)

    def rollback(self) -> None:
        self._connection.rollback()
        exc_type, _, _ = sys.exc_info()
        error_type = safe_log.NONE_VALUE
        if exc_type is not None:
            error_type = exc_type.__name__
        safe_log.log_event(
            "ERROR", "database.rollback_fatal", database="notes", error_type=error_type,
            frames=safe_log.safe_stack_frames(sys._getframe())[-_ROLLBACK_STACK_FRAME_LIMIT:],
        )
        sys.stderr.write("FATAL: DB rollback executed; crashing process\n")
        sys.stderr.flush()
        os._exit(1)

    def execute(self, statement: str, parameters: tuple):
        if not type(self).reads_allowed() and _is_select(statement):
            raise RuntimeError("Post-startup DB read forbidden")
        if len(parameters) == 0:
            return self._connection.execute(statement)
        return self._connection.execute(statement, parameters)

    def connection(self) -> sqlite3.Connection:
        return self._connection

    def close(self) -> None:
        if self._closed:
            return
        with measuring(RequestStep.DATABASE_CLOSE):
            self._connection.close()
        self._closed = True


def SessionLocal(*_args, **_kwargs) -> SafeSession:
    """Backwards compatible factory returning a new SafeSession."""

    return SafeSession()


__all__ = ["SafeSession", "SessionLocal"]
