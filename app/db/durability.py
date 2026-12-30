"""How long a commit to the notes database waits for storage
(docs/ready-to-build/commit-and-shutdown-protocol.md §2.2).

On the person's own computer a commit is safe against the process stopping at any moment, and
after a power cut the database is intact but may lack the last moments' commits. On the hosted
service every commit waits until storage has it, so a change the server acknowledged survives
losing the whole host: a few milliseconds per commit, and a person typing saves every few
seconds at most.

The files catalog waits for storage everywhere (file_session.py): a deleted stored file must
never come back into it.
"""

from collections.abc import Mapping

from app.deployment_profile import HOSTED_DEPLOYMENT, resolve_deployment_profile


def commits_wait_for_storage(*, environ: Mapping[str, str]) -> bool:
    """Whether every commit to the vault's databases is in storage by the time it returns."""
    return resolve_deployment_profile(environ=environ) == HOSTED_DEPLOYMENT


def synchronous_pragma(*, environ: Mapping[str, str]) -> str:
    """The PRAGMA that says how long a notes-database connection's commits wait."""
    if commits_wait_for_storage(environ=environ):
        return "PRAGMA synchronous=FULL"
    return "PRAGMA synchronous=NORMAL"
