'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { tk, useT } from '@/lib/i18n';
import type { AppointmentsResponse, PortalAppointment } from '@/lib/portal';
import { ErrorNote } from '@/components/Shell';
import { AppointmentCard } from '@/components/portal/AppointmentCard';
import { PageTitle, PortalShell } from '@/components/portal/PortalShell';
import { CardsSkeleton, EmptyState } from '@/components/States';

const TABS: { key: string; label: string; match: (a: PortalAppointment) => boolean }[] = [
  { key: 'all', label: tk('All'), match: () => true },
  { key: 'upcoming', label: tk('Upcoming'), match: (a) => a.upcoming },
  { key: 'pending', label: tk('Pending'), match: (a) => a.bucket === 'pending' },
  { key: 'confirmed', label: tk('Confirmed'), match: (a) => a.bucket === 'confirmed' },
  { key: 'completed', label: tk('Completed'), match: (a) => a.bucket === 'completed' },
  { key: 'cancelled', label: tk('Cancelled'), match: (a) => a.bucket === 'cancelled' },
];

/** Every appointment of mine, at every provider, with reschedule, cancel and contact. */
export default function MyAppointments() {
  return <PortalShell><Suspense><List /></Suspense></PortalShell>;
}

function List() {
  const t = useT();
  const params = useSearchParams();
  const [tab, setTab] = useState(TABS.some((x) => x.key === params.get('show')) ? params.get('show')! : 'all');
  const [data, setData] = useState<AppointmentsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<AppointmentsResponse>('/portal/appointments').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const current = TABS.find((x) => x.key === tab) ?? TABS[0];
  const shown = data?.appointments.filter(current.match) ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <PageTitle title={t('My Appointments')} note={t('Pending means booked and not yet confirmed. Confirmed means you confirmed it or have checked in.')} />
        <Link href="/me/book" className="btn-primary px-5 py-3">+ {t('Add New Appointment')}</Link>
      </div>
      <div role="tablist" aria-label={t('Show')} className="flex flex-wrap border-[0.8px] border-ink text-[11px] font-bold uppercase tracking-[0.12em]">
        {TABS.map((x, i) => {
          const n = data ? data.appointments.filter(x.match).length : null;
          return (
            <button key={x.key} role="tab" aria-selected={tab === x.key} onClick={() => setTab(x.key)}
              className={`flex-1 px-3 py-2.5 ${i > 0 ? 'border-l-[0.8px] border-ink' : ''} ${tab === x.key ? 'bg-ink text-void' : 'hover:bg-pop'}`}>
              {t(x.label)}{n !== null ? ` · ${n}` : ''}
            </button>
          );
        })}
      </div>
      <ErrorNote error={error} />
      {data === null ? !error && <CardsSkeleton n={2} grid="gap-3 lg:grid-cols-2" box="h-52" /> : shown.length === 0 ? (
        <EmptyState icon="calendar" framed title={data.appointments.length ? t('No appointments here.') : t('No appointments yet')}
          action={data.appointments.length ? <button className="btn-secondary" onClick={() => setTab('all')}>{t('All appointments')}</button> : <Link href="/me/book" className="btn-primary">+ {t('Add New Appointment')}</Link>}>
          {!data.appointments.length && t('Book with a doctor, clinic, hospital, diagnostic centre, company or finance office.')}
        </EmptyState>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">{shown.map((a) => <AppointmentCard key={a.id} a={a} onChanged={load} />)}</div>
      )}
    </div>
  );
}
