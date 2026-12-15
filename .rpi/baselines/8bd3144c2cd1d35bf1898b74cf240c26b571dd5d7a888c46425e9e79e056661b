#!/usr/bin/env python3
"""Check one saved gh api --paginate --slurp Actions run inventory. No network or writes."""
import argparse
import json
import re
import sys


def unique_object(pairs):
    values = dict(pairs)
    if len(values) != len(pairs):
        raise ValueError('duplicate JSON field')
    return values


def positive(value):
    return type(value) is int and value > 0


def inventory(pages, repo, sha):
    if not isinstance(pages, list) or not pages:
        raise ValueError('missing Actions pages')
    seen = set()
    total = None
    groups = {}
    for page in pages:
        if not isinstance(page, dict) or not isinstance(page.get('workflow_runs'), list):
            raise ValueError('invalid Actions page')
        count = page.get('total_count')
        if type(count) is not int or count < 0 or (total is not None and count != total):
            raise ValueError('invalid or changing total_count')
        total = count
        for run in page['workflow_runs']:
            if not isinstance(run, dict) or not all(positive(run.get(k)) for k in ('id', 'run_attempt', 'workflow_id')):
                raise ValueError('invalid run, attempt or workflow ID')
            if run['id'] in seen:
                raise ValueError(f"duplicate run {run['id']}, refresh the inventory")
            seen.add(run['id'])
            target = run.get('repository')
            if not isinstance(target, dict) or target.get('full_name') != repo or run.get('head_sha') != sha:
                raise ValueError(f"run {run['id']} outside the requested repository or commit")
            if not all(isinstance(run.get(k), str) and run[k].strip() for k in ('event', 'head_branch', 'status')):
                raise ValueError(f"run {run['id']} lacks event, head ref or status")
            key = f"{run['workflow_id']}:{run['event']}:{run['head_branch']}"
            groups.setdefault(key, []).append(run)
    if len(seen) != total:
        raise ValueError(f'incomplete inventory, {len(seen)} distinct runs of {total}')
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository', help='owner/repository')
    parser.add_argument('sha', help='full commit SHA')
    parser.add_argument('expected', nargs='+', help='one WORKFLOW_ID:EVENT:HEAD_REF per obligation')
    args = parser.parse_args()
    if not re.fullmatch(r'[^/\s]+/[^/\s]+', args.repository) or not re.fullmatch(r'[0-9a-f]{40}', args.sha):
        parser.error('expected owner/repository and a full lowercase commit SHA')
    if any(not re.fullmatch(r'[1-9][0-9]*:[^:\s]+:[^:\s]+', key) for key in args.expected):
        parser.error('expected numeric workflow ID, event and head ref separated by colons')
    try:
        if len(set(args.expected)) != len(args.expected):
            raise ValueError('duplicate obligation, distinguish full refs, sources and PR identities separately')
        groups = inventory(json.load(sys.stdin, object_pairs_hook=unique_object), args.repository, args.sha)
    except (ValueError, OSError) as exc:
        print(f'unknown: {exc}. Check the producer and capture all pages again.', file=sys.stderr)
        return 2

    ready = True
    for key in args.expected:
        runs = groups.get(key, [])
        if not runs:
            print(key, 'missing')
            ready = False
        for run in runs:
            state = run['status']
            result = run.get('conclusion')
            print(key, 'run', run['id'], 'attempt', run['run_attempt'], state, result or '-')
            if state != 'completed' or result != 'success':
                ready = False
    return 0 if ready else 1


if __name__ == '__main__':
    sys.exit(main())
