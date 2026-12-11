#!/usr/bin/env python3
"""Check every migration added since the previous release, one at a time.

Published migrations must be byte-identical to the previous release tag. Each
new `expand_` migration is applied to a database at the previous release's
schema and must pass the additive-only rules in schema_compat.py. Contract
migrations are listed; the server refuses to roll back over them.

Rows written by a real previous binary are checked by
previous_release_compat.py; this script runs on an empty database.
"""
import argparse
import pathlib
import re
import subprocess
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import schema_compat  # noqa: E402

MIGRATION = re.compile(r'(\d+)_(expand_|contract_)?.+\.sql')


def version(tag):
    return tuple(map(int, tag[1:].split('.')))


def previous_tag(root, current):
    """The release this tree's new migrations are measured against.

    A tree whose VERSION is already tagged, but which is not that tag, is
    development after the release and is compared with it.
    """
    git = ['git', '-C', str(root)]
    tags = subprocess.check_output(git + ['tag', '--list', 'v*'], text=True).split()
    tags = [t for t in tags if re.fullmatch(r'v\d+\.\d+\.\d+', t)]
    released = 'v' + current in tags and subprocess.check_output(
        git + ['rev-parse', 'v' + current + '^{commit}'], text=True) != subprocess.check_output(
        git + ['rev-parse', 'HEAD'], text=True)
    older = [t for t in tags if version(t) < version('v' + current) or (released and t == 'v' + current)]
    if not older:
        raise SystemExit('no release tag below ' + current + '; fetch tags first')
    return max(older, key=version)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=pathlib.Path, default=pathlib.Path(__file__).resolve().parents[3])
    parser.add_argument('--previous-tag')
    args = parser.parse_args(argv)
    root = args.root.resolve()
    current = (root / 'VERSION').read_text().strip()
    tag = args.previous_tag or previous_tag(root, current)
    directory = root / 'core/migrations'
    published = subprocess.check_output(
        ['git', '-C', str(root), 'ls-tree', '--name-only', tag, 'core/migrations/'], text=True).split()
    published = sorted(pathlib.Path(p).name for p in published if p.endswith('.sql'))
    files = sorted(p.name for p in directory.glob('*.sql'))
    problems = []
    for name in published:
        old = subprocess.check_output(['git', '-C', str(root), 'show', f'{tag}:core/migrations/{name}'])
        if name not in files or (directory / name).read_bytes() != old:
            problems.append('published migration changed or removed: ' + name)
    added = [name for name in files if name not in published]
    print(f'previous release {tag}: {len(published)} published, {len(added)} new', flush=True)
    if not added or problems:
        for problem in problems:
            print('FAIL ' + problem)
        return 1 if problems else 0
    db = schema_compat.Postgres()
    try:
        for name in published:
            db.sql((directory / name).read_text(), single=True)
        for name in added:
            kind = MIGRATION.fullmatch(name)
            text = (directory / name).read_text()
            if not kind or not kind[2]:
                problems.append(name + ': name has no expand_ or contract_ marker')
                db.sql(text, single=True)
                continue
            if kind[2] == 'contract_':
                db.sql(text, single=True)
                print(f'contract {name}: not checked; the previous release cannot run after it', flush=True)
                continue
            before = schema_compat.snapshot(db.sql)
            schema_compat.install_guard(db.sql)
            db.sql(text, single=True)
            found = schema_compat.remove_guard(db.sql)
            found += schema_compat.compare(before, schema_compat.snapshot(db.sql))
            left = schema_compat.apply_waivers(found, schema_compat.waivers(text), name)
            waived = sorted(set(found) - set(left))
            for item in waived:
                print(f'waived {name}: {item}', flush=True)
            problems += [f'{name}: {item}' for item in left]
            print(('FAIL ' if left else 'PASS ') + 'expand ' + name, flush=True)
    finally:
        db.remove()
    for problem in problems:
        print('FAIL ' + problem)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
