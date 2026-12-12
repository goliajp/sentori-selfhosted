"""OpenTelemetry logs and traces through the OTLP/HTTP intake, over real ingest."""
import gzip
import json
import struct
import time
import urllib.error
import urllib.request


def varint(n):
    out = bytearray()
    while True:
        byte = n & 0x7F
        n >>= 7
        if n:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def field(tag, wire, payload):
    return varint(tag << 3 | wire) + payload


def message(tag, body):
    return field(tag, 2, varint(len(body)) + body)


def text(tag, value):
    return message(tag, value.encode() if isinstance(value, str) else value)


def fixed64(tag, value):
    return field(tag, 1, struct.pack('<Q', value))


def number(tag, value):
    return field(tag, 0, varint(value))


def attribute(key, value):
    any_value = number(3, value) if isinstance(value, int) else text(1, value)
    return text(1, key) + message(2, any_value)


def run(*, base, owner, sql, password, client, request):
    def call(path, method='GET', data=None, status=200):
        return request(owner, base, path, method, data, status)

    project = call('/admin/api/projects', 'POST', {'name': 'OpenTelemetry services', 'platform': 'ios'}, 201)['id']
    path = '/admin/api/projects/' + project
    token = call(path + '/tokens', 'POST', {'name': 'Collector', 'scope': 'ingest'}, 201)['token']

    def post(route, body, content_type, status, encoding=None):
        headers = {'Authorization': 'Bearer ' + token, 'Content-Type': content_type}
        if encoding:
            headers['Content-Encoding'] = encoding
        req = urllib.request.Request(base + route, data=body, headers=headers, method='POST')
        try:
            response = urllib.request.urlopen(req, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        raw = response.read()
        assert response.code == status, (route, response.code, raw[:300])
        return response, raw

    def scalar(query):
        return sql(query.replace(':project', f"'{project}'"))

    now = time.time_ns()
    resource = {'attributes': [
        {'key': 'service.name', 'value': {'stringValue': 'checkout'}},
        {'key': 'deployment.environment.name', 'value': {'stringValue': 'production'}},
        {'key': 'service.version', 'value': {'stringValue': '3.2.0'}},
    ]}
    records = [
        {'timeUnixNano': str(now), 'severityNumber': 9, 'body': {'stringValue': 'order placed'}},
        {'timeUnixNano': str(now), 'severityNumber': 13, 'body': {'stringValue': 'retry 2 of 5'}},
        {'timeUnixNano': str(now), 'severityNumber': 17, 'body': {'stringValue': 'payment failed'},
         'traceId': '5b8efff798038103d269b633813fc60c',
         'attributes': [
             {'key': 'exception.type', 'value': {'stringValue': 'java.lang.IllegalStateException'}},
             {'key': 'exception.stacktrace', 'value': {'stringValue': 'java.lang.IllegalStateException: closed\n\tat com.shop.Pay.charge(Pay.java:42)'}},
         ]},
    ]
    logs = json.dumps({'resourceLogs': [{'resource': resource, 'scopeLogs': [{'logRecords': records}]}]}).encode()

    # JSON logs: ERROR is an error, WARN a warning, INFO is dropped.
    response, raw = post('/v1/otlp/v1/logs', logs, 'application/json', 200)
    assert response.headers['Content-Type'].startswith('application/json'), response.headers['Content-Type']
    assert not json.loads(raw).get('partialSuccess'), raw
    kinds = scalar("SELECT string_agg(kind, ',' ORDER BY kind) FROM events WHERE project_id=:project")
    assert kinds == 'error,warn', kinds
    error = json.loads(scalar("SELECT payload::text FROM events WHERE project_id=:project AND kind='error'"))
    assert error['service']['name'] == 'checkout' and error['error']['stack'][0]['line'] == 42, error
    assert scalar("SELECT release || '/' || environment || '/' || platform FROM events WHERE project_id=:project AND kind='error'") == '3.2.0/production/server'
    assert scalar("SELECT group_title FROM issues WHERE project_id=:project AND kind='warn'") == 'retry # of #'

    # An exporter retry of the same request stores nothing new.
    post('/v1/otlp/v1/logs', logs, 'application/json', 200)
    assert scalar("SELECT count(*) FROM events WHERE project_id=:project") == '2'

    # Records without a service are rejected and the answer says so.
    anonymous = json.dumps({'resourceLogs': [{'resource': {'attributes': []}, 'scopeLogs': [{'logRecords': records}]}]}).encode()
    _, raw = post('/v1/otlp/v1/logs', anonymous, 'application/json', 200)
    partial = json.loads(raw)['partialSuccess']
    assert int(partial['rejectedLogRecords']) == 3 and 'service.name' in partial['errorMessage'], partial

    # Protobuf traces, gzip: an exception span event is an error with its
    # request; SERVER spans become a per-minute summary once the minute closed.
    start = (now // 60_000_000_000 - 5) * 60_000_000_000
    def span(index, status, events=b''):
        return message(2, b''.join([
            text(1, bytes([index]) * 16), text(2, bytes([index]) * 8), text(5, 'POST /orders/{id}'),
            number(6, 2), fixed64(7, start + index), fixed64(8, start + index + 120_000_000),
            message(9, attribute('http.request.method', 'POST')),
            message(9, attribute('http.route', '/orders/{id}')),
            message(9, attribute('http.response.status_code', status)),
            events,
        ]))
    exception = message(11, fixed64(1, start + 5) + text(2, 'exception')
                        + message(3, attribute('exception.type', 'ValueError'))
                        + message(3, attribute('exception.message', 'bad sku 991'))
                        + message(3, attribute('exception.stacktrace', 'Traceback (most recent call last):\n  File "/srv/orders.py", line 12, in total\nValueError: bad sku 991')))
    spans = b''.join([span(1, 500, exception)] + [span(i, 200) for i in range(2, 6)])
    service = message(1, message(1, attribute('service.name', 'orders-api')) + message(1, attribute('telemetry.sdk.language', 'python')))
    traces = message(1, service + message(2, spans))
    response, raw = post('/v1/otlp/v1/traces', gzip.compress(traces), 'application/x-protobuf', 200, 'gzip')
    assert response.headers['Content-Type'] == 'application/x-protobuf' and raw == b'', raw
    request = json.loads(scalar("SELECT payload->'request' FROM events WHERE project_id=:project AND kind='error' AND payload->'service'->>'name'='orders-api'"))
    assert request['route'] == '/orders/{id}' and request['status'] == 500 and request['durationMs'] == 120, request
    deadline = time.time() + 60
    summary = ''
    while time.time() < deadline and not summary:
        summary = scalar("SELECT e.payload->>'data' FROM events e JOIN issues i ON i.id=e.issue_id WHERE e.project_id=:project AND i.group_title='http.server'")
        if not summary:
            time.sleep(2)
    assert summary, 'no http.server summary was stored within 60 s of the minute closing'
    data = json.loads(summary)
    assert data == {'method': 'POST', 'route': '/orders/{id}', 'count': 5, 'errors5xx': 1, 'p50Ms': 120.0, 'p95Ms': 120.0, 'maxMs': 120.0}, data

    # Bodies that are not OTLP are refused before anything is stored.
    post('/v1/otlp/v1/traces', b'\xff\xff\xff', 'application/x-protobuf', 400)
    post('/v1/otlp/v1/logs', logs, 'text/plain', 415)
    print('PASS otlp intake')
