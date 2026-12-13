'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, dateLabel, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LangSwitch, tk, useT } from '@/lib/i18n';

const NAV: { href: string; label: string; roles: Role[] }[] = [
  { href: '/', label: tk('Today'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST', 'NURSE'] },
  { href: '/book', label: tk('Book'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST'] },
  { href: '/patients', label: tk('Patients'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST', 'NURSE'] },
  { href: '/inbox', label: tk('WhatsApp'), roles: ['OWNER', 'RECEPTIONIST'] },
  { href: '/reminders', label: tk('Reminders'), roles: ['OWNER', 'RECEPTIONIST'] },
  { href: '/billing', label: tk('Billing'), roles: ['OWNER', 'RECEPTIONIST', 'ACCOUNTANT'] },
  { href: '/simulator', label: tk('Simulator'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST'] },
  { href: '/settings', label: tk('Settings'), roles: ['OWNER'] },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const { session, signOut } = useSession();
  const t = useT();
  const path = usePathname();
  const [alerts, setAlerts] = useState(0);
  const role = session?.role;
  const clinic = session?.clinics.find((c) => c.id === session.clinicId);

  // Poll the inbox for chats that need staff (emergencies, handoffs).
  useEffect(() => {
    if (role !== 'OWNER' && role !== 'RECEPTIONIST') return;
    const load = () => api('/whatsapp/conversations?alerts=true').then((c: unknown[]) => setAlerts(c.length)).catch(() => undefined);
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [role]);

  if (!session?.clinicId) return null;
  if (clinic?.suspended) {
    return (
      <PlainShell title={clinic.name}>
        <div className="card max-w-lg space-y-2">
          <h1 className="h1">{t('This clinic’s account is paused')}</h1>
          <p className="text-sm text-slate-600">{t('Staff cannot use the app and no WhatsApp messages are sent until it is resumed. Please contact support.')}</p>
        </div>
      </PlainShell>
    );
  }
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b print:hidden border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="grid h-8 w-8 place-items-center rounded-lg bg-brand-600 text-sm font-bold text-white">C</div>
            <div className="leading-tight">
              <div className="text-sm font-semibold">{clinic?.name}</div>
              <div className="text-xs text-slate-500">{session.user.name ?? session.user.mobile} · {role ? t(ROLE_LABEL[role]) : ''}</div>
            </div>
          </div>
          {/* On phones the nav drops to its own full-width row and scrolls sideways. */}
          <nav className="order-last -mx-1 flex w-full gap-1 overflow-x-auto md:order-none md:mx-0 md:w-auto md:flex-1">
            {NAV.filter((n) => role && n.roles.includes(role)).map((n) => {
              const active = n.href === '/' ? path === '/' : path.startsWith(n.href);
              return (
                <Link key={n.href} href={n.href}
                  className={`relative shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium ${active ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100'}`}>
                  {t(n.label)}
                  {n.href === '/inbox' && alerts > 0 && (
                    <span className="ml-1.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">{alerts}</span>
                  )}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-4 md:ml-0">
            <LangSwitch />
            {session.clinics.length > 1 && <Link href="/login?switch=1" className="whitespace-nowrap text-sm text-slate-500 hover:text-slate-800">{t('Switch clinic')}</Link>}
            <Link href="/account" className="text-sm text-slate-500 hover:text-slate-800">{t('Account')}</Link>
            <button onClick={signOut} className="whitespace-nowrap text-sm text-slate-500 hover:text-slate-800">{t('Sign out')}</button>
          </div>
        </div>
      </header>
      <PlanBanner />
      <main className="mx-auto max-w-7xl px-4 py-6 print:p-0">{children}</main>
    </div>
  );
}

/** Owner-only reminder when the trial or paid period is ending or over. Nothing is locked by it. */
function PlanBanner() {
  const { session } = useSession();
  const t = useT();
  const sub = session?.subscription;
  if (!sub || sub.status === 'ACTIVE' || (sub.status === 'TRIAL' && sub.daysLeft > 3)) return null;
  const text =
    sub.status === 'TRIAL' ? t('Your free trial ends on {date}.', { date: dateLabel(sub.endsOn!) })
    : sub.status === 'GRACE' ? t('Your plan ended on {date}. Please pay within {days} days to avoid interruption.', { date: dateLabel(sub.endsOn!), days: sub.daysLeft })
    : t('Your plan has ended. Please pay to keep using the app.');
  return (
    <div className={`print:hidden ${sub.status === 'TRIAL' ? 'bg-sky-50 text-sky-800' : 'bg-amber-50 text-amber-900'}`}>
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
        <span>{text}</span>
        <Link href="/settings/plan" className="font-medium underline">{t('Plan and billing')}</Link>
      </div>
    </div>
  );
}

/** Header for pages that need a signed-in person but no clinic: patient records and platform admin. */
export function PlainShell({ title, children }: { title: string; children: React.ReactNode }) {
  const { session, signOut } = useSession();
  const t = useT();
  if (!session) return null;
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-brand-600 text-sm font-bold text-white">C</div>
          <div className="min-w-0 leading-tight">
            <div className="truncate text-sm font-semibold">{title}</div>
            <div className="text-xs text-slate-500">{session.user.name ?? session.user.mobile.replace(/^91/, '')}</div>
          </div>
          <div className="ml-auto flex items-center gap-4">
            <LangSwitch />
            {(session.clinics.length > 0 || session.platformAdmin) && (
              <Link href="/login?switch=1" className="whitespace-nowrap text-sm text-slate-500 hover:text-slate-800">{t('Switch')}</Link>
            )}
            <button onClick={signOut} className="whitespace-nowrap text-sm text-slate-500 hover:text-slate-800">{t('Sign out')}</button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>;
}

export const STATUS_STYLE: Record<string, string> = {
  BOOKED: 'bg-sky-50 text-sky-700',
  CHECKED_IN: 'bg-amber-50 text-amber-700',
  IN_CONSULTATION: 'bg-violet-50 text-violet-700',
  DONE: 'bg-emerald-50 text-emerald-700',
  NO_SHOW: 'bg-slate-100 text-slate-500',
  CANCELLED: 'bg-slate-100 text-slate-400 line-through',
};

export const STATUS_LABEL: Record<string, string> = {
  BOOKED: tk('Booked'),
  CHECKED_IN: tk('Waiting'),
  IN_CONSULTATION: tk('With doctor'),
  DONE: tk('Done'),
  NO_SHOW: tk('No-show'),
  CANCELLED: tk('Cancelled'),
};

export const ROLE_LABEL: Record<string, string> = {
  OWNER: tk('owner'),
  DOCTOR: tk('doctor'),
  RECEPTIONIST: tk('receptionist'),
  NURSE: tk('nurse'),
  ACCOUNTANT: tk('accountant'),
};
