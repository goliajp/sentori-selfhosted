#!/usr/bin/env python3
"""Each additive-only rule must refuse its injected migration on a real Postgres."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import schema_compat  # noqa: E402

BASE = """
CREATE TYPE level AS ENUM ('low', 'high');
CREATE TABLE accounts (id int PRIMARY KEY, email text NOT NULL, role text NOT NULL DEFAULT 'member',
                       note text, level level, CONSTRAINT accounts_role_check CHECK (role IN ('owner', 'member')));
CREATE UNIQUE INDEX accounts_email_idx ON accounts (email);
CREATE INDEX accounts_note_idx ON accounts (note);
CREATE TABLE items (id int PRIMARY KEY, account_id int NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, name text);
CREATE VIEW owners AS SELECT id, email FROM accounts WHERE role = 'owner';
CREATE FUNCTION lower_email(text) RETURNS text LANGUAGE sql AS 'SELECT lower($1)';
INSERT INTO accounts VALUES (1, 'a@example.test', 'owner', 'x', 'low'), (2, 'b@example.test', 'member', NULL, 'high');
INSERT INTO items VALUES (1, 1, 'first');
"""

REFUSED = {
    'table_removed items': 'DROP TABLE items;',
    'column_removed accounts.note': 'ALTER TABLE accounts DROP COLUMN note;',
    'table_removed accounts': 'ALTER TABLE accounts RENAME TO people;',
    'column_type_changed accounts.note': 'ALTER TABLE accounts ALTER COLUMN note TYPE varchar(40);',
    'column_now_not_null items.name': 'ALTER TABLE items ALTER COLUMN name SET NOT NULL;',
    'column_default_removed accounts.role': 'ALTER TABLE accounts ALTER COLUMN role DROP DEFAULT;',
    'new_column_not_null_without_default items.kind':
        'ALTER TABLE items ADD COLUMN kind text NOT NULL DEFAULT \'a\'; ALTER TABLE items ALTER COLUMN kind DROP DEFAULT;',
    'constraint_added_on_existing_columns accounts.accounts_note_check':
        'ALTER TABLE accounts ADD CONSTRAINT accounts_note_check CHECK (note <> \'\');',
    'constraint_changed accounts.accounts_role_check':
        'ALTER TABLE accounts DROP CONSTRAINT accounts_role_check;'
        'ALTER TABLE accounts ADD CONSTRAINT accounts_role_check CHECK (role IN (\'owner\', \'member\', \'guest\'));',
    'constraint_added_on_existing_columns items.items_name_key': 'ALTER TABLE items ADD CONSTRAINT items_name_key UNIQUE (name);',
    'unique_index_added_on_existing_columns accounts_note_key': 'CREATE UNIQUE INDEX accounts_note_key ON accounts (lower(note));',
    'unique_index_removed_or_changed accounts_email_idx': 'DROP INDEX accounts_email_idx;',
    'foreign_key_blocks_existing_deletes notes.notes_account_id_fkey':
        'CREATE TABLE notes (id int PRIMARY KEY, account_id int REFERENCES accounts(id));',
    'trigger_added_on_existing_table accounts.accounts_touch':
        'CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$;'
        'CREATE TRIGGER accounts_touch BEFORE UPDATE ON accounts FOR EACH ROW EXECUTE FUNCTION touch();',
    'data_changed accounts update': "UPDATE accounts SET role = 'member' WHERE id = 1;",
    'data_changed items delete': 'DELETE FROM items;',
    'data_changed items truncate': 'TRUNCATE items;',
    'enum_labels_removed_or_reordered level':
        "ALTER TYPE level RENAME VALUE 'high' TO 'top';",
    'view_removed_or_changed owners': 'DROP VIEW owners;',
    'function_removed lower_email(text)': 'DROP FUNCTION lower_email(text);',
}

ACCEPTED = {
    'new table with a cascading key': 'CREATE TABLE tags (id int PRIMARY KEY, account_id int REFERENCES accounts(id) ON DELETE CASCADE);',
    'nullable column, then backfill it and constrain it':
        "ALTER TABLE accounts ADD COLUMN locale text; UPDATE accounts SET locale = 'ja';"
        "ALTER TABLE accounts ADD CONSTRAINT accounts_locale_check CHECK (locale <> '');",
    'not null column with a default': "ALTER TABLE items ADD COLUMN kind text NOT NULL DEFAULT 'a';",
    'plain index on an existing column': 'CREATE INDEX items_name_idx ON items (name);',
    'new enum label': "ALTER TYPE level ADD VALUE 'mid' BEFORE 'high';",
    'loosen not null': 'ALTER TABLE accounts ALTER COLUMN email DROP NOT NULL;',
    'drop a check constraint': 'ALTER TABLE accounts DROP CONSTRAINT accounts_role_check;',
}


def findings(db, database, migration):
    sql = lambda query: db.sql(query, database)  # noqa: E731
    db.sql(f'DROP DATABASE IF EXISTS {database}; CREATE DATABASE {database};'.replace('; ', ';\n'))
    sql(BASE)
    before = schema_compat.snapshot(sql)
    schema_compat.install_guard(sql)
    db.sql(migration, database, single=True)
    found = schema_compat.remove_guard(sql)
    return found + schema_compat.compare(before, schema_compat.snapshot(sql))


def main():
    db = schema_compat.Postgres()
    failures = []
    try:
        for index, (expected, migration) in enumerate(REFUSED.items()):
            found = findings(db, f'refused_{index}', migration)
            ok = expected in found
            failures += [] if ok else [f'not refused: {expected}: {found}']
            print(('PASS refused ' if ok else 'FAIL ') + expected, flush=True)
        for index, (label, migration) in enumerate(ACCEPTED.items()):
            found = findings(db, f'accepted_{index}', migration)
            failures += [f'refused a compatible change: {label}: {found}'] if found else []
            print(('FAIL ' if found else 'PASS accepted ') + label, flush=True)

        reason = '-- expand-waiver: column_removed accounts.note -- nothing reads it'
        left = schema_compat.apply_waivers(['column_removed accounts.note'], schema_compat.waivers(reason), 'w')
        assert left == [], left
        bare = schema_compat.waivers('-- expand-waiver: column_removed accounts.note')
        assert schema_compat.apply_waivers(['column_removed accounts.note'], bare, 'w') == [
            'column_removed accounts.note', 'waiver_without_reason w: column_removed accounts.note']
        unused = schema_compat.waivers('-- expand-waiver: table_removed items -- gone')
        assert schema_compat.apply_waivers([], unused, 'w') == ['waiver_unused w: table_removed items']
        print('PASS waivers need a reason and a matching finding', flush=True)

        # The published support-account migration loosened a CHECK by dropping
        # and re-adding it and added a partial unique index on users.role.
        # Both are compatible only by reasoning, so the gate asks for waivers.
        root = pathlib.Path(__file__).resolve().parents[3] / 'core/migrations'
        support = root / '0042_expand_support_account.sql'
        db.sql('CREATE DATABASE support_account;')
        sql = lambda query: db.sql(query, 'support_account')  # noqa: E731
        for path in sorted(root.glob('*.sql')):
            if path.name < support.name:
                db.sql(path.read_text(), 'support_account', single=True)
        before = schema_compat.snapshot(sql)
        db.sql(support.read_text(), 'support_account', single=True)
        found = schema_compat.compare(before, schema_compat.snapshot(sql))
        expected = {'constraint_changed users.users_role_check',
                    'unique_index_added_on_existing_columns users_single_support_idx'}
        assert set(found) == expected, found
        print('PASS 0042_expand_support_account needs two waivers: ' + ', '.join(sorted(found)), flush=True)
    finally:
        db.remove()
    for failure in failures:
        print('FAIL ' + failure)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
