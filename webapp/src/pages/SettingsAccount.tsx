// Settings → account: identity, language, password and the optional
// second factor.

import { AuthenticationMode } from '../components/AuthenticationMode';
import { useState } from 'react';

import { useShell } from '../App';
import { ErrorBanner, Field, Input, Select } from '../components/ui';
import { useLocale, useSetLocale, useT } from '../i18n';
import { api, roleLabelKey } from '../lib/api';
import { formatApiError } from '../lib/useAsyncData';
import { Button as DesignButton } from '../../shared/design/controls';
import { Surface } from '../../shared/design/Surface';
import { MfaPanel } from './SettingsMfa';

export function AccountTab() {
  const t = useT(), locale = useLocale(), setLocale = useSetLocale();
  const { me } = useShell();
  const [current, setCurrent] = useState(''), [next, setNext] = useState(''), [repeat, setRepeat] = useState('');
  const [saved, setSaved] = useState(false), [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [mismatch, setMismatch] = useState(false);
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    setSaved(false); setFailure(null); setMismatch(next !== repeat);
    if (next !== repeat) return;
    setBusy(true);
    try { await api.changePassword(current, next); setCurrent(''); setNext(''); setRepeat(''); setSaved(true); }
    catch (error) { setFailure(formatApiError(error)); }
    finally { setBusy(false); }
  }
  return <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
    <div className="grid gap-5">
      <Surface title={t('settings.tab.account')}>
        <dl className="grid gap-4 text-sm"><div><dt className="muted">{t('auth.email')}</dt><dd className="mt-2 break-all">{me.email}</dd></div><div><dt className="muted">{t('settings.colRole')}</dt><dd className="mt-2">{t(roleLabelKey(me.role))}</dd></div></dl>
      </Surface>
      <Surface title={t('settings.language')}><Field label={t('settings.language')}><Select value={locale} onChange={e => setLocale(e.target.value as typeof locale)}><option value="en">English</option><option value="ja">日本語</option><option value="zh">简体中文</option></Select></Field></Surface>
    </div>
    <div className="grid gap-5">
    <Surface title={t('settings.changePassword')}><AuthenticationMode account>
      <form className="form-stack" onSubmit={save}>
        <Field label={t('settings.currentPassword')}><Input type="password" autoComplete="current-password" required value={current} disabled={busy} onChange={e => { setCurrent(e.target.value); setSaved(false); }} /></Field>
        <Field label={t('settings.newPassword')} hint={t('settings.passwordSessionHint')}><Input type="password" autoComplete="new-password" required minLength={12} value={next} disabled={busy} onChange={e => { setNext(e.target.value); setSaved(false); setMismatch(false); }} /></Field>
        <Field label={t('auth.confirm')} error={mismatch ? t('auth.passwordsDiffer') : undefined}><Input type="password" autoComplete="new-password" required minLength={12} value={repeat} disabled={busy} onChange={e => { setRepeat(e.target.value); setSaved(false); setMismatch(false); }} /></Field>
        {failure && <ErrorBanner reason={failure}>{t('settings.passwordFailed')}</ErrorBanner>}
        {saved && <p role="status" className="text-sm text-ok">{t('settings.saved')}</p>}
        <DesignButton type="submit" variant="primary" busy={busy}>{t('settings.changePassword')}</DesignButton>
      </form>
    </AuthenticationMode></Surface>
    <AuthenticationMode account><MfaPanel /></AuthenticationMode>
    </div>
  </div>;
}
