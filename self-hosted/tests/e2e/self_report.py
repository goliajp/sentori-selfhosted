"""The server reporting on itself to a project of the same instance, without feeding back on its own reports."""
import time

NEEDS_RUNTIME = True


def run(*, base, owner, sql, password, client, request, restart, login, runtime):
    def call(session, path, method='GET', data=None, status=200):
        return request(session, base, path, method, data, status)

    project = call(owner, '/admin/api/projects', 'POST', {'name': 'This instance', 'platform': 'ios'}, 201)['id']
    path = '/admin/api/projects/' + project
    token = call(owner, path + '/tokens', 'POST', {'name': 'Self report', 'scope': 'ingest'}, 201)['token']

    def scalar(query):
        return sql(query.replace(':project', f"'{project}'"))

    # inside the container the server reaches itself on its own port
    restart('fresh', extra_env={'SENTORI_SELF_REPORT_URL': 'http://127.0.0.1:8080',
                                'SENTORI_SELF_REPORT_TOKEN': token,
                                'SENTORI_SELF_REPORT_ENVIRONMENT': 'e2e'})
    _, base = runtime()
    session = login()
    for _ in range(3):
        request(session, base, path)

    # Summaries are cut once a minute. Delivering the first minute is itself a
    # request to the ingest route, whose summary arrives a minute later.
    deadline = time.time() + 240
    routes = []
    while time.time() < deadline:
        routes = request(session, base, path + '/instruments?hours=24')['routes']
        seen = {r['route'] for r in routes}
        if {'/admin/api/projects/{project_id}', '/v1/events:batch'} <= seen:
            break
        time.sleep(5)
    project_route = [r for r in routes if r['route'] == '/admin/api/projects/{project_id}']
    assert project_route and project_route[0]['service'] == 'sentori-server', routes
    assert project_route[0]['requests'] >= 3, project_route

    apps = {(a['platform'], a['identifier']) for a in request(session, base, path + '/apps')['apps']}
    assert apps == {('server', 'sentori-server')}, apps
    assert scalar("SELECT count(*) FROM events WHERE project_id=:project AND environment<>'e2e'") == '0'
    # storing the reports is itself a request; it shows up only as a summary
    kinds = scalar("SELECT string_agg(DISTINCT kind, ',') FROM events WHERE project_id=:project")
    assert kinds == 'trace', kinds
    ingest = [r for r in routes if r['route'] == '/v1/events:batch']
    assert ingest and ingest[0]['errors5xx'] == 0, routes
    print('PASS self report: own request summaries reach this instance as sentori-server, reports do not feed back', flush=True)
