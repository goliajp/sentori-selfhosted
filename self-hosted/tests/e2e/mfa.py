"""Optional TOTP second factor: enrolment, the second login step, recovery
codes, removal by the account, by the owner and by the operator CLI.

Loaded by instance.py --domain-test self-hosted/tests/e2e/mfa.py with
SENTORI_TEST_CLI pointing at a built sentori-cli.
"""
import base64
import hashlib
import hmac
import json
import os
import pathlib
import struct
import subprocess
import time
import urllib.parse

NEEDS_RUNTIME = True


def totp(secret, step):
    key = base64.b32decode(secret + '=' * (-len(secret) % 8))
    digest = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0f
    value = struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7fffffff
    return f'{value % 1_000_000:06d}'


def run(*, base, owner, sql, password, client, request, restart, login, runtime):
    app, _ = runtime()
    cli = pathlib.Path(os.environ['SENTORI_TEST_CLI']).resolve(strict=True)

    def call(http, path, method='GET', data=None, status=200):
        return request(http, runtime()[1], path, method, data, status)

    def step():
        return int(time.time()) // 30

    def wrong(secret):
        valid = {totp(secret, step() + d) for d in (-2, -1, 0, 1, 2)}
        return next(c for c in ('000000', '111111', '222222') if c not in valid)

    def user_id(email):
        return sql(f"SELECT id FROM users WHERE email='{email}';")

    def fresh_step(email):
        # each code is accepted once; tests that need another code in the
        # same 30 seconds forget the last accepted step
        sql(f"UPDATE users SET mfa_last_step = NULL WHERE email='{email}';")

    def first_step(email, secret_password):
        http = client()
        reply = call(http, '/auth/login', 'POST', {'email': email, 'password': secret_password})
        return http, reply

    def enrol(http, secret_password):
        setup = call(http, '/auth/mfa/setup', 'POST', {'password': secret_password})
        codes = call(http, '/auth/mfa/enable', 'POST', {'code': totp(setup['secret'], step())})['recoveryCodes']
        return setup['secret'], codes

    email = 'mfa-member@example.test'
    call(owner, '/admin/api/users', 'POST', {'email': email, 'password': password}, 201)
    member, reply = first_step(email, password)
    other, _ = first_step(email, password)
    assert 'mfaRequired' not in reply and call(member, '/auth/me')['mfaEnabled'] is False

    call(member, '/auth/mfa/setup', 'POST', {'password': 'wrong-password-123'}, 401)
    setup = call(member, '/auth/mfa/setup', 'POST', {'password': password})
    secret = setup['secret']
    uri = urllib.parse.urlparse(setup['otpauthUri'])
    assert uri.scheme == 'otpauth' and urllib.parse.parse_qs(uri.query)['secret'] == [secret]
    assert sql(f"SELECT mfa_secret_sealed, mfa_enabled_at IS NULL FROM users WHERE email='{email}';") == 't|t'
    stored = sql(f"SELECT encode(mfa_secret, 'hex') FROM users WHERE email='{email}';")
    assert base64.b32decode(secret + '=' * (-len(secret) % 8)).hex() not in stored
    # a pending secret does not change how the account signs in
    assert 'mfaRequired' not in first_step(email, password)[1]
    call(member, '/auth/mfa/enable', 'POST', {'code': wrong(secret)}, 401)
    enabled_step = step()
    codes = call(member, '/auth/mfa/enable', 'POST', {'code': totp(secret, enabled_step)})['recoveryCodes']
    assert len(codes) == 10 and len(set(codes)) == 10
    call(other, '/auth/me', status=401)
    assert call(member, '/auth/me')['mfaEnabled'] is True
    assert sql(f"SELECT count(*) FROM audit_logs WHERE action='user.mfa_enabled' AND actor_user_id='{user_id(email)}';") == '1'
    assert sql(f"SELECT count(*) FROM user_recovery_codes WHERE user_id='{user_id(email)}';") == '10'
    assert all(code not in sql('SELECT string_agg(encode(code_hash, \'hex\'), \',\') FROM user_recovery_codes;') for code in codes)
    print('PASS: enrolment needs the password and a code, returns recovery codes once and ends other sessions')

    http, reply = first_step(email, password)
    assert reply['mfaRequired'] is True and set(reply) == {'mfaRequired', 'challenge'}
    call(http, '/auth/me', status=401)
    call(http, '/auth/login/mfa', 'POST', {'challenge': reply['challenge'], 'code': totp(secret, enabled_step)}, 401)
    call(http, '/auth/login/mfa', 'POST', {'challenge': reply['challenge'], 'code': totp(secret, enabled_step + 1)})
    assert call(http, '/auth/me')['mfaEnabled'] is True
    call(client(), '/auth/login/mfa', 'POST', {'challenge': reply['challenge'], 'code': totp(secret, step())}, 401)
    assert sql(f"SELECT count(*) FROM audit_logs WHERE action='auth.login' AND payload->>'mfa'='totp' AND actor_user_id='{user_id(email)}';") == '1'
    print('PASS: a correct password alone opens no session; a code is single-use; a challenge is single-use')

    fresh_step(email)
    http, reply = first_step(email, password)
    for _ in range(5):
        call(http, '/auth/login/mfa', 'POST', {'challenge': reply['challenge'], 'code': wrong(secret)}, 401)
    call(http, '/auth/login/mfa', 'POST', {'challenge': reply['challenge'], 'code': totp(secret, step())}, 401)
    assert sql(f"SELECT count(*) FROM login_challenges WHERE user_id='{user_id(email)}';") == '0'
    http, reply = first_step(email, password)
    sql(f"UPDATE login_challenges SET expires_at = now() - interval '1 second' WHERE user_id='{user_id(email)}';")
    call(http, '/auth/login/mfa', 'POST', {'challenge': reply['challenge'], 'code': totp(secret, step())}, 401)
    assert int(sql(f"SELECT count(*) FROM audit_logs WHERE action='auth.login_failed' AND payload->>'result'='invalid_mfa_code' AND actor_user_id='{user_id(email)}';")) >= 6
    print('PASS: a challenge is void after five wrong codes or five minutes')

    http, reply = first_step(email, password)
    typed = codes[0].replace('-', '').upper()
    call(http, '/auth/login/mfa', 'POST', {'challenge': reply['challenge'], 'recoveryCode': typed})
    http2, reply2 = first_step(email, password)
    call(http2, '/auth/login/mfa', 'POST', {'challenge': reply2['challenge'], 'recoveryCode': codes[0]}, 401)
    assert sql(f"SELECT count(*) FROM audit_logs WHERE action='auth.login' AND payload->>'mfa'='recovery' AND actor_user_id='{user_id(email)}';") == '1'
    call(http, '/auth/mfa/recovery-codes', 'POST', {'password': password, 'code': wrong(secret)}, 401)
    call(http, '/auth/mfa/recovery-codes', 'POST', {'password': 'wrong-password-123', 'recoveryCode': codes[1]}, 401)
    renewed = call(http, '/auth/mfa/recovery-codes', 'POST', {'password': password, 'recoveryCode': codes[1]})['recoveryCodes']
    assert not set(renewed) & set(codes)
    http3, reply3 = first_step(email, password)
    call(http3, '/auth/login/mfa', 'POST', {'challenge': reply3['challenge'], 'recoveryCode': codes[2]}, 401)
    print('PASS: recovery codes ignore case and separators, work once, and are replaced as a set')

    fresh_step(email)
    call(http, '/auth/mfa/disable', 'POST', {'password': password, 'code': wrong(secret)}, 401)
    call(http, '/auth/mfa/disable', 'POST', {'password': password, 'code': totp(secret, step())})
    assert 'mfaRequired' not in first_step(email, password)[1]
    assert sql(f"SELECT count(*) FROM user_recovery_codes WHERE user_id='{user_id(email)}';") == '0'
    assert sql(f"SELECT count(*) FROM audit_logs WHERE action='user.mfa_disabled';") == '1'
    print('PASS: the account removes its own factor with the password and a code')

    member, _ = first_step(email, password)
    secret, _ = enrol(member, password)
    peer = 'mfa-peer@example.test'
    call(owner, '/admin/api/users', 'POST', {'email': peer, 'password': password}, 201)
    peer_http, _ = first_step(peer, password)
    member_id = user_id(email)
    call(peer_http, f'/admin/api/users/{member_id}/mfa', 'DELETE', status=403)
    listed = {u['email']: u for u in call(owner, '/admin/api/users')['users']}
    assert listed[email]['mfaEnabled'] is True and listed[peer]['mfaEnabled'] is False
    call(owner, f"/admin/api/users/{user_id('owner@example.test')}/mfa", 'DELETE', status=404)
    assert call(owner, f'/admin/api/users/{member_id}/mfa', 'DELETE') == {'ok': True, 'changed': True}
    call(member, '/auth/me', status=401)
    assert 'mfaRequired' not in first_step(email, password)[1]
    assert sql(f"SELECT count(*) FROM audit_logs WHERE action='user.mfa_reset' AND target_id='{member_id}' AND payload->>'via'='console';") == '1'
    assert call(owner, f'/admin/api/users/{member_id}/mfa', 'DELETE') == {'ok': True, 'changed': False}
    print('PASS: only the owner removes another account factor, and that ends its sessions')

    member, _ = first_step(email, password)
    secret, _ = enrol(member, password)
    link = call(owner, f'/admin/api/users/{member_id}/password-link', 'POST', {})
    token = urllib.parse.parse_qs(urllib.parse.urlparse(link['url']).query)['token'][0]
    new_password = password + '-renewed'
    call(client(), '/auth/reset-password', 'POST', {'token': token, 'newPassword': new_password})
    assert first_step(email, new_password)[1]['mfaRequired'] is True
    print('PASS: a password reset keeps the second factor')

    owner_secret, _ = enrol(owner, password)
    assert first_step('owner@example.test', password)[1]['mfaRequired'] is True
    inspect = json.loads(subprocess.check_output(['docker', 'inspect', app], text=True))[0]
    network = next(iter(inspect['NetworkSettings']['Networks']))
    db_url = next(e.split('=', 1)[1] for e in inspect['Config']['Env'] if e.startswith('DATABASE_URL='))

    def operator(*args):
        return subprocess.run(['docker', 'run', '--rm', '--network', network, '-v', str(cli) + ':/cli:ro',
                               '-e', 'DATABASE_URL=' + db_url, '--entrypoint', '/cli', 'ubuntu:24.04', *args],
                              text=True, capture_output=True)

    missing = operator('mfa', 'reset', '--email', 'nobody@example.test')
    assert missing.returncode != 0 and 'no account' in missing.stderr, missing
    done = operator('mfa', 'reset', '--email', 'OWNER@example.test')
    assert done.returncode == 0, done.stderr
    assert 'mfaRequired' not in first_step('owner@example.test', password)[1]
    assert sql("SELECT count(*) FROM audit_logs WHERE action='user.mfa_reset' AND actor_user_id IS NULL AND payload->>'via'='cli';") == '1'
    assert owner_secret
    print('PASS: the operator CLI removes the owner factor as a last resort')
