"""Additive-only checks for expand migrations.

A release may only add `expand_` migrations when the previous binary keeps
working on the migrated database. This module compares catalog snapshots taken
before and after such migrations, and records writes the migrations make to
rows and columns that existed before them.

A finding can be accepted for one migration with a line in that migration:

    -- expand-waiver: <rule> <object> -- <why the previous binary is unaffected>

An unused waiver, or one without a reason, is itself a finding.
"""
import json
import re
import subprocess
import time
import uuid

GUARD = 'compat_guard'
IGNORED_TABLES = {'_sqlx_migrations'}

SNAPSHOT = r"""
WITH rel AS (
  SELECT c.oid, c.relname, c.relkind FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname NOT LIKE 'compat\_guard%'
    AND c.relname <> '_sqlx_migrations'
)
SELECT json_build_object(
 'tables', (SELECT coalesce(json_agg(relname ORDER BY relname), '[]') FROM rel WHERE relkind IN ('r','p')),
 'columns', (SELECT coalesce(json_object_agg(r.relname || '.' || a.attname, json_build_object(
     'type', format_type(a.atttypid, a.atttypmod), 'not_null', a.attnotnull,
     'default', pg_get_expr(d.adbin, d.adrelid), 'identity', a.attidentity,
     'generated', a.attgenerated)), '{}')
   FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
   LEFT JOIN pg_attrdef d ON d.adrelid = r.oid AND d.adnum = a.attnum
   WHERE r.relkind IN ('r','p')),
 'constraints', (SELECT coalesce(json_object_agg(r.relname || '.' || c.conname, json_build_object(
     'table', r.relname, 'type', c.contype, 'def', pg_get_constraintdef(c.oid),
     'columns', (SELECT coalesce(json_agg(a.attname ORDER BY a.attname), '[]') FROM pg_attribute a
                 WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)),
     'references', c.confrelid::regclass::text, 'on_delete', c.confdeltype)), '{}')
   FROM pg_constraint c JOIN rel r ON r.oid = c.conrelid WHERE c.contype <> 'n'),
 'indexes', (SELECT coalesce(json_object_agg(i.relname, json_build_object(
     'table', t.relname, 'unique', x.indisunique, 'def', pg_get_indexdef(i.oid),
     'columns', (SELECT coalesce(json_agg(DISTINCT a.attname), '[]') FROM pg_depend d
                 JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
                 WHERE d.classid = 'pg_class'::regclass AND d.objid = i.oid AND d.refobjsubid > 0))), '{}')
   FROM pg_index x JOIN rel i ON i.oid = x.indexrelid JOIN rel t ON t.oid = x.indrelid),
 'triggers', (SELECT coalesce(json_object_agg(r.relname || '.' || g.tgname, pg_get_triggerdef(g.oid)), '{}')
   FROM pg_trigger g JOIN rel r ON r.oid = g.tgrelid WHERE NOT g.tgisinternal AND g.tgname NOT LIKE 'compat\_guard%'),
 'enums', (SELECT coalesce(json_object_agg(t.typname, (SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder)
     FROM pg_enum e WHERE e.enumtypid = t.oid)), '{}')
   FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typtype = 'e'),
 'views', (SELECT coalesce(json_object_agg(relname, pg_get_viewdef(oid)), '{}') FROM rel WHERE relkind IN ('v','m')),
 'sequences', (SELECT coalesce(json_agg(relname ORDER BY relname), '[]') FROM rel WHERE relkind = 'S'),
 'functions', (SELECT coalesce(json_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
     ORDER BY p.proname), '[]')
   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname NOT LIKE 'compat\_guard%')
);
"""

GUARD_SQL = r"""
CREATE TABLE compat_guard_columns (tbl text PRIMARY KEY, cols text[] NOT NULL);
CREATE TABLE compat_guard_hits (tbl text NOT NULL, op text NOT NULL);
CREATE FUNCTION compat_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keep text[]; before jsonb; after jsonb;
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_OP = 'DELETE' THEN
    INSERT INTO compat_guard_hits VALUES (TG_TABLE_NAME, lower(TG_OP));
    RETURN OLD;
  END IF;
  SELECT cols INTO keep FROM compat_guard_columns WHERE tbl = TG_TABLE_NAME;
  SELECT jsonb_object_agg(key, value) INTO before FROM jsonb_each(to_jsonb(OLD)) WHERE key = ANY(keep);
  SELECT jsonb_object_agg(key, value) INTO after FROM jsonb_each(to_jsonb(NEW)) WHERE key = ANY(keep);
  IF before IS DISTINCT FROM after THEN
    INSERT INTO compat_guard_hits VALUES (TG_TABLE_NAME, 'update');
  END IF;
  RETURN NEW;
END $$;
"""


class Postgres:
    """A disposable Postgres 18 container driven through psql."""

    def __init__(self, network=None, image='postgres:18-alpine'):
        self.name = 'sentori-schema-compat-' + uuid.uuid4().hex[:12]
        self.network = network
        args = ['docker', 'run', '-d', '--name', self.name, '--label', 'sentori.testsuite=' + self.name,
                '-e', 'POSTGRES_USER=sentori', '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_DB=sentori']
        if network:
            args += ['--network', network]
        subprocess.run(args + [image], check=True, stdout=subprocess.DEVNULL)
        for _ in range(240):
            ready = subprocess.run(['docker', 'exec', self.name, 'pg_isready', '-h', '127.0.0.1', '-U', 'sentori'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if ready.returncode == 0:
                return
            time.sleep(.25)
        raise AssertionError('Postgres did not become ready')

    def sql(self, query, database='sentori', single=False):
        args = ['docker', 'exec', '-i', self.name, 'psql', '-U', 'sentori', '-d', database,
                '-v', 'ON_ERROR_STOP=1', '-qtAX']
        if single:
            args.append('--single-transaction')
        result = subprocess.run(args, input=query, text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError(result.stderr.strip())
        return result.stdout.strip()

    def remove(self):
        subprocess.run(['docker', 'rm', '-fv', self.name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def snapshot(sql):
    return json.loads(sql(SNAPSHOT))


def install_guard(sql):
    """Record later UPDATE/DELETE/TRUNCATE of rows and columns that exist now.

    BEFORE triggers queue no events, so a migration may still ALTER a table
    it has just updated in the same transaction.
    """
    tables = json.loads(sql("SELECT coalesce(json_agg(c.relname), '[]') FROM pg_class c "
                            "JOIN pg_namespace n ON n.oid = c.relnamespace "
                            "WHERE n.nspname = 'public' AND c.relkind IN ('r','p') "
                            "AND c.relname <> ALL(ARRAY['_sqlx_migrations']);"))
    statements = [GUARD_SQL]
    for table in tables:
        statements.append(
            f"INSERT INTO compat_guard_columns SELECT '{table}', array_agg(attname::text) FROM pg_attribute "
            f"WHERE attrelid = 'public.{table}'::regclass AND attnum > 0 AND NOT attisdropped;"
            f'CREATE TRIGGER compat_guard_rows BEFORE UPDATE OR DELETE ON public."{table}" '
            'FOR EACH ROW EXECUTE FUNCTION compat_guard();'
            f'CREATE TRIGGER compat_guard_truncate BEFORE TRUNCATE ON public."{table}" '
            'FOR EACH STATEMENT EXECUTE FUNCTION compat_guard();')
    sql('\n'.join(statements))


def remove_guard(sql):
    """Return the recorded writes and remove every guard object."""
    hits = json.loads(sql("SELECT coalesce(json_agg(DISTINCT tbl || ' ' || op), '[]') FROM compat_guard_hits;"))
    # CASCADE removes the triggers wherever they are, also on renamed tables
    sql('DROP TABLE compat_guard_hits, compat_guard_columns; DROP FUNCTION compat_guard() CASCADE;')
    return ['data_changed ' + hit for hit in sorted(hits)]


def compare(before, after):
    """Findings for a change that the previous binary may not survive."""
    found = []
    old_tables = set(before['tables'])

    def existing_columns(table, columns):
        return table in old_tables and any(f'{table}.{c}' in before['columns'] for c in columns)

    for table in sorted(old_tables - set(after['tables'])):
        found.append('table_removed ' + table)
    for key, old in sorted(before['columns'].items()):
        new = after['columns'].get(key)
        if new is None:
            if key.split('.')[0] in after['tables']:
                found.append('column_removed ' + key)
            continue
        if new['type'] != old['type']:
            found.append('column_type_changed ' + key)
        if new['not_null'] and not old['not_null']:
            found.append('column_now_not_null ' + key)
        if old['default'] is not None and new['default'] is None:
            found.append('column_default_removed ' + key)
        if (new['identity'], new['generated']) != (old['identity'], old['generated']):
            found.append('column_generation_changed ' + key)
    for key, new in sorted(after['columns'].items()):
        table = key.split('.')[0]
        if key in before['columns'] or table not in old_tables:
            continue
        if new['not_null'] and new['default'] is None and not new['identity'] and not new['generated']:
            found.append('new_column_not_null_without_default ' + key)
    for key, old in sorted(before['constraints'].items()):
        new = after['constraints'].get(key)
        if new is None:
            if old['type'] != 'c' and old['table'] in after['tables']:
                found.append('constraint_removed ' + key)
        elif new['def'] != old['def']:
            found.append('constraint_changed ' + key)
    for key, new in sorted(after['constraints'].items()):
        if key in before['constraints']:
            continue
        if existing_columns(new['table'], new['columns']):
            found.append('constraint_added_on_existing_columns ' + key)
        elif new['type'] == 'f' and new['references'] in old_tables and new['on_delete'] in ('a', 'r'):
            found.append('foreign_key_blocks_existing_deletes ' + key)
    for name, old in sorted(before['indexes'].items()):
        new = after['indexes'].get(name)
        if old['unique'] and old['table'] in after['tables'] and (new is None or new['def'] != old['def']):
            found.append('unique_index_removed_or_changed ' + name)
    for name, new in sorted(after['indexes'].items()):
        if name not in before['indexes'] and new['unique'] and existing_columns(new['table'], new['columns']):
            found.append('unique_index_added_on_existing_columns ' + name)
    for key, definition in sorted(before['triggers'].items()):
        if after['triggers'].get(key) != definition and key.split('.')[0] in after['tables']:
            found.append('trigger_removed_or_changed ' + key)
    for key in sorted(set(after['triggers']) - set(before['triggers'])):
        if key.split('.')[0] in old_tables:
            found.append('trigger_added_on_existing_table ' + key)
    for name, labels in sorted(before['enums'].items()):
        kept = [label for label in after['enums'].get(name, []) if label in labels]
        if kept != labels:
            found.append('enum_labels_removed_or_reordered ' + name)
    for name, definition in sorted(before['views'].items()):
        if after['views'].get(name) != definition:
            found.append('view_removed_or_changed ' + name)
    for kind in ('sequences', 'functions'):
        for name in sorted(set(before[kind]) - set(after[kind])):
            found.append(kind[:-1] + '_removed ' + name)
    return found


WAIVER = re.compile(r'^--\s*expand-waiver:\s*(\S+\s+\S+)\s*(?:--\s*(.*))?$')


def waivers(text):
    """`{finding: reason}` declared by one migration's SQL text."""
    declared = {}
    for line in text.splitlines():
        match = WAIVER.match(line.strip())
        if match:
            declared[match[1]] = (match[2] or '').strip()
    return declared


def apply_waivers(found, declared, label):
    """Remaining findings after the migration's own waivers are applied."""
    left = [f for f in found if not declared.get(f)]
    left += [f'waiver_without_reason {label}: {w}' for w, reason in declared.items() if not reason]
    left += [f'waiver_unused {label}: {w}' for w in declared if w not in found]
    return left
