"""Configured support account, owner-only disable and password links without SMTP.

Loaded by instance.py --domain-test self-hosted/tests/e2e/support_account.py.
"""
import subprocess
import urllib.parse
import uuid

NEEDS_RUNTIME = True


def run(*, base, owner, sql, password, client, request, restart, login, runtime):
    def call(http, path, method='GET', data=None, status=200):
        return request(http, runtime()[1], path, method, data, status)

    def sign_in(email, secret, status=200):
        http = client()
        call(http, '/auth/login', 'POST', {'email': email, 'password': secret}, status)
        return http

    def logs():
        app = runtime()[0]
        return subprocess.run(['docker', 'logs', app], capture_output=True, text=True, check=True)
    support_env = {'SENTORI_SUPPORT_EMAIL': 'support@example.test'}

    def users():
        return {u['email']: u for u in call(owner, '/admin/api/users')['users']}

    def token_of(link):
        return urllib.parse.parse_qs(urllib.parse.urlparse(link['url']).query)['token'][0]

    restart(extra_env=support_env)
    support = users()['support@example.test']
    assert support['role'] == 'support' and support['passwordSet'] is False and support['disabledAt'] is None
    assert sql("SELECT count(*) FROM audit_logs WHERE action='support.created' AND actor_user_id IS NULL;") == '1'
    for guess in ['', '!unset', password]:
        sign_in('support@example.test', guess, 401)
    # Without SMTP nothing is minted for a public request, so nothing can leak.
    assert call(client(), '/auth/forgot-password', 'POST', {'email': 'support@example.test'}) == {'ok': True}
    assert sql(f"SELECT count(*) FROM password_resets WHERE user_id='{support['id']}';") == '0'
    print('PASS: configured support account starts without a usable password and no public link exists')

    member_info = call(owner, '/admin/api/users', 'POST', {'email': 'support-peer@example.test', 'password': password}, 201)
    member = sign_in('support-peer@example.test', password)
    call(member, f"/admin/api/users/{support['id']}/password-link", 'POST', {}, 403)
    call(member, f"/admin/api/users/{support['id']}/disabled", 'PUT', {'disabled': True}, 403)

    first = call(owner, f"/admin/api/users/{support['id']}/password-link", 'POST', {})
    second = call(owner, f"/admin/api/users/{support['id']}/password-link", 'POST', {})
    for link in [first, second]:
        assert link['emailed'] is False and link['purpose'] == 'setup' and link['url'].endswith('&setup=1')
    assert sql(f"SELECT count(*) FROM password_resets WHERE user_id='{support['id']}' AND purpose='setup' AND used_at IS NULL AND expires_at > now() + interval '23 hours';") == '1'
    secret = 'support-password-' + uuid.uuid4().hex
    call(client(), '/auth/reset-password', 'POST', {'token': token_of(first), 'newPassword': secret}, 400)
    call(client(), '/auth/reset-password', 'POST', {'token': token_of(second), 'newPassword': secret})
    staff = sign_in('support@example.test', secret)
    assert users()['support@example.test']['passwordSet'] is True
    output = logs()
    for link in [first, second]:
        assert token_of(link) not in output.stdout + output.stderr
    print('PASS: owner-issued setup links are single-use, 24 hours, superseded by the next one and never logged')

    projects = call(owner, '/admin/api/projects', 'POST', {'name': 'Support visible'}, 201)
    assert {p['id'] for p in call(staff, '/admin/api/projects')['projects']} == {p['id'] for p in call(owner, '/admin/api/projects')['projects']}
    call(staff, '/admin/api/projects/' + projects['id'])
    caps = call(staff, '/admin/api/system')['capabilities']
    assert caps['instance.configure']['allowed'] and not caps['members.manage']['allowed']
    owner_id = sql("SELECT id FROM users WHERE role='superadmin';")
    call(staff, '/admin/api/users', status=403)
    call(staff, '/admin/api/users', 'POST', {'email': 'x@example.test', 'password': password}, 403)
    call(staff, '/admin/api/users/' + owner_id, 'DELETE', status=403)
    call(staff, f"/admin/api/users/{support['id']}/disabled", 'PUT', {'disabled': True}, 403)
    call(owner, f'/admin/api/users/{owner_id}/disabled', 'PUT', {'disabled': True}, 404)
    call(owner, f"/admin/api/users/{support['id']}", 'DELETE', status=404)
    print('PASS: support sees every project and operates the instance but cannot manage accounts')

    call(owner, f"/admin/api/users/{support['id']}/disabled", 'PUT', {'disabled': True})
    call(staff, '/auth/me', status=401)
    sign_in('support@example.test', secret, 401)
    call(owner, f"/admin/api/users/{support['id']}/password-link", 'POST', {}, 409)
    restart(extra_env=support_env)
    assert users()['support@example.test']['disabledAt'] is not None
    sign_in('support@example.test', secret, 401)
    call(owner, f"/admin/api/users/{support['id']}/disabled", 'PUT', {'disabled': False})
    staff = sign_in('support@example.test', secret)
    marked = [e for e in call(owner, '/admin/api/audit?limit=500')['entries'] if e['actorUserId'] == support['id']]
    assert marked and all(e['actorIsSupport'] for e in marked)
    assert not any(e['actorIsSupport'] for e in call(owner, '/admin/api/audit?limit=500')['entries'] if e['actorUserId'] == owner_id)
    for action in ['user.disabled', 'user.enabled', 'user.password_link_issued']:
        assert int(sql(f"SELECT count(*) FROM audit_logs WHERE action='{action}' AND actor_user_id='{owner_id}';")) > 0, action
    assert sql("SELECT count(*) FROM audit_logs WHERE action='user.password_link_issued' AND payload::text LIKE '%token%';") == '0'
    print('PASS: disable revokes sessions, survives restart, enable restores login; support actions are marked in the audit list')

    call(owner, f"/admin/api/users/{member_info['id']}/disabled", 'PUT', {'disabled': True})
    call(member, '/auth/me', status=401)
    call(owner, f"/admin/api/users/{member_info['id']}/password-link", 'POST', {}, 409)
    call(owner, f"/admin/api/users/{member_info['id']}/disabled", 'PUT', {'disabled': False})
    reset = call(owner, f"/admin/api/users/{member_info['id']}/password-link", 'POST', {})
    assert reset['purpose'] == 'reset' and '&setup=1' not in reset['url']
    assert sql(f"SELECT count(*) FROM password_resets WHERE user_id='{member_info['id']}' AND purpose='reset' AND used_at IS NULL AND expires_at < now() + interval '31 minutes';") == '1'
    print('PASS: any admin can be disabled; a password holder gets a 30-minute reset link')

    restart(extra_env={'SENTORI_SUPPORT_EMAIL': 'support-new@example.test'})
    moved = users()
    assert 'support@example.test' not in moved
    assert moved['support-new@example.test']['id'] == support['id'] and moved['support-new@example.test']['passwordSet'] is False
    call(staff, '/auth/me', status=401)
    sign_in('support-new@example.test', secret, 401)
    assert sql("SELECT count(*) FROM audit_logs WHERE action='support.email_changed';") == '1'
    started = True
    try:
        restart(extra_env={'SENTORI_SUPPORT_EMAIL': 'owner@example.test'})
    except (AssertionError, subprocess.CalledProcessError):
        started = False
    assert not started, 'server accepted a support address owned by another account'
    output = logs()
    assert 'already used by another account' in output.stdout + output.stderr, output
    restart(extra_env={'SENTORI_SUPPORT_EMAIL': 'support-new@example.test'})
    assert sql("SELECT count(*) FROM users WHERE role='support';") == '1'
    print('PASS: a new support address resets the account; an address owned by another account stops startup')
