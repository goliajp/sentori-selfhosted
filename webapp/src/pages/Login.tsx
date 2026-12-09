import { AuthenticationMode } from '../components/AuthenticationMode';
import { AuthShell } from '../components/AuthShell';
import { Button } from '../../shared/design/controls';
// Authentication mode is supplied by this instance.

import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Field, Input } from '../components/ui';
import { useT } from '../i18n';
import { ApiError, api } from '../lib/api';

export function LoginPage() {
  const t = useT();
  const navigate = useNavigate();
  const [email, setEmail] = useState(__LOCAL_DEV_LOGIN__?.email ?? '');
  const [password, setPassword] = useState(__LOCAL_DEV_LOGIN__?.password ?? '');
  const [loading, setLoading] = useState(false);
  const locked = useRef(false);
  const [failed, setFailed] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [codeFailed, setCodeFailed] = useState<'code' | 'expired' | null>(null);

  const finish = () => {
    let returnTo: string | null = null;
    try { returnTo = sessionStorage.getItem('sentori_return_to'); sessionStorage.removeItem('sentori_return_to'); } catch { /* Login still succeeds when storage is unavailable. */ }
    navigate(returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') && !returnTo.includes('\\') ? returnTo : '/');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (locked.current) return;
    locked.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const result = await api.login(email, password);
      if ('mfaRequired' in result) {
        setChallenge(result.challenge); setCode(''); setUseRecovery(false); setCodeFailed(null);
        return;
      }
      finish();
    } catch {
      setFailed(true);
    } finally {
      locked.current = false;
      setLoading(false);
    }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (locked.current || !challenge) return;
    locked.current = true;
    setLoading(true);
    setCodeFailed(null);
    try {
      await api.loginMfa(challenge, useRecovery ? { recoveryCode: code } : { code });
      finish();
    } catch (error) {
      // A void challenge (too many codes, or five minutes) needs the password again.
      if (error instanceof ApiError && error.message === 'invalid_challenge') {
        setChallenge(null); setPassword(''); setFailed(false); setCodeFailed('expired');
      } else {
        setCodeFailed('code');
      }
    } finally {
      locked.current = false;
      setLoading(false);
    }
  };

  if (challenge) return (
    <AuthShell><AuthenticationMode>
      <form onSubmit={verify} className="auth-form">
        <h1 className="text-lg font-semibold">{t('auth.mfaTitle')}</h1>
        <p className="text-sm text-fg-muted">{t(useRecovery ? 'auth.mfaRecoveryHint' : 'auth.mfaHint')}</p>
        <Field label={t(useRecovery ? 'auth.mfaRecoveryCode' : 'auth.mfaCode')}>
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="one-time-code"
            inputMode={useRecovery ? 'text' : 'numeric'}
            autoFocus
            required
          />
        </Field>
        {codeFailed === 'code' && <p role="alert" className="text-xs text-kind-error">{t('auth.mfaFailed')}</p>}
        <Button size="large" variant="primary" type="submit" disabled={loading} busy={loading}>
          {loading ? t('auth.signingIn') : t('auth.mfaVerify')}
        </Button>
        <p className="pt-1 text-center text-xs text-fg-subtle">
          <Button variant="ghost" small type="button" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setCodeFailed(null); }}>
            {t(useRecovery ? 'auth.mfaUseCode' : 'auth.mfaUseRecovery')}
          </Button>
        </p>
      </form>
    </AuthenticationMode></AuthShell>
  );

  return (
    <AuthShell><AuthenticationMode>
      <form onSubmit={submit} className="auth-form">
        <h1 className="text-lg font-semibold">{t('auth.signInTitle')}</h1>
        <Field label={t('auth.email')}>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            required
          />
        </Field>
        <Field label={t('auth.password')}>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </Field>

        {failed && <p role="alert" className="text-xs text-kind-error">{t('auth.signInFailed')}</p>}
        {codeFailed === 'expired' && <p role="alert" className="text-xs text-kind-error">{t('auth.mfaExpired')}</p>}

        <Button size="large" variant="primary"
          type="submit"
          disabled={loading}
          busy={loading}
        >
          {loading ? t('auth.signingIn') : t('auth.signIn')}
        </Button>

        <p className="pt-1 text-center text-xs text-fg-subtle">
          <Link to="/forgot-password" className="hover:text-fg-muted">
            {t('auth.forgot')}
          </Link>
        </p>
        <p className="border-t border-border pt-4 text-center text-sm text-fg-muted">
          <Link to="/welcome" className="hover:text-fg">{t('site.discover')}</Link>
        </p>
      </form>
    </AuthenticationMode></AuthShell>
  );
}
