'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { LangSwitch, useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { ErrorNote } from '@/components/Shell';
import { LinkClinics, type Links } from '@/components/portal/LinkClinics';
import { Panel, PageTitle, PortalShell, usePortal } from '@/components/portal/PortalShell';
import { CardsSkeleton } from '@/components/States';

/**
 * Portal settings: language, which providers' records show here, and signing out elsewhere.
 * No security configuration lives here; sign-in protection is enforced by the server.
 */
export default function SettingsPage() {
  return <PortalShell><Body /></PortalShell>;
}

function Body() {
  const t = useT();
  const { signOut } = useSession();
  const { reload } = usePortal();
  const [links, setLinks] = useState<Links | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => api<Links>('/portal/links').then(setLinks).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<unknown>) => { setError(null); setNote(null); try { await fn(); } catch (e) { setError((e as Error).message); } };

  return (
    <div className="space-y-6">
      <PageTitle title={t('Settings')} />
      <ErrorNote error={error} />
      {note && <p role="status" className="text-sm text-emerald-800">{note}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t('Language')}><LangSwitch tone="sky" /></Panel>
        <Panel title={t('Sign out')}>
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary btn-sm" onClick={() => run(async () => { await api('/auth/sessions/others', { method: 'DELETE' }); setNote(t('Signed out on your other devices.')); })}>{t('Sign out on other devices')}</button>
            <button className="btn-primary btn-sm" onClick={signOut}>{t('Logout')}</button>
          </div>
        </Panel>
      </div>
      {!links && !error && <CardsSkeleton n={1} grid="" box="h-56" />}
      {links && links.available.length > 0 && <LinkClinics available={links.available} onLinked={async () => { await load(); await reload(); }} />}
      {links && <Panel title={t('Linked providers')}>
        {links.linked.length === 0 ? <p className="text-sm text-slate-600">{t('No linked records yet.')}</p> : (
          <ul className="divide-y divide-ink/15 text-sm">
            {links.linked.map((c) => (
              <li key={c.clinicId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><span className="font-semibold">{c.name}</span>{c.city ? ` · ${c.city}` : ''}</span>
                <button className="btn btn-sm" onClick={() => run(async () => { await api(`/portal/links/${c.clinicId}`, { method: 'DELETE' }); await load(); await reload(); })}>{t('Unlink')}</button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">{t('Unlinking hides that provider’s records here and withdraws your consent. The provider keeps its own records.')}</p>
      </Panel>}
    </div>
  );
}
