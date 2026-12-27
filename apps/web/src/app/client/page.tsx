'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { tk, useT } from '@/lib/i18n';
import { ErrorNote, ROLE_LABEL, Shell } from '@/components/Shell';
import { Spotlight } from '@/components/Paper';
import { LockIcon } from '@/components/StepUp';
import { CardsSkeleton } from '@/components/States';

interface Overview {
  clinic: { name: string; city: string | null; specialty: string | null };
  role: string;
  clinician: boolean;
  areas: { software: boolean; finance: boolean; health: boolean };
}

const AREAS = [
  {
    key: 'software', no: '01', href: '/client/software', title: tk('Software'),
    text: tk('Your plan, usage, staff, integrations and help requests.'),
    who: tk('Owner'),
    items: [tk('Plan and upgrades'), tk('Usage'), tk('Integrations'), tk('Support tickets')],
  },
  {
    key: 'finance', no: '02', href: '/client/finance', title: tk('Finance'),
    text: tk('Patient bills, collections and refunds. What you pay us is kept apart.'),
    who: tk('Owner and accountant'),
    items: [tk('Collections'), tk('Refunds'), tk('Receipts'), tk('Subscription invoices')],
  },
  {
    key: 'health', no: '03', href: '/client/health', title: tk('Health'),
    text: tk('Doctors, branches, today’s appointments and follow-ups.'),
    who: tk('Owner, doctors and care staff'),
    items: [tk('Doctors'), tk('Branches'), tk('Appointments'), tk('Follow-ups')],
  },
] as const;

/**
 * The clinic workspace: three separate areas. Each card opens only if this person's role in the
 * clinic allows it; the server checks again on every call. Owning the subscription never opens
 * patient records: those follow the care relationship.
 */
export default function ClientWorkspace() {
  const t = useT();
  const { session } = useSession();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<Overview>('/client').then(setData).catch((e) => setError(e.message)); }, []);

  const hero = (
    <div className="space-y-3">
      <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
        {data ? `${data.clinic.name}${data.clinic.city ? ` · ${data.clinic.city}` : ''} · ${t(ROLE_LABEL[data.role] ?? data.role)}` : '\u00a0'}
      </div>
      <h1 className="font-heavy text-[clamp(2.75rem,13vw,6rem)] leading-[0.85] tracking-tight">{t('Workspace')}</h1>
      <p className="max-w-xl text-sm text-slate-600">{t('Three areas, each with its own permissions. Open what your role allows.')}</p>
    </div>
  );

  return (
    <Shell hero={hero}>
      <ErrorNote error={error} />
      {!data ? !error && <CardsSkeleton n={3} grid="gap-4 md:grid-cols-3" box="h-72" /> : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            {AREAS.map((a, i) => {
              const open = data.areas[a.key];
              const body = (
                <div className="flex h-full flex-col gap-4 p-5">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="font-heavy text-4xl leading-none tracking-tight">{t(a.title)}</h2>
                    {open ? <span aria-hidden className="text-2xl transition group-hover:translate-x-1">→</span> : <LockIcon className="h-4 w-4" />}
                  </div>
                  <p className="text-sm text-slate-600">{t(a.text)}</p>
                  <ul className="mt-auto space-y-1 border-t border-dashed border-ink/40 pt-3 text-[11px] font-semibold uppercase tracking-[0.12em]">
                    {a.items.map((x) => <li key={x} className="flex items-center gap-2"><span aria-hidden className="h-1 w-1 bg-ink" />{t(x)}</li>)}
                  </ul>
                  <div className="text-[10px] uppercase tracking-[0.14em] text-muted">
                    {open ? t('For: {who}', { who: t(a.who) }) : t('Not available for your role')}
                  </div>
                </div>
              );
              return (
                <div key={a.key} className="animate-rise" style={{ animationDelay: `${i * 70}ms` }}>
                  <Spotlight label={t('Area')} no={a.no} className={open ? '' : 'opacity-60'} inner="h-full">
                    {open ? (
                      <Link href={a.href} className="group block h-full min-h-[260px] transition hover:bg-pop/40 focus-visible:bg-pop/40 focus-visible:outline-none">{body}</Link>
                    ) : (
                      <div aria-disabled className="min-h-[260px]">{body}</div>
                    )}
                  </Spotlight>
                </div>
              );
            })}
          </div>

          <section className="mt-8 grid gap-4 md:grid-cols-[2fr_1fr]">
            <div className="flex items-start gap-3 border-[0.8px] border-ink bg-surface p-4 text-sm">
              <LockIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1">
                <div className="font-semibold">{t('Patient records are not part of this workspace')}</div>
                <p className="text-slate-600">
                  {data.clinician
                    ? t('You see clinical records of the patients you treat. Others need emergency access with a reason, which is recorded.')
                    : t('Owning the clinic account does not open patient records. They open only for the doctor treating the patient, and for nurses taking vitals.')}
                </p>
              </div>
            </div>
            <Link href="/security" className="group flex items-center justify-between gap-3 border-[0.8px] border-ink bg-ink p-4 text-void transition hover:bg-steel">
              <span>
                <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-void/70">{t('Security Center')}</span>
                <span className="mt-1 block font-semibold">{session?.mfa.enabled ? t('Authenticator on') : t('Turn on the authenticator app')}</span>
              </span>
              <span aria-hidden className="text-xl transition group-hover:translate-x-1">→</span>
            </Link>
          </section>
        </>
      )}
    </Shell>
  );
}
