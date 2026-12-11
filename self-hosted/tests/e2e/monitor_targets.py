"""Monitors reaching operator-listed private services, and heartbeat monitors fed by check-ins."""
import json
import pathlib
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid

NEEDS_RUNTIME = True

FIXTURE = r'''
import http.server
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  if self.path=='/not-ready':
   self.send_response(503);self.end_headers()
   self.wfile.write(b'{"status":"fail","checks":{"postgres":{"status":"down"},"queue":"ok"}}');return
  self.send_response(200);self.end_headers();self.wfile.write(b'{"status":"ok"}')
 def log_message(self,*args):pass
http.server.ThreadingHTTPServer(('0.0.0.0',8080),Handler).serve_forever()
'''


def run(*, base, owner, sql, password, client, request, restart, login, runtime):
    def docker(*args):
        return subprocess.check_output(['docker', *args], text=True).strip()

    def wait(test, seconds=30):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            result = test()
            if result:
                return result
            time.sleep(.2)
        raise AssertionError('monitor condition timed out')

    third = int(uuid.uuid4().hex[:2], 16) % 200 + 20
    subnet = f'10.{third}.{int(uuid.uuid4().hex[:2], 16)}.0/24'
    restart('fresh', extra_env={'SENTORI_MONITOR_PRIVATE_TARGETS': subnet.rsplit('.', 1)[0] + '.0/25,svc-private'})
    app, base = runtime()
    session = login()

    def call(path, method='GET', data=None, status=200):
        return request(session, base, path, method, data, status)

    project = call('/admin/api/projects', 'POST', {'name': 'Private services'}, 201)['id']
    other = call('/admin/api/projects', 'POST', {'name': 'Elsewhere'}, 201)['id']
    path = f'/admin/api/projects/{project}/monitors'

    def command(id, configuration, version=0, action='save', status=200):
        body = dict(commandId=str(uuid.uuid4()), id=id, expectedVersion=version, configuration=configuration, action=action)
        return call(path + '/commands', 'POST', body, status)

    def monitor(id):
        return next(m for m in call(path)['monitors'] if m['id'] == id)

    http = dict(name='Private API', url='http://svc-private:8080/readyz', intervalSeconds=60, timeoutSeconds=3,
                expectedStatus=200, failureThreshold=1, enabled=True)
    network = 'sentori-private-' + uuid.uuid4().hex[:12]
    fixture = network + '-svc'
    with tempfile.TemporaryDirectory(prefix=network) as directory:
        root = pathlib.Path(directory)
        (root / 'server.py').write_text(FIXTURE)
        docker('network', 'create', '--internal', '--subnet', subnet, network)
        try:
            docker('network', 'connect', network, app)
            docker('run', '-d', '--name', fixture, '--network', network, '--network-alias', 'svc-private',
                   '-v', str(root) + ':/fixture', 'python:3.13-alpine', 'python', '/fixture/server.py')
            address = docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', fixture)
            wait(lambda: subprocess.run(['docker', 'exec', fixture, 'python', '-c',
                                         "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/').read()"],
                                        capture_output=True).returncode == 0)
            by_name = str(uuid.uuid4())
            command(by_name, http)
            wait(lambda: monitor(by_name)['status'] == 'operational')
            not_ready = str(uuid.uuid4())
            command(not_ready, dict(http, name='Not ready', url='http://svc-private:8080/not-ready'))
            wait(lambda: monitor(not_ready)['status'] == 'down')
            assert monitor(not_ready)['samples'][-1]['error'] == 'dependency:postgres', monitor(not_ready)['samples']
            print('PASS a listed hostname on a private network and a non-standard port is monitored; a failing readiness body names the dependency', flush=True)
            # the CIDR covers only the lower half of the subnet
            last = int(address.rsplit('.', 1)[1])
            if last < 128:
                by_ip = str(uuid.uuid4())
                command(by_ip, dict(http, name='By address', url=f'http://{address}:8080/'))
                wait(lambda: monitor(by_ip)['status'] == 'operational')
            outside = subnet.rsplit('.', 1)[0] + '.200'
            for url in ['http://169.254.169.254/latest/meta-data', 'http://other-private:8080/', f'http://{outside}:8080/',
                        'http://127.0.0.1:8080/', 'http://u:p@svc-private:8080/']:
                command(str(uuid.uuid4()), dict(http, url=url), status=400)
            print('PASS metadata, unlisted names and addresses outside the listed CIDR stay blocked', flush=True)
        finally:
            subprocess.run(['docker', 'rm', '-f', fixture], capture_output=True)
            subprocess.run(['docker', 'network', 'disconnect', network, app], capture_output=True)
            subprocess.run(['docker', 'network', 'rm', network], capture_output=True)

    token = call(f'/admin/api/projects/{project}/tokens', 'POST', {'name': 'Jobs', 'scope': 'ingest'}, 201)['token']
    foreign = call(f'/admin/api/projects/{other}/tokens', 'POST', {'name': 'Other', 'scope': 'ingest'}, 201)['token']

    def checkin(id, bearer=token):
        req = urllib.request.Request(base + f'/v1/heartbeat/{id}', data=b'', method='POST',
                                     headers={'Authorization': 'Bearer ' + bearer})
        try:
            with urllib.request.urlopen(req) as response:
                return response.status
        except urllib.error.HTTPError as error:
            return error.code

    def checkins(id):
        return int(sql(f"SELECT count(*) FROM monitor_checkins WHERE monitor_id='{id}';"))

    beat = str(uuid.uuid4())
    command(beat, dict(name='Nightly backup', kind='heartbeat', intervalSeconds=60, failureThreshold=1,
                       enabled=True, heartbeatGraceSeconds=30))
    assert sql(f"SELECT next_check_at='infinity' AND heartbeat_due_at>now()+interval '80 seconds' FROM monitors WHERE id='{beat}';") == 't'
    assert monitor(beat)['status'] == 'unknown' and monitor(beat)['kind'] == 'heartbeat'
    for bad in [dict(name='x', kind='heartbeat', url='http://example.com/', intervalSeconds=60, failureThreshold=1, enabled=True),
                dict(name='x', kind='heartbeat', intervalSeconds=60, failureThreshold=1, enabled=True, heartbeatGraceSeconds=-1),
                dict(http, heartbeatGraceSeconds=10)]:
        command(str(uuid.uuid4()), bad, status=400)
    assert checkin(beat) == 202
    assert monitor(beat)['status'] == 'operational'
    assert checkin(beat) == 202 and checkins(beat) == 1
    assert checkin(beat, foreign) == 404 and checkin(str(uuid.uuid4())) == 404 and checkin(beat, 'st_pk_nope') == 401
    command(beat, None, version=1, action='check', status=409)
    print('PASS check-ins are accepted only for the token project, deduplicated, and never probed', flush=True)

    # skip the 90-second wait: the deadline passes now
    sql(f"UPDATE monitors SET heartbeat_due_at=now() WHERE id='{beat}';")
    wait(lambda: monitor(beat)['status'] == 'down')
    assert monitor(beat)['samples'][-1]['error'] == 'missed_heartbeat'

    def issues():
        return sql(f"SELECT string_agg(status||'|'||group_title||'|'||message_sample, ';') FROM issues WHERE project_id='{project}' AND message_sample LIKE 'Nightly backup%';")
    wait(lambda: issues() == 'open|MonitorDown|Nightly backup is down: missed_heartbeat')
    apps = {(a['platform'], a['identifier']) for a in call(f'/admin/api/projects/{project}/apps')['apps']}
    assert ('server', 'sentori-monitors') in apps, apps
    assert sql(f"SELECT next_check_at='infinity' AND heartbeat_due_at>now()+interval '50 seconds' FROM monitors WHERE id='{beat}';") == 't'
    sql(f"UPDATE monitors SET last_checkin_at=now()-interval '1 minute' WHERE id='{beat}';")
    assert checkin(beat) == 202
    assert monitor(beat)['status'] == 'operational'
    events = call(f'{path}/{beat}/history')['events']
    assert [e['kind'] for e in events] == ['monitor.recovered', 'monitor.down'], events
    assert issues().startswith('resolved|MonitorDown|'), issues()
    sql(f"UPDATE monitors SET heartbeat_due_at=now() WHERE id='{beat}';")
    wait(lambda: issues().startswith('open|'))
    reopened = sql(f"SELECT count(*)||'|'||bool_and(regressed_at IS NOT NULL) FROM issues WHERE project_id='{project}' AND message_sample LIKE 'Nightly backup%';")
    rows = sql(f"SELECT string_agg(id||' '||status||' '||fingerprint||' '||COALESCE(regressed_at::text,'-')||' '||COALESCE(resolved_at::text,'-')||' '||event_count, '; ') FROM issues WHERE project_id='{project}';")
    assert reopened == '1|true', (reopened, rows)
    print('PASS a missed window opens an incident and an issue; the next check-in recovers and resolves it; the next outage reopens it', flush=True)
