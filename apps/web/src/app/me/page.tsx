'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { tk, useT } from '@/lib/i18n';
import { type AppointmentsResponse, NOTIFICATION_TEXT, type PortalNotification, waHref, type WhatsAppThread } from '@/lib/portal';
import { ErrorNote } from '@/components/Shell';
import { AppointmentCard } from '@/components/portal/AppointmentCard';
import { LinkClinics, type Links } from '@/components/portal/LinkClinics';
import { Panel, PortalShell, usePortal } from '@/components/portal/PortalShell';
import { CardsSkeleton, EmptyState, LinesSkeleton } from '@/components/States';

const QUICK: { href: string; label: string; no: string }[] = [
  { href: '/me/book?category=doctor', label: tk('Find a Doctor'), no: '01' },
  { href: '/me/book?category=hospital', label: tk('Find a Hospital'), no: '02' },
  { href: '/me/book?category=clinic', label: tk('Find a Clinic'), no: '03' },
  { href: '/me/book?category=company', label: tk('Find a Company'), no: '04' },
  { href: '/me/book?category=finance', label: tk('Find a Finance Office'), no: '05' },
  { href: '/nearby', label: tk('Nearby Services'), no: '06' },
  { href: '/me/appointments', label: tk('My Appointments'), no: '07' },
  { href: '/me/whatsapp', label: tk('WhatsApp Conversations'), no: '08' },
];

/** The patient/client main page after signing in: appointments, booking, providers and messages. */
export default function Dashboard() {
  return <PortalShell><Body /></PortalShell>;
}

function Body() {
  const t = useT();
  const { profile } = usePortal();
  const [appts, setAppts] = useState<AppointmentsResponse | null>(null);
  const [notes, setNotes] = useState<PortalNotification[] | null>(null);
  const [wa, setWa] = useState<WhatsAppThread[] | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  // "Records found for your number" sits above the overview; wait for it so nothing is pushed down later.
  const [linksKnown, setLinksKnown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which parts could not be read: only those stop showing a placeholder.
  const [failed, setFailed] = useState<Record<string, boolean>>({});

  const load = useCallback(() => {
    const part = (name: string, read: Promise<unknown>) => read.catch((e) => { setError(e.message); setFailed((f) => ({ ...f, [name]: true })); });
    return Promise.all([
      part('appts', api<AppointmentsResponse>('/portal/appointments').then(setAppts)),
      part('notes', api<PortalNotification[]>('/portal/notifications').then(setNotes)),
      part('wa', api<{ conversations: WhatsAppThread[] }>('/portal/whatsapp').then((r) => setWa(r.conversations))),
      part('links', api<Links>('/portal/links').then(setLinks).finally(() => setLinksKnown(true))),
    ]);
  }, []);
  useEffect(() => { load(); }, [load]);

  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  const greeting = hour < 12 ? t('Good morning') : hour < 17 ? t('Good afternoon') : t('Good evening');
  const upcoming = appts?.appointments.filter((a) => a.upcoming) ?? [];
  const s = appts?.summary;

  return (
    <div className="space-y-8">
      {/* A. Welcome */}
      <section className="grid gap-6 lg:grid-cols-[1.4fr_1fr] lg:items-end">
        <div className="space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">{greeting}</div>
          <h1 className="font-heavy text-[clamp(2.6rem,10vw,5.5rem)] leading-[0.85] tracking-tight">{profile?.name ?? t('Welcome')}</h1>
          <p className="text-sm text-slate-600">
            {profile ? (profile.mobile ? `+91 ${profile.mobile.replace(/^91/, '')}` : profile.email) : ''}
            {profile && profile.people.length > 0 && <> · {t('Records for')}: {[...new Set(profile.people.map((p) => p.name))].join(', ')}</>}
            {' · '}<Link href="/me/profile" className="underline">{t('My Profile')}</Link>
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Link href="/me/book" className="btn-primary px-5 py-3 text-sm" data-testid="add-appointment">+ {t('Add New Appointment')}</Link>
            <Link href="/me/appointments" className="btn-secondary">{t('My Appointments')}</Link>
            <Link href="/me/whatsapp" className="btn-secondary">{t('WhatsApp Conversations')}</Link>
          </div>
        </div>
        <Panel title={t('Notifications')} action={<Link href="/me/notifications" className="text-[11px] font-semibold uppercase tracking-[0.12em] hover:underline">{t('All')} →</Link>}>
          {notes === null ? !failed.notes && <LinesSkeleton /> : notes.length === 0 ? <p className="text-sm text-slate-500">{t('Nothing new.')}</p> : (
            <ul className="space-y-2 text-sm">
              {notes.slice(0, 3).map((n) => (
                <li key={n.id} className="flex items-start gap-2"><span aria-hidden className="mt-1.5 h-1.5 w-1.5 shrink-0 bg-ink" />
                  <span><span className="font-medium">{t(NOTIFICATION_TEXT[n.kind] ?? n.kind)}</span> · {n.clinic}<span className="block text-xs text-muted">{dateLabel(n.at)} {timeIST(n.at)}</span></span></li>
              ))}
            </ul>
          )}
        </Panel>
      </section>

      <ErrorNote error={error} />
      {links && links.available.length > 0 && <LinkClinics available={links.available} onLinked={load} />}

      {!linksKnown ? <CardsSkeleton n={2} box="h-64" /> : <>
      {/* B. Appointment overview */}
      <section aria-label={t('Appointment overview')} className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {([['upcoming', tk('Upcoming'), s?.upcoming], ['pending', tk('Pending'), s?.pending], ['confirmed', tk('Confirmed'), s?.confirmed], ['completed', tk('Completed'), s?.completed], ['cancelled', tk('Cancelled'), s?.cancelled]] as const).map(([key, label, n]) => (
          <Link key={key} href={`/me/appointments?show=${key}`} className="border-[0.8px] border-ink bg-void/90 p-3 transition hover:-translate-y-0.5 hover:shadow-[4px_4px_0_0_#0a0a0a]">
            <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t(label)}</div>
            <div className="mt-1 font-heavy text-3xl tabular-nums leading-none">{n ?? '–'}</div>
          </Link>
        ))}
      </section>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1.5fr_1fr]">
        {/* C. My appointments */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
            <h2 className="font-heavy text-3xl leading-none">{t('My Appointments')}</h2>
            <Link href="/me/appointments" className="text-[11px] font-semibold uppercase tracking-[0.12em] hover:underline">{t('All appointments')} →</Link>
          </div>
          {appts === null ? !failed.appts && <LinesSkeleton /> : upcoming.length === 0 ? (
            <EmptyState icon="calendar" framed title={t('No upcoming appointments.')} action={<Link href="/me/book" className="btn-primary">+ {t('Add New Appointment')}</Link>}>
              {t('Book with a doctor, clinic, hospital, diagnostic centre, company or finance office.')}
            </EmptyState>
          ) : (
            <div className="space-y-3">{upcoming.slice(0, 3).map((a) => <AppointmentCard key={a.id} a={a} onChanged={load} />)}</div>
          )}
        </section>

        <div className="space-y-8">
          {/* E. Quick actions */}
          <Panel title={t('Quick actions')}>
            <div className="grid grid-cols-2 gap-2">
              {QUICK.map((q) => (
                <Link key={q.href} href={q.href} className="group flex items-center justify-between gap-2 border-[0.8px] border-ink/50 bg-surface px-3 py-2.5 text-[12px] font-semibold transition hover:border-ink hover:bg-pop">
                  <span>{t(q.label)}</span><span aria-hidden className="font-mono text-[10px] text-ink/70">{q.no}</span>
                </Link>
              ))}
            </div>
          </Panel>

          {/* WhatsApp Conversations */}
          <Panel title={t('WhatsApp Conversations')} action={<Link href="/me/whatsapp" className="text-[11px] font-semibold uppercase tracking-[0.12em] hover:underline">{t('Open')} →</Link>}>
            {wa === null ? !failed.wa && <LinesSkeleton /> : wa.length === 0 ? (
              <p className="text-sm text-slate-600">{t('Providers you book with appear here, with their WhatsApp number.')}</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {wa.slice(0, 4).map((c) => {
                  const href = waHref(c.provider.whatsapp, t('Hello {name}, I have a question about my appointment.', { name: c.provider.name }));
                  const last = c.messages[c.messages.length - 1];
                  return (
                    <li key={c.provider.id} className="flex items-center justify-between gap-2">
                      <span className="min-w-0"><span className="block truncate font-semibold">{c.provider.name}</span>
                        <span className="block truncate text-xs text-muted">{last ? last.text : c.provider.whatsapp ? `+${c.provider.whatsapp}` : t('No WhatsApp number registered')}</span></span>
                      {href && <a href={href} target="_blank" rel="noopener noreferrer" className="btn-secondary btn-sm shrink-0">{t('Chat')}</a>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </div>
      </div>
      </>}
    </div>
  );
}
