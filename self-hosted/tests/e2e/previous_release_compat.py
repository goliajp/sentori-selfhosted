#!/usr/bin/env python3
"""Run the previous release's image on a database the candidate has migrated.

1. The previous image creates an owner, a member, a project, an ingest key and
   an event on an empty database.
2. The candidate migrates it with `migrate`. Rows and columns that existed
   before must not be rewritten, and the schema must only grow
   (schema_compat.py), unless a migration waives a finding.
3. The candidate serves: the member enables two-step verification and an event
   is ingested with the old key.
4. The previous image serves again. With only expand migrations it must be
   ready, refuse the member's password alone, accept it with a code, ingest
   with the old key and read the candidate's event. With a contract migration
   it must refuse to serve, and the pair is recorded as not rolling back
   automatically; a patch release with one fails. A finding that the
   migration does not waive fails the gate whatever the previous image does.
5. The candidate serves again and reads the event written in step 4.
"""
import argparse
import base64
import datetime
import hashlib
import hmac
import http.cookiejar
import json
import pathlib
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import schema_compat  # noqa: E402

OWNER = 'owner@example.test'
MEMBER = 'member@example.test'


def totp(secret, step):
    key = base64.b32decode(secret + '=' * (-len(secret) % 8))
    digest = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0f
    value = struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7fffffff
    return f'{value % 1_000_000:06d}'


def docker(*arguments, check=True):
    result = subprocess.run(['docker', *arguments], text=True, capture_output=True)
    if check and result.returncode:
        raise RuntimeError(f'docker {arguments[0]}: {result.stderr.strip()}')
    return result


class Compat:
    def __init__(self, args):
        self.args = args
        self.prefix = 'sentori-compat-' + uuid.uuid4().hex[:12]
        self.volume = self.prefix + '-data'
        self.password = 'compat-' + uuid.uuid4().hex
        self.app = None
        self.base = None
        self.steps = []
        docker('network', 'create', '--label', 'sentori.testsuite=' + self.prefix, self.prefix)
        docker('volume', 'create', '--label', 'sentori.testsuite=' + self.prefix, self.volume)
        self.db = schema_compat.Postgres(network=self.prefix)

    def env(self):
        values = {'DATABASE_URL': f'postgres://sentori:test@{self.db.name}/sentori',
                  'SENTORI_OWNER_EMAIL': OWNER, 'SENTORI_OWNER_PASSWORD': self.password,
                  'SENTORI_BASE_URL': 'http://localhost:8080', 'SENTORI_MASTER_KEY': '75' * 32,
                  'SENTORI_ATTACHMENT_STORE': 'fs:/data/blobs', 'SENTORI_BACKUP_DIR': '/data/backups'}
        return [item for key, value in values.items() for item in ('-e', f'{key}={value}')]

    def sql(self, query):
        return self.db.sql(query)

    def start(self, image, *command):
        self.stop()
        self.app = self.prefix + '-app-' + uuid.uuid4().hex[:6]
        docker('run', '-d', '--name', self.app, '--network', self.prefix, '-p', '127.0.0.1::8080',
               '--label', 'sentori.testsuite=' + self.prefix, '-v', self.volume + ':/data',
               *self.env(), image, *command)
        self.base = 'http://127.0.0.1:' + docker('port', self.app, '8080/tcp').stdout.strip().rsplit(':', 1)[1]

    def ready(self, seconds=90):
        """`/readyz` status once the server answers, or None if it exited first."""
        deadline = time.time() + seconds
        while time.time() < deadline:
            state = json.loads(docker('inspect', self.app).stdout)[0]['State']
            if not state['Running']:
                return None
            try:
                with urllib.request.urlopen(self.base + '/readyz', timeout=5) as response:
                    return response.status
            except urllib.error.HTTPError as error:
                if error.code == 503:
                    return 503
            except OSError:
                pass
            time.sleep(.5)
        raise AssertionError('server neither became ready nor exited')

    def logs(self):
        result = docker('logs', '--tail', '200', self.app, check=False)
        return (result.stdout + result.stderr)[-32768:]

    def stop(self):
        if self.app:
            docker('stop', '-t', '20', self.app, check=False)
            docker('rm', '-fv', self.app, check=False)
            self.app = None

    def client(self):
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(self, http, path, method='GET', data=None, status=200, token=None):
        headers = {'Content-Type': 'application/json'} if data is not None else {}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        request = urllib.request.Request(self.base + path, method=method, headers=headers,
                                         data=None if data is None else json.dumps(data).encode())
        try:
            response = http.open(request, timeout=30)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            body = response.read()
            assert response.status == status, (method, path, response.status, status, body[:500])
            return json.loads(body) if body and response.headers.get_content_type() == 'application/json' else body

    def login(self, email, secret=None):
        http = self.client()
        reply = self.call(http, '/auth/login', 'POST', {'email': email, 'password': self.password})
        if secret is None:
            assert not reply.get('mfaRequired'), reply
            return http
        assert reply.get('mfaRequired') is True, 'password alone must not open a session'
        self.call(http, '/auth/me', status=401)
        self.sql(f"UPDATE users SET mfa_last_step = NULL WHERE email='{email}';")
        self.call(http, '/auth/login/mfa', 'POST', {'challenge': reply['challenge'],
                                                    'code': totp(secret, int(time.time()) // 30)})
        return http

    def ingest(self, token, label):
        event = str(uuid.uuid4())
        body = {'id': event, 'kind': 'error', 'platform': 'javascript', 'release': 'compat@1',
                'occurredAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                'payload': {'error': {'type': 'Compat', 'message': label}}}
        self.call(urllib.request.build_opener(), '/v1/events', 'POST', body, 202, token)
        for _ in range(60):
            if self.sql(f"SELECT count(*) FROM events WHERE id='{event}';") == '1':
                return event
            time.sleep(.5)
        raise AssertionError('event was accepted but not stored: ' + label)

    def serve(self, image, version, command=()):
        self.start(image, *command)
        assert self.ready() == 200, self.logs()
        health = self.call(self.client(), '/healthz')
        assert health['version'] == version, health

    def migrations(self):
        rows = self.sql("SELECT coalesce(json_agg(json_build_array(version, description) ORDER BY version), '[]') "
                        "FROM _sqlx_migrations WHERE success;")
        return [tuple(row) for row in json.loads(rows)]

    def remove(self):
        self.stop()
        self.db.remove()
        docker('volume', 'rm', self.volume, check=False)
        docker('network', 'rm', self.prefix, check=False)


def run(args, gate):
    gate.serve(args.previous_image, args.previous_version)
    owner = gate.login(OWNER)
    instance = gate.call(owner, '/admin/api/instance')
    gate.call(owner, '/admin/api/instance/check', 'POST', {})
    gate.call(owner, '/admin/api/instance/initialize', 'POST', {'expectedVersion': instance['version']})
    gate.call(owner, '/admin/api/users', 'POST', {'email': MEMBER, 'password': gate.password}, 201)
    project = gate.call(owner, '/admin/api/projects', 'POST', {'name': 'Compatibility'}, 201)['id']
    token = gate.call(owner, f'/admin/api/projects/{project}/tokens', 'POST',
                      {'name': 'compat ingest', 'scope': 'ingest'}, 201)['token']
    first = gate.ingest(token, 'written by the previous release')
    previous_ledger = gate.migrations()
    gate.steps.append('previous release populated an empty database')

    gate.stop()
    before = schema_compat.snapshot(gate.sql)
    schema_compat.install_guard(gate.sql)
    docker('run', '--rm', '--network', gate.prefix, '-v', gate.volume + ':/data', *gate.env(),
           args.candidate_image, 'migrate')
    found = schema_compat.remove_guard(gate.sql)
    found += schema_compat.compare(before, schema_compat.snapshot(gate.sql))
    added = [row for row in gate.migrations() if row not in previous_ledger]
    contract = [d for _, d in added if not d.startswith(('expand ', 'expand_'))]
    declared = {}
    for number, _ in added:
        for path in args.migrations.glob(f'{number:04d}_*.sql'):
            declared.update(schema_compat.waivers(path.read_text()))
    left = schema_compat.apply_waivers(found, declared, 'new migrations')
    gate.steps.append(f'candidate migrated: {len(added)} new migrations, {len(found)} findings, {len(left)} not waived')

    gate.serve(args.candidate_image, args.expected_version, ['serve'])
    member = gate.login(MEMBER)
    secret = gate.call(member, '/auth/mfa/setup', 'POST', {'password': gate.password})['secret']
    gate.call(member, '/auth/mfa/enable', 'POST', {'code': totp(secret, int(time.time()) // 30)})
    second = gate.ingest(token, 'written by the candidate')
    gate.steps.append('candidate served: two-step verification enabled, event ingested with the old key')

    gate.start(args.previous_image, 'serve')
    status = gate.ready()
    rolls_back = not contract
    if rolls_back:
        assert status == 200, ('previous release cannot serve after expand-only migrations', status, gate.logs())
        assert gate.call(gate.client(), '/healthz')['version'] == args.previous_version
        owner = gate.login(OWNER)
        gate.login(MEMBER, secret)
        third = gate.ingest(token, 'written by the previous release after the upgrade')
        gate.call(owner, f'/admin/api/events/{second}')
        gate.call(owner, f'/admin/api/events/{first}')
        gate.steps.append('previous release served the upgraded database: login, two-step, ingest, reads')
    else:
        logs = gate.logs()
        assert status != 200, 'previous release served a database past a contract migration'
        gate.steps.append('previous release refused the upgraded database after a contract migration')
        third = None

    gate.serve(args.candidate_image, args.expected_version, ['serve'])
    owner = gate.login(OWNER)
    gate.call(owner, f'/admin/api/events/{third or second}')
    gate.steps.append('candidate served again and read the latest event')
    return {'auto_rollback': rolls_back and not left, 'new_migrations': [d for _, d in added], 'contract': contract,
            'findings': found, 'unwaived_findings': left,
            'previous_refusal_logs': None if rolls_back else logs[-4000:]}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous-image', required=True)
    parser.add_argument('--previous-version', required=True)
    parser.add_argument('--candidate-image', required=True)
    parser.add_argument('--expected-version', required=True)
    parser.add_argument('--migrations', type=pathlib.Path,
                        default=pathlib.Path(__file__).resolve().parents[3] / 'core/migrations')
    parser.add_argument('--output', required=True, type=pathlib.Path)
    args = parser.parse_args(argv)
    if args.output.exists():
        parser.error('refusing to overwrite existing evidence')
    ids = {name: json.loads(docker('image', 'inspect', getattr(args, name)).stdout)[0]['Id']
           for name in ('previous_image', 'candidate_image')}
    gate = Compat(args)
    report = {'schema_version': 1, 'previous_version': args.previous_version, 'candidate_version': args.expected_version,
              'previous_image': ids['previous_image'], 'candidate_image': ids['candidate_image']}
    try:
        report.update(run(args, gate))
        patch = args.previous_version.split('.')[:2] == args.expected_version.split('.')[:2]
        broken = report['unwaived_findings'] or (patch and report['contract'])
        report['status'] = 'failed' if broken else 'passed'
    except BaseException as error:
        report.update(status='failed', reason=repr(error), logs=gate.logs() if gate.app else None)
        raise
    finally:
        report['steps'] = gate.steps
        gate.remove()
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open('x') as stream:
            json.dump(report, stream, indent=2)
    print(f"{report['status'].upper()} {args.previous_version} on the {args.expected_version} database: "
          f"auto_rollback={report['auto_rollback']}; " + '; '.join(gate.steps), flush=True)
    return 0 if report['status'] == 'passed' else 1


if __name__ == '__main__':
    sys.exit(main())
