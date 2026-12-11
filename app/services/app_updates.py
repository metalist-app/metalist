"""Application-owned update jobs; only the existing installed updater installs code."""
from __future__ import annotations

from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import sysconfig
import threading
from uuid import UUID, uuid4

import psutil

from app.data_directory import resolve_data_directory
from app.deployment_profile import is_hosted
from app.server_runtime import CHOSEN_BIND_HOST_ENV_NAME
from app.services.exception_capture import CapturedExceptionContext
from app.services.namespace_switcher import _is_process_running
from app.services.self_update import _fetch_latest_pypi_version, _release_version_key
from app.version import __version__


if os.name == 'nt':
    import msvcrt
else:
    import fcntl


class AppUpdateRejected(ValueError):
    """An update cannot be started in this installation or job state."""


_JOB_THREAD_LOCK = threading.Lock()
# Update jobs kept on disk (record and log); older ones go when a new job starts.
_KEPT_UPDATE_JOB_COUNT = 10
# A job's record is named after str(uuid4()); active.json and temporary files are not.
_JOB_RECORD_NAME_PATTERN = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def update_executable() -> Path:
    receipt = Path(sys.prefix) / 'uv-receipt.toml'
    if not receipt.is_file():
        raise AppUpdateRejected('In-app updates require a uv-installed copy of MetaList. This running copy is not a managed installation.')
    executable = Path(sysconfig.get_path('scripts')) / ('metalist.exe' if os.name == 'nt' else 'metalist')
    if not executable.is_file():
        raise AppUpdateRejected('The installed MetaList command is missing.')
    if shutil.which('uv') is None:
        raise AppUpdateRejected('The uv updater is not available on this server. Install uv before updating MetaList.')
    return executable


def check_for_update() -> dict[str, object]:
    # The hosted service ships its own images (deployment-profiles.md §4): nothing to offer, and
    # PyPI is never asked, on page load or from Version Info.
    if is_hosted():
        return {'supported': False, 'update_available': False, 'current_version': __version__,
                'target_version': __version__, 'message': 'The hosted service keeps MetaList up to date.'}
    # Always contact PyPI, including in source checkouts; eligibility only controls installation.
    target = _fetch_latest_pypi_version()
    available = _release_version_key(target) > _release_version_key(__version__)
    eligibility = CapturedExceptionContext(AppUpdateRejected,
        boundary='app/services/app_updates.py:check_for_update:eligibility')
    with eligibility:
        update_executable()
    supported = eligibility.captured_exception is None
    if available:
        message = f'Version {target} is available.'
    else:
        message = 'MetaList is up to date.'
    if not supported:
        message += f' {eligibility.captured_exception}'
    return {'supported': supported, 'update_available': available, 'current_version': __version__,
            'target_version': target, 'message': message}


def jobs_directory() -> Path:
    return resolve_data_directory(environ=os.environ) / 'update-jobs'


def job_path(job_id: str) -> Path:
    validation = CapturedExceptionContext(ValueError,
        boundary='app/services/app_updates.py:job_path:validation')
    parsed_job_id: UUID | None = None
    with validation:
        parsed_job_id = UUID(job_id)
    if validation.captured_exception is not None:
        raise AppUpdateRejected('Invalid update job ID') from validation.captured_exception
    assert parsed_job_id is not None
    if str(parsed_job_id) != job_id:
        raise AppUpdateRejected('Invalid update job ID')
    return jobs_directory() / f'{job_id}.json'


def write_job(record: dict[str, object]) -> None:
    path = job_path(str(record['job_id']))
    temporary = path.with_suffix(f'.{uuid4().hex}.tmp')
    try:
        with temporary.open('x', encoding='utf-8') as stream:
            json.dump(record, stream)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _this_process_started_at() -> float:
    """When this MetaList started, on the clock a file's modification time is on."""
    return psutil.Process(os.getpid()).create_time()


def read_job(job_id: str) -> dict[str, object]:
    record_path = job_path(job_id)
    record = json.loads(record_path.read_text(encoding='utf-8'))
    if not (isinstance(record, dict) and record['job_id'] == job_id):
        raise RuntimeError(f'Update job record {job_id} is not a job record for this id')
    if record['status'] not in {'queued', 'preparing', 'installing', 'complete', 'failed'}:
        raise RuntimeError(f'Update job record {job_id} has an unknown status: {record["status"]!r}')
    if not (isinstance(record['pid'], int) and record['pid'] > 0):
        raise RuntimeError(f'Update job record {job_id} has an invalid process id: {record["pid"]!r}')
    _release_version_key(record['target_version'])
    if record['status'] == 'installing' and _release_version_key(__version__) >= _release_version_key(record['target_version']):
        record = dict(record, status='complete', message=f'MetaList {__version__} is ready. Reload to continue.')
    elif record['status'] == 'installing' and _this_process_started_at() > record_path.stat().st_mtime:
        # The installer runs detached once every vault has stopped, and starts MetaList again
        # only after it installed. This MetaList started after the install began and is still
        # below its version: the install failed, and nothing else would ever say so. The job
        # stayed `installing` and refused every later update as "already in progress" until its
        # file was deleted by hand (found 2026-11-11).
        record = dict(record, status='failed',
                      message=f"Version {record['target_version']} was not installed: MetaList started again at "
                              f'{__version__}. See the update log, then try again.')
    elif record['status'] in {'queued', 'preparing'} and not _is_process_running(pid=record['pid']):
        record = dict(record, status='failed', message='The update process stopped unexpectedly. See the update log.')
    return record


def _create_update_job_locked(target_version: str) -> dict[str, object]:
    update_executable()
    _release_version_key(target_version)
    if _release_version_key(target_version) <= _release_version_key(__version__):
        raise AppUpdateRejected('The selected release is not newer than the running version.')
    directory = jobs_directory()
    directory.mkdir(parents=True, exist_ok=True)
    active_path = directory / 'active.json'
    if active_path.is_file():
        active = json.loads(active_path.read_text(encoding='utf-8'))
        if read_job(active['job_id'])['status'] not in {'complete', 'failed'}:
            raise AppUpdateRejected('An update is already in progress. Wait for it to finish.')
        active_path.unlink()
    job_id = str(uuid4())
    record = {'job_id': job_id, 'status': 'queued', 'current_version': __version__,
              'target_version': target_version, 'pid': os.getpid(),
              'message': 'Preparing the update. All vaults will restart.',
              'log_path': str(directory / f'{job_id}.log')}
    write_job(record)
    with active_path.open('x', encoding='utf-8') as stream:
        json.dump({'job_id': job_id}, stream)
    _trim_update_jobs_locked(directory=directory, created_job_id=job_id)
    return record


# Called under _job_lock. "Newest" is the record's modification time: write_job
# replaces the whole file on every status change, so it is the job's last activity.
# The job just created and the one active.json names stay even if the clock went back.
def _trim_update_jobs_locked(*, directory: Path, created_job_id: str) -> None:
    protected = {created_job_id}
    active_path = directory / 'active.json'
    if active_path.is_file():
        protected.add(json.loads(active_path.read_text(encoding='utf-8'))['job_id'])
    records = sorted((path for path in directory.glob('*.json') if _JOB_RECORD_NAME_PATTERN.fullmatch(path.stem)),
                     key=lambda path: (path.stat().st_mtime_ns, path.name), reverse=True)
    for record_path in records[_KEPT_UPDATE_JOB_COUNT:]:
        if record_path.stem in protected:
            continue
        # The log first: a record left behind by an interruption is trimmed next time.
        (directory / f'{record_path.stem}.log').unlink(missing_ok=True)
        record_path.unlink()


# The worker, detached, with its output in the job's log (created here: it must not exist yet).
def _spawn_update_worker(*, log_path: Path, job_id: str, options: dict[str, object]) -> None:
    with log_path.open('xb') as log:
        subprocess.Popen([sys.executable, '-m', 'app.services.app_update_worker', job_id],
                         stdout=log, stderr=subprocess.STDOUT, **options)


def launch_update_job(job_id: str) -> None:
    record = read_job(job_id)
    if record['status'] != 'queued':
        raise RuntimeError(f"update job {job_id} is {record['status']}, not queued: it was launched already")
    environment = dict(os.environ)
    # Restart every saved namespace, preserving TLS/data settings; each vault chooses again where
    # it listens.
    for name in ('METALIST_NAMESPACE', 'METALIST_PORT', 'METALIST_HTTPS_PORT', 'METALIST_ORCHESTRATED_CHILD',
                 CHOSEN_BIND_HOST_ENV_NAME):
        if name in environment:
            del environment[name]
    options: dict[str, object] = {'env': environment, 'stdin': subprocess.DEVNULL}
    if os.name == 'nt':
        options['creationflags'] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
    else:
        options['start_new_session'] = True
    launch = CapturedExceptionContext(OSError,
        boundary='app/services/app_updates.py:launch_update_job:launch')
    log_path = Path(str(record['log_path']))
    with launch:
        _spawn_update_worker(log_path=log_path, job_id=job_id, options=options)
    if launch.captured_exception is not None:
        write_job(dict(record, status='failed', message='Could not start the updater. The running version was not changed.'))
        release_update_job(job_id)
        raise launch.captured_exception


def release_update_job(job_id: str) -> None:
    with _job_lock():
        _release_update_job_locked(job_id)


def _release_update_job_locked(job_id: str) -> None:
    path = jobs_directory() / 'active.json'
    if path.is_file():
        active = json.loads(path.read_text(encoding='utf-8'))
        if active['job_id'] == job_id:
            path.unlink()


@contextmanager
def _job_lock():
    directory = jobs_directory()
    directory.mkdir(parents=True, exist_ok=True)
    # Threads share process-owned POSIX locks, so serialize them before taking
    # the stable cross-process lock shared by all namespaces.
    with _JOB_THREAD_LOCK:
        with (directory / 'admission.lock').open('a+b') as handle:
            if os.name == 'nt':
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                if os.name == 'nt':
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def create_update_job(target_version: str) -> dict[str, object]:
    with _job_lock():
        return _create_update_job_locked(target_version)
