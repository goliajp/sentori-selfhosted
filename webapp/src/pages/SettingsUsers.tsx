// Settings → users (owner only). Admins, plus the support account that the
// deployment configures: the owner can disable any of them and send a
// setup or reset link. Without SMTP the link is shown here once instead.

import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

import { useShell } from '../App';
import { DataTable, ErrorBanner, Field, Input, TimeAgo, formatAbsolute } from '../components/ui';
import { useT } from '../i18n';
import { api, roleLabelKey } from '../lib/api';
import type { PasswordLink, UserRow } from '../lib/api';
import { canUse } from '../lib/system-contract';
import { formatApiError, useAsyncData } from '../lib/useAsyncData';
import { Checkbox } from '../../shared/design/Checkbox';
import { Button as DesignButton } from '../../shared/design/controls';
import { Dialog } from '../../shared/design/Dialog';
import { Surface } from '../../shared/design/Surface';

const scopeKey = (user: UserRow) =>
  user.role === 'superadmin' ? 'settings.roleOwnerScope' : user.role === 'support' ? 'settings.roleSupportScope' : 'settings.roleAdminScope';

const statusKey = (user: UserRow) =>
  user.disabledAt ? 'settings.statusDisabled' : user.passwordSet ? 'settings.statusActive' : 'settings.statusAwaitingPassword';

export function UsersTab() {
  const t = useT();
  const { projects } = useShell();
  const system = useAsyncData(() => api.systemInfo(), []);
  const manage = canUse(system.data, 'members.manage');
  const { data, error, loading, reload, setData } = useAsyncData(() => api.listUsers(), []);
  const [creating, setCreating] = useState(false), [managingId, setManagingId] = useState<string | null>(null), [deleting, setDeleting] = useState<UserRow | null>(null);
  const [disabling, setDisabling] = useState<UserRow | null>(null), [resettingMfa, setResettingMfa] = useState<UserRow | null>(null);
  const [link, setLink] = useState<{ user: UserRow; result: PasswordLink } | null>(null);
  const [copied, setCopied] = useState(false), [copyFailure, setCopyFailure] = useState(false);
  const [email, setEmail] = useState(''), [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState<string | null>(null);
  const users = data?.users ?? [], managing = users.find(user => user.id === managingId);
  async function run(action: () => Promise<unknown>) {
    if (busy) return false;
    setBusy(true); setFailure(null);
    try { await action(); return true; }
    catch (error) { setFailure(formatApiError(error)); return false; }
    finally { setBusy(false); }
  }
  async function create(event: React.FormEvent) {
    event.preventDefault(); if (!manage) return;
    if (await run(() => api.createUser(email.trim(), password))) { setPassword(''); setCreating(false); reload(); }
  }
  async function assign(projectId: string, checked: boolean) {
    if (!managing) return;
    const userId = managing.id;
    await run(async () => {
      if (checked) await api.assignProject(userId, projectId); else await api.unassignProject(userId, projectId);
      setData(current => current && ({users:current.users.map(user => user.id !== userId ? user : {...user, projects:checked ? [...new Set([...user.projects, projectId])] : user.projects.filter(id => id !== projectId)})}));
    });
  }
  async function remove() {
    if (!deleting || !manage) return;
    if (await run(() => api.deleteUser(deleting.id))) { setDeleting(null); reload(); }
  }
  async function setDisabled(user: UserRow, disabled: boolean) {
    if (await run(() => api.setUserDisabled(user.id, disabled))) { setDisabling(null); reload(); }
  }
  async function resetMfa() {
    if (!resettingMfa) return;
    if (await run(() => api.resetUserMfa(resettingMfa.id))) { setResettingMfa(null); reload(); }
  }
  async function sendLink(user: UserRow) {
    setCopied(false); setCopyFailure(false);
    await run(async () => { setLink({ user, result: await api.issuePasswordLink(user.id) }); });
  }
  const actions = (user: UserRow) => user.role !== 'superadmin' && <div className="flex flex-wrap justify-end gap-2">
    {user.role === 'admin' && <DesignButton small onClick={() => {setFailure(null); setManagingId(user.id);}}>{t('settings.manageAccess')}</DesignButton>}
    {manage && !user.disabledAt && <DesignButton small disabled={busy} onClick={() => void sendLink(user)}>{t(user.passwordSet ? 'settings.sendResetLink' : 'settings.sendSetupLink')}</DesignButton>}
    {manage && (user.disabledAt
      ? <DesignButton small disabled={busy} onClick={() => void setDisabled(user, false)}>{t('settings.enableAccount')}</DesignButton>
      : <DesignButton small variant="danger" onClick={() => {setFailure(null); setDisabling(user);}}>{t('settings.disableAccount')}</DesignButton>)}
    {manage && user.role === 'admin' && <DesignButton small variant="danger" onClick={() => {setFailure(null); setDeleting(user);}}>{t('common.delete')}</DesignButton>}
  </div>;
  return <>
    {system.error && <ErrorBanner reason={system.error}>{t('instance.loadFailed')}</ErrorBanner>}
    {system.data?.deployment === 'cloud' && <p className="mb-4 text-sm text-fg-muted">{t('auth.cloudMembers')}</p>}
    {failure && !creating && !managing && !deleting && !disabling && !resettingMfa && <ErrorBanner reason={failure}>{t('settings.memberActionFailed')}</ErrorBanner>}
    <Surface title={t('settings.tab.users')} body={false} action={manage && <DesignButton variant="primary" onClick={() => {setEmail(''); setPassword(''); setFailure(null); setCreating(true);}}>{t('settings.createAdmin')}</DesignButton>}>
      {error && <div className="surface-body"><ErrorBanner reason={error}>{t('settings.usersLoadFailed')}</ErrorBanner><DesignButton onClick={reload}>{t('common.retry')}</DesignButton></div>}
      {loading && !data ? <p className="surface-body" role="status">{t('shell.loading')}</p> : <DataTable<UserRow> appearance="design" rows={users} rowKey={user => user.id} columns={[
        {key:'email', label:t('settings.adminEmail')},
        {key:'role', label:t('settings.colRole'), render:user => <span title={t(scopeKey(user))}>{t(roleLabelKey(user.role))}</span>},
        {key:'status', label:t('settings.colStatus'), render:user => user.disabledAt ? <span title={formatAbsolute(user.disabledAt)}>{t(statusKey(user))}</span> : t(statusKey(user))},
        {key:'mfa', label:t('settings.colMfa'), render:user => user.mfaEnabled && manage && user.role !== 'superadmin'
          ? <span className="flex items-center gap-2">{t('settings.mfaOn')}<DesignButton small onClick={() => {setFailure(null); setResettingMfa(user);}}>{t('settings.mfaResetShort')}</DesignButton></span>
          : t(user.mfaEnabled ? 'settings.mfaOn' : 'settings.mfaOff')},
        {key:'projects', label:t('settings.fieldProject'), render:user => user.role === 'admin' ? String(user.projects.length) : t('settings.allProjects')},
        {key:'lastLoginAt', label:t('settings.colLastLogin'), render:user => user.lastLoginAt ? <TimeAgo iso={user.lastLoginAt} /> : '—'},
        {key:'actions', label:t('settings.colAction'), align:'right', render:actions},
      ]} />}
    </Surface>
    {manage && <Dialog open={creating} title={t('settings.createAdmin')} closeLabel={t('common.close')} onClose={() => {if (!busy) {setCreating(false); setPassword('');}}} footer={<><DesignButton disabled={busy} onClick={() => {setCreating(false); setPassword('');}}>{t('common.close')}</DesignButton><DesignButton type="submit" form="create-member" busy={busy} variant="primary">{t('settings.createAdmin')}</DesignButton></>}>
      <form id="create-member" className="form-stack" onSubmit={create}>
        <Field label={t('settings.adminEmail')}><Input type="email" autoComplete="off" required value={email} disabled={busy} onChange={event => setEmail(event.target.value)} /></Field>
        <Field label={t('settings.initialPassword')}><Input type="password" autoComplete="new-password" required minLength={8} value={password} disabled={busy} onChange={event => setPassword(event.target.value)} /></Field>
        {failure && <ErrorBanner reason={failure}>{t('settings.memberActionFailed')}</ErrorBanner>}
      </form>
    </Dialog>}
    <Dialog open={managing !== undefined} title={t('settings.manageAccess')} closeLabel={t('common.close')} onClose={() => {if (!busy) setManagingId(null);}} footer={<DesignButton disabled={busy} onClick={() => setManagingId(null)}>{t('common.close')}</DesignButton>}>
      <p className="break-all mb-4">{managing?.email}</p>
      <fieldset className="form-stack" disabled={busy}><legend className="field-label mb-3">{t('settings.fieldProject')}</legend>
        {projects.length === 0 && <p>{t('table.empty')}</p>}
        {projects.map(project => <Checkbox key={project.id} disabled={busy} checked={managing?.projects.includes(project.id) ?? false} onChange={nextChecked => void assign(project.id, nextChecked)} label={project.name}/>)}
      </fieldset>
      {failure && <ErrorBanner reason={failure}>{t('settings.memberActionFailed')}</ErrorBanner>}
    </Dialog>
    {manage && <Dialog open={deleting !== null} title={t('common.delete')} closeLabel={t('common.close')} onClose={() => {if (!busy) setDeleting(null);}} footer={<><DesignButton disabled={busy} onClick={() => setDeleting(null)}>{t('common.close')}</DesignButton><DesignButton busy={busy} variant="danger" onClick={() => void remove()}>{t('common.delete')}</DesignButton></>}>
      <p className="break-words">{t('settings.deleteAdminConfirm', {email:deleting?.email ?? ''})}</p>
      {failure && <ErrorBanner reason={failure}>{t('settings.memberActionFailed')}</ErrorBanner>}
    </Dialog>}
    {manage && <Dialog open={disabling !== null} title={t('settings.disableAccount')} closeLabel={t('common.close')} onClose={() => {if (!busy) setDisabling(null);}} footer={<><DesignButton disabled={busy} onClick={() => setDisabling(null)}>{t('common.close')}</DesignButton><DesignButton busy={busy} variant="danger" onClick={() => disabling && void setDisabled(disabling, true)}>{t('settings.disableAccount')}</DesignButton></>}>
      <p className="break-words">{t('settings.disableConfirm', {email:disabling?.email ?? ''})}</p>
      {failure && <ErrorBanner reason={failure}>{t('settings.memberActionFailed')}</ErrorBanner>}
    </Dialog>}
    {manage && <Dialog open={resettingMfa !== null} title={t('settings.mfaReset')} closeLabel={t('common.close')} onClose={() => {if (!busy) setResettingMfa(null);}} footer={<><DesignButton disabled={busy} onClick={() => setResettingMfa(null)}>{t('common.close')}</DesignButton><DesignButton busy={busy} variant="danger" onClick={() => void resetMfa()}>{t('settings.mfaReset')}</DesignButton></>}>
      <p className="break-words">{t('settings.mfaResetConfirm', {email:resettingMfa?.email ?? ''})}</p>
      {failure && <ErrorBanner reason={failure}>{t('settings.memberActionFailed')}</ErrorBanner>}
    </Dialog>}
    <Dialog open={link !== null} title={t(link?.result.purpose === 'setup' ? 'settings.sendSetupLink' : 'settings.sendResetLink')} closeLabel={t('common.close')} onClose={() => setLink(null)} footer={<><DesignButton onClick={() => setLink(null)}>{t('common.close')}</DesignButton>{link?.result.url && <DesignButton variant="primary" onClick={async () => { if (!link.result.url) return; try { await navigator.clipboard.writeText(link.result.url); setCopied(true); setCopyFailure(false); } catch { setCopyFailure(true); } }}>{copied ? <Check size={16} /> : <Copy size={16} />}{t(copied ? 'identity.copied' : 'settings.copyLink')}</DesignButton>}</>}>
      {link && (link.result.url
        ? <>
          <p className="mb-3 break-words">{t('settings.linkManual', {email:link.user.email, time:formatAbsolute(link.result.expiresAt)})}</p>
          <code className="block break-all select-all rounded bg-raised p-4">{link.result.url}</code>
          {copyFailure && <p role="alert" className="field-error mt-3">{t('setup.copyFailed')}</p>}
        </>
        : <p className="break-words">{t('settings.linkEmailed', {email:link.user.email, time:formatAbsolute(link.result.expiresAt)})}</p>)}
    </Dialog>
  </>;
}
