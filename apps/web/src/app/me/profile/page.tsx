'use client';

import { useEffect, useState } from 'react';
import { api, dateLabel } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { CATEGORY_LABEL } from '@/lib/portal';
import { ErrorNote } from '@/components/Shell';
import { Panel, PageTitle, PortalShell, usePortal } from '@/components/portal/PortalShell';
import { CardsSkeleton } from '@/components/States';

/** My name, my number and email, the people on it and the providers I am linked to. */
export default function ProfilePage() {
  return <PortalShell><Body /></PortalShell>;
}

function Body() {
  const t = useT();
  const { profile, reload } = usePortal();
  const [name, setName] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setName(profile?.name ?? ''); }, [profile?.name]);
  if (!profile) return <div className="space-y-6"><PageTitle title={t('My Profile')} /><CardsSkeleton box="h-64" /></div>;
  return (
    <div className="space-y-6">
      <PageTitle title={t('My Profile')} />
      <ErrorNote error={error} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t('About you')}>
          <form className="space-y-3" onSubmit={async (e) => {
            e.preventDefault(); setError(null); setSaved(false);
            try { await api('/portal/profile', { method: 'PUT', json: { name } }); await reload(); setSaved(true); } catch (err) { setError((err as Error).message); }
          }}>
            <label className="block"><span className="label">{t('Your name')}</span><input className="input max-w-sm" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
            {profile.mobile && <p className="text-sm"><span className="label">{t('Mobile number')}</span>+91 {profile.mobile.replace(/^91/, '')}{profile.mobileVerified && <span className="text-xs text-muted"> · {t('verified')}</span>}</p>}
            {profile.email && <p className="text-sm"><span className="label">{t('Email address')}</span>{profile.email}</p>}
            <p className="text-xs text-muted">{t('Member since {date}', { date: dateLabel(profile.memberSince) })}</p>
            <button className="btn-primary btn-sm" disabled={name.trim().length < 2}>{t('Save')}</button>
            {saved && <span role="status" className="ml-2 text-sm text-emerald-800">{t('Saved.')}</span>}
          </form>
        </Panel>
        <Panel title={t('People and providers')}>
          {profile.people.length === 0 ? <p className="text-sm text-slate-600">{t('No linked records yet.')}</p> : (
            <ul className="space-y-1 text-sm">{profile.people.map((p, i) => <li key={i}><span className="font-semibold">{p.name}</span> · {p.provider}</li>)}</ul>
          )}
          {profile.providers.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-1.5">{profile.providers.map((p) => <li key={p.id} className="border-[0.8px] border-ink/50 px-2 py-0.5 text-xs">{p.name} · {t(CATEGORY_LABEL[p.category])}</li>)}</ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
