// Settings → account → two-step verification. Optional and per account:
// enrolment shows the secret as a QR code and as text, then the recovery
// codes once. Removing it or replacing the codes asks for the password and
// a current code or a recovery code.

import { Check, Copy } from 'lucide-react';
import { useMemo, useState } from 'react';
import { encode } from 'uqr';

import { useShell } from '../App';
import { ErrorBanner, Field, Input } from '../components/ui';
import { useT } from '../i18n';
import { api } from '../lib/api';
import type { MfaFactor, MfaSetup } from '../lib/api';
import { formatApiError } from '../lib/useAsyncData';
import { Button } from '../../shared/design/controls';
import { Dialog } from '../../shared/design/Dialog';
import { Surface } from '../../shared/design/Surface';

type Flow =
  | { kind: 'password' }
  | { kind: 'scan'; setup: MfaSetup }
  | { kind: 'codes'; codes: string[] }
  | { kind: 'confirm'; action: 'disable' | 'regenerate' };

function QrCode({ value, label }: { value: string; label: string }) {
  const qr = useMemo(() => encode(value, { ecc: 'M', border: 2 }), [value]);
  const path = qr.data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return <svg role="img" aria-label={label} viewBox={`0 0 ${qr.size} ${qr.size}`} className="h-48 w-48 rounded bg-white" shapeRendering="crispEdges">
    <path d={path} fill="#000" />
  </svg>;
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const t = useT();
  const [copied, setCopied] = useState(false), [copyFailure, setCopyFailure] = useState(false);
  return <div className="grid gap-3">
    <p className="text-sm">{t('settings.mfaCodesHint')}</p>
    <ul className="grid grid-cols-2 gap-2 rounded bg-raised p-4 font-mono text-sm select-all">{codes.map(code => <li key={code}>{code}</li>)}</ul>
    <div><Button small onClick={async () => { try { await navigator.clipboard.writeText(codes.join('\n')); setCopied(true); setCopyFailure(false); } catch { setCopyFailure(true); } }}>
      {copied ? <Check size={16} /> : <Copy size={16} />}{t(copied ? 'identity.copied' : 'settings.mfaCopyCodes')}
    </Button></div>
    {copyFailure && <p role="alert" className="field-error">{t('setup.copyFailed')}</p>}
  </div>;
}

export function MfaPanel() {
  const t = useT();
  const { me } = useShell();
  const [enabled, setEnabled] = useState(me.mfaEnabled);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [password, setPassword] = useState(''), [code, setCode] = useState(''), [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState<string | null>(null);

  function open(next: Flow) {
    setPassword(''); setCode(''); setUseRecovery(false); setFailure(null); setFlow(next);
  }
  function close() {
    if (busy) return;
    setPassword(''); setCode(''); setFlow(null);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setFailure(null);
    try { await action(); } catch (error) { setFailure(formatApiError(error)); } finally { setBusy(false); }
  }
  const factor = (): MfaFactor => (useRecovery ? { recoveryCode: code } : { code });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!flow) return;
    if (flow.kind === 'password') await run(async () => { const setup = await api.mfaSetup(password); setPassword(''); setCode(''); setFlow({ kind: 'scan', setup }); });
    else if (flow.kind === 'scan') await run(async () => { const { recoveryCodes } = await api.mfaEnable(code.trim()); setEnabled(true); setFlow({ kind: 'codes', codes: recoveryCodes }); });
    else if (flow.kind === 'confirm' && flow.action === 'disable') await run(async () => { await api.mfaDisable(password, factor()); setEnabled(false); setFlow(null); });
    else if (flow.kind === 'confirm') await run(async () => { const { recoveryCodes } = await api.mfaRecoveryCodes(password, factor()); setFlow({ kind: 'codes', codes: recoveryCodes }); });
  }

  const title = !flow ? '' : flow.kind === 'codes' ? t('settings.mfaCodesTitle') : flow.kind === 'confirm' && flow.action === 'disable' ? t('settings.mfaDisable') : flow.kind === 'confirm' ? t('settings.mfaRegenerate') : t('settings.mfaEnable');
  const primary = flow?.kind === 'confirm' && flow.action === 'disable'
    ? <Button type="submit" form="mfa-flow" variant="danger" busy={busy}>{t('settings.mfaDisable')}</Button>
    : <Button type="submit" form="mfa-flow" variant="primary" busy={busy}>{t(flow?.kind === 'password' ? 'settings.mfaContinue' : flow?.kind === 'scan' ? 'settings.mfaEnable' : 'settings.mfaRegenerate')}</Button>;

  return <Surface title={t('settings.mfaTitle')} action={<span className="text-sm text-fg-muted">{t(enabled ? 'settings.mfaOn' : 'settings.mfaOff')}</span>}>
    <div className="grid gap-4">
      <p className="text-sm text-fg-muted">{t(enabled ? 'settings.mfaOnHint' : 'settings.mfaOffHint')}</p>
      <div className="flex flex-wrap gap-2">
        {enabled
          ? <><Button onClick={() => open({ kind: 'confirm', action: 'regenerate' })}>{t('settings.mfaRegenerate')}</Button><Button variant="danger" onClick={() => open({ kind: 'confirm', action: 'disable' })}>{t('settings.mfaDisable')}</Button></>
          : <Button variant="primary" onClick={() => open({ kind: 'password' })}>{t('settings.mfaEnable')}</Button>}
      </div>
    </div>
    <Dialog open={flow !== null} title={title} closeLabel={t('common.close')} onClose={close}
      footer={flow?.kind === 'codes'
        ? <Button variant="primary" onClick={() => setFlow(null)}>{t('settings.mfaCodesSaved')}</Button>
        : <><Button disabled={busy} onClick={close}>{t('common.close')}</Button>{primary}</>}>
      {flow?.kind === 'codes'
        ? <RecoveryCodes codes={flow.codes} />
        : <form id="mfa-flow" className="form-stack" onSubmit={submit}>
          {flow?.kind === 'scan' && <>
            <p className="text-sm">{t('settings.mfaScanHint')}</p>
            <div className="flex justify-center"><QrCode value={flow.setup.otpauthUri} label={t('settings.mfaQrLabel')} /></div>
            <Field label={t('settings.mfaSecret')}><code className="block break-all select-all rounded bg-raised p-3 font-mono text-sm">{flow.setup.secret}</code></Field>
          </>}
          {(flow?.kind === 'password' || flow?.kind === 'confirm') && <Field label={t('settings.currentPassword')}><Input type="password" autoComplete="current-password" required value={password} disabled={busy} onChange={e => setPassword(e.target.value)} /></Field>}
          {(flow?.kind === 'scan' || flow?.kind === 'confirm') && <Field label={t(useRecovery ? 'auth.mfaRecoveryCode' : 'auth.mfaCode')}><Input autoComplete="one-time-code" inputMode={useRecovery ? 'text' : 'numeric'} required value={code} disabled={busy} onChange={e => setCode(e.target.value)} /></Field>}
          {flow?.kind === 'confirm' && <div><Button small type="button" onClick={() => { setUseRecovery(!useRecovery); setCode(''); }}>{t(useRecovery ? 'auth.mfaUseCode' : 'auth.mfaUseRecovery')}</Button></div>}
          {failure && <ErrorBanner reason={failure}>{t('settings.mfaFailed')}</ErrorBanner>}
        </form>}
    </Dialog>
  </Surface>;
}
