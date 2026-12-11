"""Server-side services reporting through the `server` platform, over real ingest."""
import datetime
import json
import urllib.error
import urllib.request
import uuid


def run(*, base, owner, sql, password, client, request):
    def call(path, method='GET', data=None, status=200):
        return request(owner, base, path, method, data, status)

    project = call('/admin/api/projects', 'POST', {'name': 'Backend services', 'platform': 'ios'}, 201)['id']
    path = '/admin/api/projects/' + project
    token = call(path + '/tokens', 'POST', {'name': 'Services', 'scope': 'ingest'}, 201)['token']
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()

    def post(route, data, status):
        req = urllib.request.Request(base + route, data=json.dumps(data).encode(),
                                     headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        try:
            response = urllib.request.urlopen(req, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        result = json.load(response)
        assert response.code == status, (route, response.code, result)
        return result

    def event(service, payload, kind='error', **extra):
        body = {'id': str(uuid.uuid4()), 'kind': kind, 'occurredAt': now, 'platform': 'server',
                'release': '1.4.0', 'environment': 'production', 'payload': dict(payload), **extra}
        if service is not None:
            body['payload']['service'] = {'name': service, 'instance': 'host-1'}
        return body

    def scalar(query):
        return sql(query.replace(':project', f"'{project}'"))

    stack = {'error': {'type': 'DbError', 'message': 'pool timed out', 'stack': [
        {'file': 'src/db.rs', 'function': 'acquire', 'line': 40, 'inApp': True},
        {'file': 'tokio/src/runtime.rs', 'function': 'block_on', 'line': 9, 'inApp': False}]},
        'runtime': {'name': 'rust', 'version': '1.100.1'}}

    # A server event must name its service, at ingest and in the validator.
    refused = post('/v1/events', event(None, stack), 400)
    assert refused['error'] == 'invalid_payload' and 'service.name' in refused['detail'], refused
    post('/v1/events', event('  ', stack), 400)
    checked = post('/v1/events/validate', event(None, stack), 400)
    assert checked['field'] == 'payload.service.name', checked
    assert post('/v1/events/validate', event('madpush', stack), 200)['parsed']['platform'] == 'server'
    assert scalar("SELECT count(*) FROM events WHERE project_id=:project") == '0'

    # Each service is one app; two services never share an issue.
    post('/v1/events', event('madpush', stack), 202)
    post('/v1/events', event('madpush', stack), 202)
    post('/v1/events', event('insight-push', stack), 202)
    apps = {(a['platform'], a['identifier']) for a in call(path + '/apps')['apps']}
    assert apps == {('server', 'madpush'), ('server', 'insight-push')}, apps
    assert scalar("SELECT count(DISTINCT issue_id) FROM events WHERE project_id=:project AND platform='server'") == '2'
    assert scalar("SELECT count(*) FROM events e JOIN apps a ON a.id=e.app_id WHERE e.project_id=:project AND a.identifier='madpush'") == '2'

    # A 5xx answer groups per failing route, whatever its message says.
    def failure(message, route, status):
        return event('madpush', {'error': {'type': 'Http5xx', 'message': message},
                                 'request': {'method': 'POST', 'route': route, 'status': status, 'durationMs': 31, 'requestId': str(uuid.uuid4())}})
    post('/v1/events', failure('upstream reset after 1200ms', '/v1/push/{id}', 502), 202)
    post('/v1/events', failure('upstream reset after 3400ms', '/v1/push/{id}', 502), 202)
    post('/v1/events', failure('upstream reset', '/v1/devices', 502), 202)
    titles = scalar("SELECT string_agg(group_title || '=' || event_count, ',' ORDER BY group_title) FROM issues WHERE project_id=:project AND group_title LIKE 'POST %'")
    assert titles == 'POST /v1/devices 502=1,POST /v1/push/{id} 502=2', titles

    # Per-route request summaries are ordinary traces.
    summary = {'data': {'method': 'GET', 'route': '/v1/devices', 'count': 120, 'errors5xx': 0, 'p50Ms': 4, 'p95Ms': 18, 'maxMs': 40}}
    post('/v1/events', event('madpush', summary, kind='trace', name='http.server'), 202)
    post('/v1/events', event('insight-push', summary, kind='trace', name='http.server'), 202)
    assert scalar("SELECT count(*) FROM issues WHERE project_id=:project AND kind='trace' AND group_title='http.server'") == '2'
    slower = {'data': {**summary['data'], 'count': 30, 'errors5xx': 2, 'p95Ms': 250, 'maxMs': 900}}
    post('/v1/events', event('madpush', slower, kind='trace', name='http.server'), 202)
    routes = {(r['service'], r['method'], r['route']): r for r in call(path + '/instruments?hours=24')['routes']}
    assert set(routes) == {('madpush', 'GET', '/v1/devices'), ('insight-push', 'GET', '/v1/devices')}, routes
    madpush = routes[('madpush', 'GET', '/v1/devices')]
    assert (madpush['requests'], madpush['errors5xx'], madpush['worstP95Ms'], madpush['maxMs'], madpush['minutes']) == (150, 2, 250, 900, 2), madpush
    assert [r['service'] for r in call(path + '/instruments?hours=24&q=insight')['routes']] == ['insight-push']

    # The issue filter accepts the platform; sessions never take it.
    listed = call(f'/admin/api/issues?project_id={project}&platform=server&limit=50')
    expected = scalar("SELECT count(*) FROM issues WHERE project_id=:project AND platform='server' AND status='open'")
    assert str(listed['total']) == expected and int(expected) >= 6, (listed['total'], expected)
    batch = {'events': [event('madpush', stack)],
             'sessions': [{'id': str(uuid.uuid4()), 'status': 'ok', 'startedAt': now, 'durationMs': 5,
                           'release': '1.4.0', 'environment': 'production', 'platform': 'server'}]}
    post('/v1/events:batch', batch, 200)
    assert scalar("SELECT count(*) FROM sessions WHERE project_id=:project AND platform='server'") == '0'
    print('PASS server platform: service name required, one app and separate issues per service, 5xx grouped per route, request summaries per route', flush=True)
