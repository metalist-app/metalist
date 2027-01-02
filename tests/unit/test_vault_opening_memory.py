"""Opening a vault holds each note's text twice and no more, even for a moment: as it is shown,
and in lower case for search (docs/design/in_memory_store.md). A hosted vault of 50,000 notes
took 1,076 MiB while it opened, more than the 1 GiB it has (2026-12-31)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys

_REPOSITORY = Path(__file__).resolve().parents[2]
_TIMEOUT_SECONDS = 120
_NOTES = 12000
# A page of text, as a long note holds.
_WORDS_IN_A_NOTE = 380
# The text twice, and what each note takes beside it (its tree, its identifiers, the system's own
# bookkeeping): three times in all when this was written. With more copies meanwhile, and the
# database kept in SQLite's cache, it was six.
_MOST_TIMES_THE_TEXT = 4.0

# Each script runs in a process of its own: memory another test freed would hide what this takes.
_FILL_SCRIPT = """
import random, sys, uuid
from datetime import datetime, timezone
from app.db.notes_sql import insert_note
from app.db.session import begin_writer
from app.models.database import SafeSession
from app.services.content_cache import populate_cache_from_db
from app.services.tab_state import tab_state_store
note_count, word_count = int(sys.argv[1]), int(sys.argv[2])
chosen = random.Random(4)
vocabulary = ["".join(chosen.choices("abcdefghijklmnopqrstuvwxyz", k=chosen.randint(3, 10))) for _ in range(20000)]
moment = datetime(2026, 1, 1, tzinfo=timezone.utc)
ids = [str(uuid.UUID(int=chosen.getrandbits(128), version=4)) for _ in range(note_count)]
neighbours = [None, *ids, None]
text_bytes = 0
with begin_writer() as connection:
    for index, note_id in enumerate(ids):
        content = f"<div>{' '.join(chosen.choices(vocabulary, k=word_count))}</div>"
        text_bytes += len(content)
        insert_note(
            connection, note_id=note_id, content=content, encryption_nonce=None, encryption_tag=None,
            tags="", tags_encryption_nonce=None, tags_encryption_tag=None,
            proposed_tags="", proposed_tags_encryption_nonce=None, proposed_tags_encryption_tag=None,
            parent_id=None, prev_id=neighbours[index], next_id=neighbours[index + 2], is_collapsed=False,
            created_at=moment, updated_at=moment,
        )
# The first opening cleans every note, once; the one measured is any later one.
session = SafeSession()
populate_cache_from_db(session, saved_searches=tab_state_store)
session.commit()
session.close()
print(text_bytes)
"""
_OPEN_SCRIPT = """
import json
from app.db.session import begin_writer
from app.models.database import SafeSession
from app.process_memory import peak_process_memory_bytes, process_memory_bytes
from app.services.content_cache import populate_cache_from_db
from app.services.integrity import assert_linked_list_integrity
from app.services.note_store import store as note_store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store
from app.services.tab_state import tab_state_store
with begin_writer() as connection:
    bootstrap_ontology_rules_store(connection=connection)
before = process_memory_bytes()
session = SafeSession()
assert_linked_list_integrity(session, "startup")
session.commit()
session.close()
session = SafeSession()
rows = populate_cache_from_db(session, saved_searches=tab_state_store)
session.commit()
session.close()
note_store.load_from_db(None, prefetched_rows=rows)
print(json.dumps({"grew": peak_process_memory_bytes() - before, "notes": note_store.note_count()}))
"""


def _run(script: str, *arguments: str, data_directory: Path) -> str:
    result = subprocess.run(
        [sys.executable, "-c", script, *arguments], cwd=_REPOSITORY,
        env={**os.environ, "METALIST_DATA_DIRECTORY": str(data_directory)},
        capture_output=True, encoding="utf-8", timeout=_TIMEOUT_SECONDS,
    )
    assert result.returncode == 0, result.stderr[-3000:]
    return result.stdout.strip().splitlines()[-1]


def test_opening_a_vault_never_holds_its_text_more_than_twice(tmp_path: Path) -> None:
    text_bytes = int(_run(_FILL_SCRIPT, str(_NOTES), str(_WORDS_IN_A_NOTE), data_directory=tmp_path))

    opened = json.loads(_run(_OPEN_SCRIPT, data_directory=tmp_path))

    assert opened["notes"] == _NOTES
    times_the_text = opened["grew"] / text_bytes
    assert times_the_text <= _MOST_TIMES_THE_TEXT, (opened["grew"], text_bytes, times_the_text)
