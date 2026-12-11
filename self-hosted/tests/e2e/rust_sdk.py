"""The Rust SDK's example service reporting to a real server: errors, 5xx, a panic, request summaries and heartbeat check-ins."""
import os
import signal
import subprocess
import urllib.error
import urllib.request
import uuid


def run(*, base, owner, sql, password, client, request):
    def call(path, method='GET', data=None, status=200):
        return request(owner, base, path, method, data, status)

    project = call('/admin/api/projects', 'POST', {'name': 'Rust services', 'platform': 'ios'}, 201)['id']
    path = '/admin/api/projects/' + project
    token = call(path + '/tokens', 'POST', {'name': 'Rust SDK', 'scope': 'ingest'}, 201)['token']

    def scalar(query):
        return sql(query.replace(':project', f"'{project}'"))

    beat = str(uuid.uuid4())
    call(path + '/monitors/commands', 'POST', dict(
        commandId=str(uuid.uuid4()), id=beat, expectedVersion=0, action='save',
        configuration=dict(name='orders-api alive', kind='heartbeat', intervalSeconds=60, failureThreshold=1,
                           enabled=True, heartbeatGraceSeconds=30)))

    env = {**os.environ, 'SENTORI_HEARTBEAT_MONITOR': beat, 'SENTORI_INGEST_URL': base, 'SENTORI_TOKEN': token, 'SENTORI_SERVICE': 'orders-api',
           'SENTORI_RELEASE': '2.0.0', 'SENTORI_ENVIRONMENT': 'staging', 'SENTORI_INSTANCE': 'e2e-1',
           'ADDR': '127.0.0.1:0', 'RUST_LOG': 'warn'}
    service = subprocess.Popen([os.environ['SENTORI_RUST_EXAMPLE']], env=env, stdout=subprocess.PIPE, text=True)
    try:
        line = service.stdout.readline()
        assert line.startswith('listening on '), line
        origin = 'http://' + line.split()[-1]

        def get(route):
            try:
                return urllib.request.urlopen(origin + route, timeout=10).status
            except urllib.error.HTTPError as error:
                return error.code
            except (urllib.error.URLError, ConnectionError):
                return None  # the panicking handler drops the connection

        assert [get('/items/1'), get('/items/2'), get('/fail'), get('/upstream')] == [200, 200, 500, 502]
        assert get('/panic') in (None, 500)
        service.send_signal(signal.SIGINT)
        assert service.wait(timeout=30) == 0
    finally:
        if service.poll() is None:
            service.kill()
            service.wait()

    apps = {(a['platform'], a['identifier']) for a in call(path + '/apps')['apps']}
    assert apps == {('server', 'orders-api')}, apps
    assert scalar("SELECT count(*) FROM events WHERE project_id=:project AND (release<>'2.0.0' OR environment<>'staging')") == '0'
    assert scalar("SELECT count(*) FROM events WHERE project_id=:project AND payload #>> '{service,instance}' <> 'e2e-1'") == '0'

    # The logged error carries its request; its 500 is not reported a second time.
    logged = scalar("SELECT payload #>> '{error,message}' || '|' || (payload #>> '{request,route}') FROM events "
                    "WHERE project_id=:project AND payload #>> '{error,type}' = 'NotFound'")
    assert logged == 'loading the item failed: item 404 is not in the catalog|/fail', logged
    titles = scalar("SELECT string_agg(group_title, ',' ORDER BY group_title) FROM issues "
                    "WHERE project_id=:project AND kind='error'")
    assert titles.split(',') == sorted(['GET /upstream 502', 'NotFound', 'panic']), titles

    panic = scalar("SELECT payload #>> '{error,message}' FROM events WHERE project_id=:project AND payload #>> '{error,type}'='panic'")
    assert 'index out of bounds' in panic, panic
    in_app = scalar("SELECT count(*) FROM events, jsonb_array_elements(payload #> '{error,stack}') f "
                    "WHERE project_id=:project AND payload #>> '{error,type}'='panic' AND f->>'inApp'='true' "
                    "AND f->>'function' LIKE 'service::%'")
    assert int(in_app) >= 1, in_app

    routes = {(r['service'], r['method'], r['route']): r for r in call(path + '/instruments?hours=24')['routes']}
    items = routes[('orders-api', 'GET', '/items/{id}')]
    assert (items['requests'], items['errors5xx']) == (2, 0), items
    assert routes[('orders-api', 'GET', '/upstream')]['errors5xx'] == 1, routes
    # the service checked in once right after start; a check-in pushes the deadline past the window
    assert scalar(f"SELECT count(*) FROM monitor_checkins WHERE monitor_id='{beat}'") == '1'
    assert scalar(f"SELECT last_checkin_at IS NOT NULL AND heartbeat_due_at > now() + interval '60 seconds' "
                  f"FROM monitors WHERE id='{beat}'") == 't'
    print('PASS rust sdk: errors with their request, one 5xx issue per route, panic with in-app frames, request summaries per route, heartbeat check-in at start', flush=True)
