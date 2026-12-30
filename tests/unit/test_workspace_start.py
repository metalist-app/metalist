"""What the page reads as it starts, in two requests (app/api/routes/workspace_start.py): each part
is what its own address answers, in the real application."""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys

import pytest

from app.db.snapshot_area import SNAPSHOT_DIRECTORY_VARIABLE_NAME
from app.db.vault_claim import CLAIM_FILE_NAME, CLAIM_GENERATION_VARIABLE_NAME

APP_STARTS_WITHIN_SECONDS = 60
# The claim the vault's folder names, held by the process under test (app/db/vault_claim.py).
CLAIM_HELD = "1"
VAULT_NAME = "default"
# A hosted vault never starts without them; elsewhere they are left out.
HOSTED_VAULT_SETTINGS = {
    "METALIST_NOTE_LIMIT": "1000",
    "METALIST_FILE_BYTES_LIMIT": "1000000",
    "METALIST_VAULT_ACCESS": "full",
    "METALIST_ACCOUNT_URL": "https://account.example",
    CLAIM_GENERATION_VARIABLE_NAME: CLAIM_HELD,
}
SETTINGS_BY_DEPLOYMENT = {"personal": {}, "hosted": HOSTED_VAULT_SETTINGS}

# Runs in its own process: the application takes its vault and deployment as it is imported.
SCRIPT = '''
import os
from fastapi.testclient import TestClient
from app.main import app
from app.config import API_PREFIX
from app.services.tokens import token_service

client = TestClient(app, base_url="http://localhost")
token = token_service.create_token(client_info="fixture", dek=None)
headers = {"Authorization": "Bearer " + token, "X-Metalist-Tab-Id": "tab", "Origin": "http://localhost"}

def answer(path):
    response = client.get(API_PREFIX + path, headers=headers)
    assert response.status_code == 200, (path, response.status_code, response.text)
    return response.json()

saved = client.put(API_PREFIX + "/auth/client-state/preferences", headers=headers,
                   json={"preferences": {"pref.theme": "dark"}})
assert saved.status_code == 200, saved.text

started = answer("/workspace-start")
assert started["clientState"]["preferences"] == {"pref.theme": "dark"}, started
assert started == {
    "clientState": answer("/auth/client-state"),
    "problemReports": answer("/problem-reports"),
    "aiDebug": answer("/ai/debug"),
    "aiSession": answer("/ai/session"),
}

session = started["aiSession"]
assert session["mark"] == answer("/ai/chat/live")["mark"], "the page finds the chat it loaded unchanged"
assert session["text_counts"] == answer("/ai/chat/text-counts")

# A view's status check brings, in its one answer, what these two addresses answer.
headers["X-Metalist-Editing"] = ""
checked = answer("/auth/status")
assert checked["ai_chat"] == answer("/ai/chat/live"), checked
assert checked["background_work"] == answer("/background-work")["work"], checked
del headers["X-Metalist-Editing"]

own = {
    "reminders": answer("/reminders"),
    "unusedFiles": answer("/files/unused"),
    "passwordCount": answer("/notes/password-count"),
    "vaultTimeZone": answer("/vault-time-zone"),
}
if os.environ["METALIST_DEPLOYMENT"] == "hosted":
    own.update(ownCopyTimes=answer("/own-copy/times"), storage=answer("/storage"))
else:
    own.update(backupTimes=answer("/backup/times"))
assert answer("/workspace-start/reminders") == own

for path in ("/workspace-start", "/workspace-start/reminders"):
    assert client.get(API_PREFIX + path, headers=headers).headers["Cache-Control"].startswith("no-store")
    unsigned = client.get(API_PREFIX + path, headers={"X-Metalist-Tab-Id": "tab"})
    assert unsigned.status_code == 401, (path, unsigned.status_code)
'''


@pytest.mark.parametrize("deployment", ["personal", "hosted"])
def test_each_part_is_what_its_own_address_answers(tmp_path: Path, deployment: str) -> None:
    vault_folder = tmp_path / "namespaces" / VAULT_NAME
    vault_folder.mkdir(parents=True)
    (vault_folder / CLAIM_FILE_NAME).write_text(CLAIM_HELD, encoding="ascii")
    snapshots = tmp_path / "snapshots"
    snapshots.mkdir()
    environment = dict(os.environ, METALIST_DATA_DIRECTORY=str(tmp_path), METALIST_ENVIRONMENT="production",
                       METALIST_DEPLOYMENT=deployment, **SETTINGS_BY_DEPLOYMENT[deployment],
                       **{SNAPSHOT_DIRECTORY_VARIABLE_NAME: str(snapshots)})
    result = subprocess.run([sys.executable, "-c", SCRIPT], env=environment, capture_output=True,
                            encoding="utf-8", timeout=APP_STARTS_WITHIN_SECONDS)
    assert result.returncode == 0, result.stdout + result.stderr
