import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/check_supply_chain.py'
spec = importlib.util.spec_from_file_location('check_supply_chain', SCRIPT)
chain = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chain)


def test_audit_includes_non_host_platform_markers():
    requirements = "colorama==0.4.6 ; sys_platform == 'win32' \\\n    --hash=sha256:abc\nexceptiongroup==1.3.1 ; python_version < '3.11' \\\n    --hash=sha256:def\n"
    assert chain.all_platform_requirements(requirements) == ['colorama==0.4.6', 'exceptiongroup==1.3.1']


def test_unpinned_requirement_fails():
    with pytest.raises(RuntimeError, match='exact package versions'):
        chain.all_platform_requirements('requests>=2\n')


def test_untracked_vendor_file_fails_manifest_check(tmp_path):
    (tmp_path / 'docs/security').mkdir(parents=True)
    (tmp_path / 'docs/security/vendor-manifest.json').write_text('[]')
    (tmp_path / 'app/static/js/vendor').mkdir(parents=True)
    (tmp_path / 'app/static/js/vendor/untracked.js').write_text('code')
    with pytest.raises(RuntimeError, match='cover every'):
        chain.check_vendor_files(tmp_path)


def test_untracked_vendor_data_file_fails_manifest_check(tmp_path):
    (tmp_path / 'docs/security').mkdir(parents=True)
    (tmp_path / 'docs/security/vendor-manifest.json').write_text('[]')
    (tmp_path / 'app/static/js/vendor').mkdir(parents=True)
    (tmp_path / 'app/static/js/vendor/words.txt').write_text('abacus')
    (tmp_path / 'app/static/js/vendor/other.LICENSE.txt').write_text('license')
    with pytest.raises(RuntimeError, match='cover every'):
        chain.check_vendor_files(tmp_path)


def test_vendored_data_is_not_audited_as_an_npm_package():
    data = {'name': 'eff-large-wordlist', 'version': '2016-07-18', 'kind': 'data'}
    code = {'name': 'zxcvbn', 'version': '4.4.2'}
    assert chain.audited_versions(Path('.'), [data, code]) == [{'name': 'zxcvbn', 'version': '4.4.2'}]


@pytest.mark.parametrize('step', ['  - name: Checkout\n    uses: actions/checkout@v4\n',
                                 '  - uses: actions/checkout@v4\n'])
@pytest.mark.parametrize('extension', ['yml', 'yaml'])
def test_mutable_action_reference_is_rejected(tmp_path, step, extension):
    (tmp_path / '.github/workflows').mkdir(parents=True)
    (tmp_path / f'.github/workflows/release.{extension}').write_text('steps:\n' + step)
    with pytest.raises(RuntimeError, match='immutable commit'):
        chain.check_action_pins(tmp_path)


def test_python_audit_failure_cannot_be_reported_as_success(tmp_path, monkeypatch):
    (tmp_path / 'requirements').mkdir()
    (tmp_path / 'requirements/ci.txt').write_text('example==1.0\n')
    monkeypatch.setattr(chain, 'check_vendor_files', lambda _: [])
    monkeypatch.setattr(chain, 'audit_vendor_versions', lambda _: [])
    monkeypatch.setattr(chain.subprocess, 'run', lambda *args, **kwargs: SimpleNamespace(returncode=1))
    with pytest.raises(RuntimeError, match='Python dependency audit failed'):
        chain.audit(tmp_path, tmp_path / 'output')


def test_vulnerability_result_blocks_release(tmp_path, monkeypatch):
    (tmp_path / 'requirements').mkdir()
    (tmp_path / 'requirements/ci.txt').write_text('example==1.0\n')
    monkeypatch.setattr(chain, 'check_vendor_files', lambda _: [])
    monkeypatch.setattr(chain, 'audit_vendor_versions', lambda _: [{'vulnerabilities': [{'id': 'GHSA-example'}]}])
    monkeypatch.setattr(chain.subprocess, 'run', lambda *args, **kwargs: SimpleNamespace(returncode=0))
    with pytest.raises(RuntimeError, match='known advisories'):
        chain.audit(tmp_path, tmp_path / 'output')
    assert json.loads((tmp_path / 'output/vendor.json').read_text())['libraries'][0]['vulnerabilities']


def test_distribution_rejects_obsolete_vendor_bundle():
    distribution_spec = importlib.util.spec_from_file_location('check_distribution', SCRIPT.with_name('check_distribution.py'))
    distribution = importlib.util.module_from_spec(distribution_spec)
    distribution_spec.loader.exec_module(distribution)
    expected = {'app/static/js/vendor/patched.js'}
    with pytest.raises(RuntimeError, match='obsolete vendor bundles'):
        distribution.check_vendor_inventory(expected | {'app/static/js/vendor/old.js'}, expected)


@pytest.mark.parametrize('name', ['evals/cases/example.json', 'evals/runner.py', 'tests/unit/test_example.py'])
def test_distribution_rejects_repository_only_tests(name):
    distribution_spec = importlib.util.spec_from_file_location('check_distribution', SCRIPT.with_name('check_distribution.py'))
    distribution = importlib.util.module_from_spec(distribution_spec)
    distribution_spec.loader.exec_module(distribution)
    distribution.check_repository_only_tests({'app/services/agent/history.py'})
    with pytest.raises(RuntimeError, match='repository-only tests'):
        distribution.check_repository_only_tests({'app/services/agent/history.py', name})


@pytest.fixture
def pillow_report(tmp_path, monkeypatch):
    (tmp_path / 'requirements').mkdir()
    (tmp_path / 'requirements/ci.txt').write_text('pillow==13.0.0\nexample==1.0\n')
    (tmp_path / 'app').mkdir()
    (tmp_path / 'app/images.py').write_text('from PIL import Image, ImageOps\n')
    (tmp_path / 'main.py').touch()
    (tmp_path / 'serve_namespace.py').touch()
    report = {'dependencies': [
        {'name': 'pillow', 'version': '13.0.0', 'vulns': [
            {'id': 'CVE-2026-137940', 'aliases': ['GHSA-rr9w-vmjp-9cg9'], 'fix_versions': []},
        ]},
        {'name': 'example', 'version': '1.0', 'vulns': []},
    ], 'fixes': []}

    def run(command, **kwargs):
        assert '--ignore-vuln' not in command
        Path(command[command.index('--output') + 1]).write_text(json.dumps(report))
        return SimpleNamespace(returncode=1)

    monkeypatch.setattr(chain, 'check_vendor_files', lambda _: [])
    monkeypatch.setattr(chain, 'audit_vendor_versions', lambda _: [])
    monkeypatch.setattr(chain.subprocess, 'run', run)
    return report


def test_reviewed_imagemath_finding_remains_in_the_report_and_build_log(tmp_path, pillow_report, capsys):
    chain.audit(tmp_path, tmp_path / 'output')
    assert json.loads((tmp_path / 'output/python.json').read_text()) == pillow_report
    message = capsys.readouterr().out
    assert 'CVE-2026-137940' in message and 'ImageMath' in message
    assert 'no known advisories' not in message


@pytest.mark.parametrize('source', [
    'from PIL import ImageMath as math', 'import PIL.ImageMath', 'from PIL import _imagingmath',
    'import importlib\nimportlib.import_module("PIL.ImageMath")',
])
def test_imagemath_use_requires_review_again(tmp_path, pillow_report, source):
    (tmp_path / 'app/images.py').write_text(source)
    with pytest.raises(RuntimeError, match='ImageMath'):
        chain.audit(tmp_path, tmp_path / 'output')


@pytest.mark.parametrize('change', ['second', 'other', 'fixed', 'incomplete', 'skipped', 'different_id', 'version'])
def test_review_does_not_cover_another_finding_or_incomplete_scan(tmp_path, pillow_report, change):
    pillow, other = pillow_report['dependencies']
    if change == 'second':
        pillow['vulns'].append({'id': 'CVE-another', 'aliases': [], 'fix_versions': []})
    if change == 'other':
        other['vulns'] = pillow['vulns']
    if change == 'fixed':
        pillow['vulns'][0]['fix_versions'] = ['13.1.0']
    if change == 'incomplete':
        pillow_report['dependencies'].remove(other)
    if change == 'skipped':
        other['skip_reason'] = 'No metadata'
    if change == 'different_id':
        pillow['vulns'][0]['id'] = 'CVE-another'
    if change == 'version':
        pillow['version'] = '12.0.0'
        (tmp_path / 'requirements/ci.txt').write_text('pillow==12.0.0\nexample==1.0\n')
    with pytest.raises(RuntimeError, match='Python dependency audit failed'):
        chain.audit(tmp_path, tmp_path / 'output')


def test_pillow_review_cannot_clear_a_vendor_finding(tmp_path, pillow_report, monkeypatch):
    monkeypatch.setattr(chain, 'audit_vendor_versions', lambda _: [{'vulnerabilities': [{'id': 'GHSA-example'}]}])
    with pytest.raises(RuntimeError, match='Vendored dependencies'):
        chain.audit(tmp_path, tmp_path / 'output')


def test_failed_auditor_cannot_reuse_a_previous_pillow_report(tmp_path, pillow_report, monkeypatch):
    output = tmp_path / 'output'
    output.mkdir()
    (output / 'python.json').write_text(json.dumps(pillow_report))
    monkeypatch.setattr(chain.subprocess, 'run', lambda *args, **kwargs: SimpleNamespace(returncode=1))
    with pytest.raises(RuntimeError, match='Python dependency audit failed'):
        chain.audit(tmp_path, output)


def test_auditor_error_still_fails_with_a_fresh_pillow_report(tmp_path, pillow_report, monkeypatch):
    def failed_run(command, **kwargs):
        Path(command[command.index('--output') + 1]).write_text(json.dumps(pillow_report))
        return SimpleNamespace(returncode=2)

    monkeypatch.setattr(chain.subprocess, 'run', failed_run)
    with pytest.raises(RuntimeError, match='Python dependency audit failed'):
        chain.audit(tmp_path, tmp_path / 'output')
