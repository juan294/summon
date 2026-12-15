#!/usr/bin/env python3
"""Discover reports, install a staged local summary and track triage checkpoints.

Hashes and dispositions supplement scan-start timestamps. They are operational
observations, never authorization or evidence that GitHub inventories succeeded.
"""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import stat
import sys
import tempfile
import time

INVENTORIES = ('reports', 'agent_failures', 'code_scanning', 'dependabot_alerts',
               'secret_scanning', 'dependency_prs')
# Only an exact first-page product response can explain a missing inventory.
# Never apply this table to checkpoint advancement.
SCAN_GAPS = {
    ('code_scanning', 403, 'Code scanning is not enabled for this repository. Please enable code scanning in the repository settings.'): 'disabled',
    ('code_scanning', 404, 'no analysis found'): 'no analysis found',
    ('secret_scanning', 404, 'Secret scanning is disabled on this repository.'): 'disabled',
    ('dependabot_alerts', 403, 'Dependabot alerts are disabled for this repository.'): 'disabled',
}
DISPOSITIONS = {'processed', 'failed', 'unprocessed'}
SUMMARY = 'triage-report.md'
OMITTED = object()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def valid_digest(value):
    return isinstance(value, str) and len(value) == 64 and all(c in '0123456789abcdef' for c in value)


def bound(root, relative):
    if not isinstance(relative, str) or not relative:
        raise ValueError('report/state paths must be nonempty strings')
    path = Path(relative)
    if not path.parts or path.is_absolute() or '..' in path.parts or path.as_posix() != relative:
        raise ValueError('report/state paths must be canonical relative paths')
    current = root
    for index, part in enumerate(path.parts):
        current = current / part
        if current.is_symlink() or (index < len(path.parts) - 1 and current.exists() and not current.is_dir()):
            raise ValueError('symlink or non-directory in report/state path: ' + relative)
    return current


def load_state(root):
    path = bound(root, '.rpi/local/triage-state.json')
    raw = snapshot(path)[0] if path.exists() else None
    value = json.loads(raw) if raw is not None else {'schema_version': 1, 'root': str(root), 'checkpoint_ns': 0, 'records': {}}
    if (not isinstance(value, dict) or value.get('schema_version') != 1 or value.get('root') != str(root)
            or type(value.get('checkpoint_ns')) is not int or value['checkpoint_ns'] < 0
            or type(value.get('summary_pending', False)) is not bool or not isinstance(value.get('records'), dict)):
        raise ValueError('invalid or differently bound triage state')
    if 'output_sha256' in value and not valid_digest(value['output_sha256']):
        raise ValueError('invalid output_sha256 in ' + str(path))
    for name, record in value['records'].items():
        bound(root / 'docs/agents', name)
        if (not isinstance(record, dict) or record.get('disposition') not in DISPOSITIONS
                or type(record.get('mtime_ns')) is not int or record['mtime_ns'] < 0
                or not valid_digest(record.get('sha256'))):
            raise ValueError('invalid report disposition record')
    return value, digest(raw) if raw is not None else None


def snapshot(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, 'rb') as handle:
        before = os.fstat(handle.fileno())
        if not stat.S_ISREG(before.st_mode):
            raise ValueError('report is not a regular file')
        data = handle.read()
        after = os.fstat(handle.fileno())
    if ((before.st_ctime_ns, before.st_mtime_ns, before.st_size) != (after.st_ctime_ns, after.st_mtime_ns, after.st_size)
            or not os.path.samestat(after, path.lstat())):
        raise ValueError('file changed while reading ' + str(path))
    return data, {'sha256': digest(data), 'mtime_ns': after.st_mtime_ns}


def needs_review(state, name, item):
    record = state['records'].get(name)
    if record and record['disposition'] != 'processed':
        return True
    if name == SUMMARY:
        # A processed input is not proof of the bytes written after discovery.
        return state.get('output_sha256') != item['sha256']
    return not record or record['sha256'] != item['sha256'] or item['mtime_ns'] > record['mtime_ns']


def project_root(root):
    path = Path(root).resolve()
    if not path.is_dir():
        raise ValueError('missing or invalid project root: ' + str(path))
    return path


def scan(root, only=None, now_ns=None):
    root = project_root(root)
    started = time.time_ns() if now_ns is None else now_ns
    if type(started) is not int or started < 0:
        raise ValueError('scan-start timestamp must be a nonnegative integer')
    state, state_hash = load_state(root)
    reports = bound(root, 'docs/agents')
    issues, names = [], set()
    if only is not None:
        if not isinstance(only, list) or not only:
            raise ValueError('explicit report scope must be a nonempty list')
        for name in only:
            bound(reports, name)
            if not name.endswith('.md'):
                raise ValueError('explicit reports must be Markdown files')
            names.add(name)
    elif reports.exists():
        for directory, children, files in os.walk(reports, followlinks=False,
                onerror=lambda error: issues.append({'path': 'docs/agents', 'reason': 'report directory could not be enumerated'})):
            for name in list(children):
                path = Path(directory) / name
                if path.is_symlink():
                    issues.append({'path': path.relative_to(reports).as_posix(), 'reason': 'symlink directory not scanned'})
                    children.remove(name)
            names.update((Path(directory) / name).relative_to(reports).as_posix()
                         for name in files if name.endswith('-report.md'))
    if only is None:
        names.update(name for name in state['records'] if (reports / name).exists())
    inventory = {}
    for name in sorted(names):
        try:
            inventory[name] = snapshot(bound(reports, name))[1]
        except (OSError, ValueError):
            issues.append({'path': name, 'reason': 'report unavailable, redirected or changed during discovery'})
    had_summary = 'output_sha256' in state or SUMMARY in state['records'] or state.get('summary_pending')
    if only is None and had_summary and SUMMARY not in names:
        issues.append({'path': SUMMARY, 'reason': 'previous summary missing, reconcile carried items before replacing it'})
    selected = [name for name, item in inventory.items() if only is not None or needs_review(state, name, item)]
    missing = sorted(name for name, record in state['records'].items()
                     if record['disposition'] != 'processed' and name not in inventory
                     and (only is None or name in names))
    return {'schema_version': 1, 'root': str(root), 'scan_started_ns': started,
            'state_sha256': state_hash, 'full_scope': only is None, 'inventory': inventory,
            'selected': selected, 'missing_retry': missing, 'issues': issues}


def atomic(path, data, check=None):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.triage-', delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(data)
            handle.close()
            if check:
                check()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


@contextmanager
def writer_lock(root):
    local = bound(root, '.rpi/local')
    local.parent.mkdir(exist_ok=True)
    local.mkdir(exist_ok=True)
    lock = bound(root, '.rpi/local/triage.lock')
    with os.fdopen(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as owned:
        try:
            ignore = bound(root, '.rpi/local/.gitignore')
            previous = snapshot(ignore)[0] if ignore.exists() else b''
            if b'*' not in previous.splitlines():
                atomic(ignore, previous + (b'\n' if previous else b'') + b'*\n')
            yield local
        finally:
            if os.path.samestat(os.fstat(owned.fileno()), lock.lstat()):
                lock.unlink()


def report_gaps(inventories):
    gaps = []
    for source, response in inventories.items():
        if response == 'complete':
            continue
        if (isinstance(response, dict) and response.keys() == {'page', 'status', 'message'}
                and type(response['page']) is int and response['page'] == 1
                and type(response['status']) is int and isinstance(response['message'], str)):
            reason = SCAN_GAPS.get((source, response['status'], response['message']))
            if reason:
                gaps.append(f'- {source}: {reason}')
                continue
        raise ValueError(f'incomplete inventory {source}: check access, pagination and the original response')
    return gaps


def report_lines(data):
    """Match disclosures in report text, excluding comments and fenced examples."""
    fence = None
    for line in re.sub(r'<!--.*?(?:-->|\Z)', '', data.decode('utf-8'), flags=re.DOTALL).splitlines():
        if fence:
            marker = line.strip()
            if marker.startswith(fence) and not marker.strip(fence[0]):
                fence = None
            continue
        opening = re.match(r' {0,3}(`{3,}|~{3,})', line)
        if opening:
            fence = opening.group(1)
            continue
        yield re.sub(r'^ {1,3}(?=#)', '', line)


def completion(root, observation, outcomes, inventories):
    state, state_hash = load_state(root)
    if (not isinstance(observation, dict) or observation.get('schema_version') != 1
            or observation.get('root') != str(root) or observation.get('state_sha256') != state_hash):
        raise ValueError('stale or differently bound triage scan')
    if (type(observation.get('scan_started_ns')) is not int or observation['scan_started_ns'] < 0
            or type(observation.get('full_scope')) is not bool
            or not isinstance(observation.get('inventory'), dict)
            or not isinstance(observation.get('selected'), list)
            or not isinstance(observation.get('issues'), list)
            or not isinstance(observation.get('missing_retry'), list)
            or not isinstance(outcomes, dict) or not isinstance(inventories, dict)):
        raise ValueError('invalid triage scan or completion shape')
    selected = set(observation['selected'])
    if len(selected) != len(observation['selected']) or set(outcomes) - selected:
        raise ValueError('outcomes must belong to the exact selected report inventory')
    records = dict(state['records'])
    expected = set()
    for name, item in observation['inventory'].items():
        bound(root / 'docs/agents', name)
        if (not name.endswith('.md') or not isinstance(item, dict) or not valid_digest(item.get('sha256'))
                or type(item.get('mtime_ns')) is not int or item['mtime_ns'] < 0):
            raise ValueError('invalid scanned report: ' + name)
        if not observation['full_scope'] or needs_review(state, name, item):
            expected.add(name)
            disposition = outcomes.get(name, 'unprocessed')
            if disposition not in DISPOSITIONS:
                raise ValueError('invalid outcome disposition: ' + name)
            records[name] = {'sha256': item['sha256'], 'mtime_ns': item['mtime_ns'], 'disposition': disposition}
    if selected != expected:
        raise ValueError('selected reports do not match the scan inventory, rescan')
    full = (observation['full_scope'] and not observation['issues'] and not observation['missing_retry']
            and set(inventories) == set(INVENTORIES))
    return {**state, 'records': records}, full


def verify_output(path, expected):
    if not valid_digest(expected) or snapshot(path)[1]['sha256'] != expected:
        raise ValueError('output_sha256 does not match ' + str(path))


def write_report(root, observation, outcomes, inventories, staged, output_sha256):
    """Install a full-scope report. A visible gap never advances the checkpoint."""
    root = project_root(root)
    with writer_lock(root) as local:
        state, full = completion(root, observation, outcomes, inventories)
        if not full:
            raise ValueError('only complete full-scope discovery can replace ' + SUMMARY)
        gaps = report_gaps(inventories)
        if state['records'].get(SUMMARY, {}).get('disposition', 'processed') != 'processed':
            raise ValueError('resolve the input retry before replacing ' + SUMMARY)
        stage = bound(local, staged)
        data, draft = snapshot(stage)
        if not data.strip() or stage.suffix != '.md' or draft['sha256'] != output_sha256:
            raise ValueError('empty or mismatched output_sha256 for ' + str(stage))

        if gaps:
            lines = list(report_lines(data))
            statuses = [line for line in lines if line.startswith('## Overall Status:')]
            if statuses not in (['## Overall Status: YELLOW'], ['## Overall Status: RED']):
                raise ValueError('scanning gaps require one YELLOW or RED status')
            if lines.count('## Verification') != 1:
                raise ValueError('scanning gaps require one Verification section')
            missing = set(gaps)
            for line in lines[lines.index('## Verification') + 1:]:
                if line.startswith(('# ', '## ')):
                    break
                missing.discard(line)
            if missing:
                raise ValueError('missing scanning gaps under Verification: ' + ', '.join(sorted(missing)))

        report = bound(root, 'docs/agents/' + SUMMARY)
        previous = observation['inventory'].get(SUMMARY)
        recovery = None

        def preimage():
            current = bound(root, 'docs/agents/' + SUMMARY)
            old, identity = snapshot(current) if current.exists() else (None, None)
            if identity != previous:
                raise ValueError('rescan and reconcile changed preimage: ' + str(report))
            return old

        old = preimage()
        if old is not None:
            recovery = bound(local, 'triage-previous-' + previous['sha256'] + '.md')
            if not recovery.exists():
                atomic(recovery, old)
            if snapshot(recovery)[0] != old:
                raise ValueError('conflicting recovery copy: ' + str(recovery))
        report.parent.mkdir(parents=True, exist_ok=True)
        atomic(report, data, check=preimage)
        return {'output_sha256': output_sha256, 'recovery': str(recovery.relative_to(root)) if recovery else None}


def checkpoint(root, observation, outcomes, inventories, reported=False, output_sha256=OMITTED):
    root = project_root(root)
    if type(reported) is not bool:
        raise ValueError('invalid reporting status')
    with writer_lock(root):
        state, full = completion(root, observation, outcomes, inventories)
        advanced = full and reported and all(value == 'complete' for value in inventories.values())
        if output_sha256 is not OMITTED:
            verify_output(bound(root, 'docs/agents/' + SUMMARY), output_sha256)
            if advanced and state['records'].get(SUMMARY, {}).get('disposition', 'processed') == 'processed':
                state['output_sha256'] = output_sha256
                state.pop('summary_pending', None)
            elif full and reported:
                # A gap report may repeat earlier verified bytes. Keep missing-report detection too.
                state.pop('output_sha256', None)
                state['summary_pending'] = True
        destination = bound(root, '.rpi/local/triage-state.json')
        marker = bound(root, 'docs/agents/.last-triage')
        if marker.exists() and not marker.is_file():
            raise ValueError('triage checkpoint marker must be a regular file')
        if advanced:
            state['checkpoint_ns'] = observation['scan_started_ns']
        payload = (json.dumps(state, indent=2, sort_keys=True) + '\n').encode()
        atomic(destination, payload)
        if advanced:
            try:
                marker.parent.mkdir(parents=True, exist_ok=True)
                with os.fdopen(os.open(marker, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), 'rb+') as handle:
                    os.utime(handle.fileno(), ns=(state['checkpoint_ns'], state['checkpoint_ns']))
            except OSError as error:
                raise OSError(f"{destination} saved at {state['checkpoint_ns']} ({digest(payload)}), {marker} failed: {error}") from error
    return {'checkpoint_advanced': advanced, 'checkpoint_ns': state['checkpoint_ns'],
            'retry': sorted(name for name, record in state['records'].items() if record['disposition'] != 'processed')}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('scan', 'write', 'checkpoint'))
    parser.add_argument('--root', type=Path, default=Path.cwd())
    parser.add_argument('--report', action='append')
    parser.add_argument('--scan', type=Path)
    parser.add_argument('--completion', type=Path)
    parser.add_argument('--staged', help='Markdown draft relative to .rpi/local')
    args = parser.parse_args()
    try:
        if args.operation == 'scan':
            result = scan(args.root, args.report)
        else:
            if not args.scan or not args.completion:
                raise ValueError(args.operation + ' requires --scan and --completion JSON artifacts')
            data = json.loads(args.completion.read_text())
            inputs = args.root, json.loads(args.scan.read_text()), data['outcomes'], data['inventories']
            if args.operation == 'write':
                result = write_report(*inputs, args.staged, data['output_sha256'])
            else:
                result = checkpoint(*inputs, data.get('reported', False), data.get('output_sha256', OMITTED))
        print(json.dumps(result, sort_keys=True))
        return 0
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f'BLOCKED / WHY: {error} / FIX: preserve prior state, resolve the inventory or path conflict, then run '
              f'python3 {shlex.quote(str(Path(__file__).resolve()))} scan --root {shlex.quote(str(args.root))}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
