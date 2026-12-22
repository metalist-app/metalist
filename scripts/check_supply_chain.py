"""Check reproducible dependency inputs; audit package metadata without executing packages."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
EXPORT_OPTIONS = ['--frozen', '--offline', '--no-emit-project', '--no-header', '--no-annotate']
VENDOR_REPORT_JSON_INDENT = 2
OSV_QUERY_TIMEOUT_SECONDS = 45
# A vendored data file rather than a code bundle (vendor-manifest.json "kind").
DATA_KIND = 'data'
# Reviewed in docs/security/supply-chain.md on 2026-12-22. Keep the raw finding.
PILLOW_REVIEW_PIN = 'pillow==13.0.0'
IMAGEMATH_CVE = 'CVE-2026-137940'
IMAGEMATH_GHSA = 'GHSA-rr9w-vmjp-9cg9'
PIP_AUDIT_FINDINGS = 1


def check_exports(root: Path) -> None:
    subprocess.run(['uv', 'lock', '--check', '--offline'], cwd=root, check=True)
    for name, options in [('runtime', ['--no-default-groups']),
                          ('ci', ['--all-extras', '--group', 'release'])]:
        exported = subprocess.run(['uv', 'export', *EXPORT_OPTIONS, *options], cwd=root,
                                  check=True, capture_output=True, text=True).stdout
        expected = (root / 'requirements' / f'{name}.txt').read_text()
        if exported != expected:
            raise RuntimeError(f'requirements/{name}.txt differs from uv.lock; regenerate both exports')

    uv_requirement = (root / 'requirements/updater.txt').read_text()
    if not uv_requirement.startswith('uv==') or uv_requirement.strip() not in (root / 'requirements/ci.txt').read_text():
        raise RuntimeError('Updater test uv hashes must match the complete CI export')


def bundled_packages(root: Path, library: dict) -> list[dict]:
    """Packages compiled into a vendored bundle, each verified against the bundle's npm lockfile."""
    bundle = library['bundle']
    for key in ('build_script', 'lockfile', 'packages'):
        if not (root / bundle[key]).is_file():
            raise RuntimeError(f'Vendor bundle {library["name"]} is missing its {key}: {bundle[key]}')
    locked = json.loads((root / bundle['lockfile']).read_text())['packages']
    packages = json.loads((root / bundle['packages']).read_text())
    if not isinstance(packages, list) or not packages:
        raise RuntimeError(f'Vendor bundle {library["name"]} lists no packages')
    for package in packages:
        entry = None
        if package['lockKey'] in locked:
            entry = locked[package['lockKey']]
        if entry is None or 'version' not in entry or entry['version'] != package['version'] or 'integrity' not in entry:
            raise RuntimeError(f'Bundled package {package["name"]}@{package["version"]} is not pinned in {bundle["lockfile"]}')
        if not package['lockKey'].endswith('node_modules/' + package['name']):
            raise RuntimeError(f'Bundled package {package["name"]} has an inconsistent lock key {package["lockKey"]}')
    if not any(package['name'] == library['name'] and package['version'] == library['version'] for package in packages):
        raise RuntimeError(f'Vendor bundle {library["name"]}@{library["version"]} does not contain itself')
    return packages


def audited_versions(root: Path, libraries: list[dict]) -> list[dict]:
    """Every npm name/version shipped: single-file vendors plus each package inside a bundle."""
    versions = {}
    for library in libraries:
        if 'kind' in library and library['kind'] == DATA_KIND:
            # Data (a wordlist) runs nothing and is no npm package: its checksum pins it.
            continue
        members = [library]
        if 'bundle' in library:
            members = bundled_packages(root, library)
        for member in members:
            versions[(member['name'], member['version'])] = {'name': member['name'], 'version': member['version']}
    return [versions[key] for key in sorted(versions)]


def check_vendor_files(root: Path) -> list[dict]:
    libraries = json.loads((root / 'docs/security/vendor-manifest.json').read_text())
    vendor = root / 'app/static/js/vendor'
    # Code bundles, and data files (a wordlist): every file but the licenses.
    shipped = [*vendor.glob('*.js'), *(path for path in vendor.glob('*.txt') if not path.name.endswith('.LICENSE.txt'))]
    actual = {path.relative_to(root).as_posix() for path in shipped}
    declared = {library['path'] for library in libraries}
    if actual != declared or len(declared) != len(libraries):
        raise RuntimeError('Vendor manifest must cover every vendored file exactly once')
    for library in libraries:
        if hashlib.sha256((root / library['path']).read_bytes()).hexdigest() != library['sha256']:
            raise RuntimeError(f'Vendor checksum mismatch: {library["path"]}')
        if not (root / library['license']).is_file():
            raise RuntimeError(f'Vendor license missing: {library["name"]}')
        if 'bundle' in library:
            bundled_packages(root, library)
    return libraries


def check_action_pins(root: Path) -> None:
    workflows = root / '.github/workflows'
    for path in [*workflows.glob('*.yml'), *workflows.glob('*.yaml')]:
        for action in re.findall(r'^\s*(?:-\s+)?uses:\s*(\S+)', path.read_text(), flags=re.MULTILINE):
            if not re.fullmatch(r'[\w.-]+/[\w./-]+@[0-9a-f]{40}', action):
                raise RuntimeError(f'Action must use a full immutable commit: {path.name}: {action}')


def all_platform_requirements(requirements: str) -> list[str]:
    """Ignore host markers so the audit includes every exported platform branch."""
    packages = set()
    for line in requirements.splitlines():
        if not line or line[0].isspace() or line.startswith('#'):
            continue
        requirement = line.split(';', 1)[0].removesuffix('\\').strip()
        if not re.fullmatch(r'[A-Za-z0-9_.-]+==[^\s;\\]+', requirement):
            raise RuntimeError(f'Audit requires exact package versions: {requirement}')
        packages.add(requirement)
    if not packages:
        raise RuntimeError('Audit requirements are empty')
    if len({package.split('==')[0] for package in packages}) != len(packages):
        raise RuntimeError('Multiple versions of one package require separate pip-audit runs')
    return sorted(packages)


def audit_vendor_versions(libraries: list[dict]) -> list[dict]:
    results = []
    for library in libraries:
        query = {'package': {'name': library['name'], 'ecosystem': 'npm'}, 'version': library['version']}
        request = Request('https://api.osv.dev/v1/query', data=json.dumps(query).encode(),
                          headers={'Content-Type': 'application/json'})
        with urlopen(request, timeout=OSV_QUERY_TIMEOUT_SECONDS) as response:
            report = json.load(response)
        if not isinstance(report, dict):
            raise RuntimeError('OSV response must be an object')
        if 'next_page_token' in report:
            raise RuntimeError('OSV returned a partial page; audit is incomplete')
        vulnerabilities = []
        if 'vulns' in report:
            vulnerabilities = report['vulns']
        if not isinstance(vulnerabilities, list):
            raise RuntimeError('OSV vulnerabilities must be a list')
        results.append({'name': library['name'], 'version': library['version'],
                        'vulnerabilities': vulnerabilities})
    return results


def _only_reviewed_imagemath_finding(report: Path, packages: list[str]) -> bool:
    """Require a complete scan and the exact reviewed finding with no fix available."""
    if not report.is_file():
        return False
    dependencies = json.loads(report.read_text(encoding='utf-8'))['dependencies']
    scanned = []
    findings = []
    for dependency in dependencies:
        if 'skip_reason' in dependency or not isinstance(dependency['vulns'], list):
            return False
        pin = f"{dependency['name']}=={dependency['version']}"
        scanned.append(pin)
        for finding in dependency['vulns']:
            findings.append((pin, finding))
    if sorted(scanned) != packages or len(findings) != 1:
        return False
    pin, finding = findings[0]
    return (
        pin == PILLOW_REVIEW_PIN
        and {finding['id'], *finding['aliases']} == {IMAGEMATH_CVE, IMAGEMATH_GHSA}
        and finding['fix_versions'] == []
    )


def _check_imagemath_unused(root: Path) -> None:
    # Include aliases and literal dynamic imports as well as normal imports.
    sources = list((root / 'app').rglob('*.py'))
    if not sources:
        raise RuntimeError('Missing application sources for the Pillow ImageMath review')
    for source in [*sources, root / 'main.py', root / 'serve_namespace.py']:
        text = source.read_text(encoding='utf-8')
        if 'ImageMath' in text or '_imagingmath' in text:
            raise RuntimeError(f'Review {IMAGEMATH_CVE} again: Pillow ImageMath referenced in {source}')


def audit(root: Path, output: Path) -> None:
    libraries = check_vendor_files(root)
    packages = all_platform_requirements((root / 'requirements/ci.txt').read_text())
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='metalist-audit-') as directory:
        requirements = Path(directory) / 'all-platforms.txt'
        requirements.write_text('\n'.join(packages) + '\n')
        # An unsuccessful invocation must never be interpreted using an old report.
        report = Path(directory) / 'python.json'
        completed = subprocess.run([
            sys.executable, '-m', 'pip_audit', '--no-deps', '--disable-pip',
            '-r', str(requirements), '--format', 'json', '--output', str(report),
        ], cwd=root, check=False)
        if report.is_file():
            (output / 'python.json').write_bytes(report.read_bytes())
        reviewed = completed.returncode == PIP_AUDIT_FINDINGS and _only_reviewed_imagemath_finding(report, packages)
    vendor_results = audit_vendor_versions(audited_versions(root, libraries))
    (output / 'vendor.json').write_text(json.dumps({
        'checked_at': datetime.now(timezone.utc).isoformat(),
        'source': 'https://api.osv.dev/v1/query', 'libraries': vendor_results,
    }, indent=VENDOR_REPORT_JSON_INDENT) + '\n')
    if completed.returncode != 0 and not reviewed:
        raise RuntimeError(f'Python dependency audit failed (exit {completed.returncode}); inspect python.json')
    summary = 'no known advisories'
    if reviewed:
        _check_imagemath_unused(root)
        summary = f'{PILLOW_REVIEW_PIN} {IMAGEMATH_CVE} reviewed: ImageMath unused (docs/security/supply-chain.md)'
    if any(library['vulnerabilities'] for library in vendor_results):
        raise RuntimeError('Vendored dependencies have known advisories; inspect vendor.json')
    print(f'Audited {len(packages)} Python versions across all platform markers and {len(vendor_results)} vendor versions: {summary}')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['check', 'audit'])
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.command == 'check':
        check_exports(ROOT)
        check_vendor_files(ROOT)
        check_action_pins(ROOT)
        print('Lock exports, vendor checksums/licenses, and Action pins verified')
        return
    if args.output is None:
        parser.error('audit requires --output')
    audit(ROOT, args.output.resolve())


if __name__ == '__main__':
    main()
