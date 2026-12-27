'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, dateLabel, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LangSwitch, tk, useT } from '@/lib/i18n';
import { usePageTitle } from '@/lib/page-title';
import { Logo } from './InkHelix';
import { DotField } from './Paper';
import { LockIcon } from './StepUp';

const NAV: { href: string; label: string; roles: Role[] }[] = [
  { href: '/client', label: tk('Workspace'), roles: ['OWNER', 'ACCOUNTANT'] },
  { href: '/today', label: tk('Today'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST', 'NURSE'] },
  { href: '/calendar', label: tk('Calendar'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST', 'NURSE'] },
  { href: '/book', label: tk('Book'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST'] },
  { href: '/patients', label: tk('Patients'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST', 'NURSE'] },
  { href: '/inbox', label: tk('WhatsApp'), roles: ['OWNER', 'RECEPTIONIST'] },
  { href: '/reminders', label: tk('Reminders'), roles: ['OWNER', 'RECEPTIONIST'] },
  { href: '/billing', label: tk('Billing'), roles: ['OWNER', 'RECEPTIONIST', 'ACCOUNTANT'] },
  { href: '/simulator', label: tk('Simulator'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST'] },
  { href: '/settings/contacts', label: tk('Contacts'), roles: ['OWNER', 'DOCTOR'] },
  { href: '/settings', label: tk('Settings'), roles: ['OWNER'] },
  { href: '/security', label: tk('Security'), roles: ['OWNER', 'DOCTOR', 'RECEPTIONIST', 'NURSE', 'ACCOUNTANT'] },
];

/**
 * Page frame: masthead, a + rule, the black menu bar, then the page. `hero` is shown big under the
 * menu (the Today screen uses it for its greeting).
 */
export function Shell({ children, hero }: { children: React.ReactNode; hero?: React.ReactNode }) {
  const { session, signOut } = useSession();
  const t = useT();
  const path = usePathname();
  const [alerts, setAlerts] = useState(0);
  const role = session?.role;
  const clinic = session?.clinics.find((c) => c.id === session.clinicId);

  // Poll the inbox for chats that need staff (emergencies, handoffs).
  useEffect(() => {
    if (role !== 'OWNER' && role !== 'RECEPTIONIST') return;
    const load = () => api('/whatsapp/conversations?alerts=true&limit=100').then((c: unknown[]) => setAlerts(c.length)).catch(() => undefined);
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [role]);

  // Each page names itself in the browser tab, so several open tabs can be told apart.
  const section = NAV.filter((n) => path.startsWith(n.href)).sort((a, b) => b.href.length - a.href.length)[0];
  usePageTitle(section ? t(section.label) : null, clinic?.name);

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
  const items = NAV.filter((n) => role && n.roles.includes(role));
  const activeHref = items.find((n) => path.startsWith(n.href))?.href;
  return (
    <div className="relative min-h-screen overflow-x-clip">
      <Backdrop />
      <header className="relative z-10 mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-3 px-4 pt-5 sm:px-6 print:hidden">
        <Link href="/today" className="flex min-w-0 items-center gap-3">
          <Logo />
          <div className="min-w-0 leading-tight">
            <div className="truncate font-heavy text-lg leading-none sm:text-xl">{clinic?.name}</div>
            <div className="mt-1 truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{session.user.name ?? session.user.mobile ?? session.user.email} · {role ? t(ROLE_LABEL[role]) : ''}</div>
          </div>
        </Link>
        <div className="ml-auto flex items-center gap-4 text-[11px] font-semibold uppercase tracking-[0.12em]">
          <LangSwitch tone="sky" />
          {session.clinics.length > 1 && <Link href="/login?switch=1" className="hidden whitespace-nowrap hover:underline sm:inline">{t('Switch clinic')}</Link>}
          <button onClick={signOut} className="btn-primary btn-sm">
            {t('Sign out')}
            <svg aria-hidden viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3" /></svg>
          </button>
        </div>
      </header>
      <div className="relative z-10 mx-auto mt-5 max-w-7xl px-4 sm:px-6 print:hidden"><div className="rule-plus" /></div>
      <NavLinks items={items} activeHref={activeHref} alerts={alerts} />
      <main className="relative z-10">
        <div className="mt-4"><PlanBanner /></div>
        {hero && <div className="animate-page mx-auto max-w-7xl px-4 pt-4 sm:px-6 sm:pt-10">{hero}</div>}
        <div className={`animate-page mx-auto max-w-7xl px-4 pb-16 sm:px-6 print:p-0 ${hero ? 'pt-6 sm:pt-10' : 'pt-6'}`}>{children}</div>
      </main>
    </div>
  );
}

/** The breathing dot field behind every page. */
function Backdrop() {
  return <DotField className="fixed inset-0 z-0 h-full w-full print:hidden" />;
}

/** The menu: a full-width black bar of small uppercase links split by thin rules. Scrolls sideways on phones. */
function NavLinks({ items, activeHref, alerts }: { items: typeof NAV; activeHref?: string; alerts: number }) {
  const t = useT();
  const bar = useRef<HTMLDivElement>(null);
  // Keep the open page's link in view on phones.
  useLayoutEffect(() => {
    const el = bar.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && bar.current) bar.current.scrollLeft = Math.max(0, el.offsetLeft - 16);
  }, [activeHref]);
  return (
    <nav aria-label={t('Menu')} className="relative z-10 mt-5 bg-ink text-void print:hidden">
      <div ref={bar} className="mx-auto flex max-w-7xl overflow-x-auto px-2 [scrollbar-width:none] sm:px-4 [&::-webkit-scrollbar]:hidden">
        {items.map((n, i) => {
          const active = n.href === activeHref;
          return (
            <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined}
              className={`group relative flex shrink-0 items-center gap-2 whitespace-nowrap px-4 py-3.5 text-[11px] font-bold uppercase tracking-[0.14em] transition-colors md:flex-1 md:justify-center xl:gap-1.5 xl:px-1.5 xl:tracking-[0.08em] ${active ? 'text-pop' : 'text-void/80 hover:text-void'}`}>
              {i > 0 && <span aria-hidden className="absolute top-1/2 left-0 h-3.5 w-px -translate-y-1/2 bg-void/25" />}
              <span aria-hidden className={`h-1.5 w-1.5 transition ${active ? 'bg-pop' : 'bg-void/0 group-hover:bg-void/60'}`} />
              {t(n.label)}
              {n.href === '/inbox' && alerts > 0 && (
                <span className="rounded-sm bg-pop px-1.5 py-0.5 text-[10px] font-bold leading-none text-ink">{alerts}</span>
              )}
            </Link>
          );
        })}
      </div>
    </nav>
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
    <div className="mx-auto max-w-7xl px-4 print:hidden">
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-[0.8px] border-ink px-4 py-2 text-sm ${sub.status === 'TRIAL' ? 'bg-surface' : 'bg-pop'}`}>
        <span>{text}</span>
        <Link href="/settings/plan" className="font-medium underline">{t('Plan and billing')}</Link>
      </div>
    </div>
  );
}

/** Header for pages that need a signed-in person but no clinic: platform admin and the staff Security Center. */
export function PlainShell({ title, children }: { title: string; children: React.ReactNode }) {
  const { session, signOut } = useSession();
  const t = useT();
  usePageTitle(title);
  if (!session) return null;
  return (
    <div className="relative min-h-screen overflow-x-clip">
      <Backdrop />
      <header className="relative z-10 mx-auto flex max-w-5xl items-center gap-3 px-4 pt-5 print:hidden">
        <Logo />
        <div className="min-w-0 leading-tight">
          <div className="truncate font-heavy text-lg leading-none">{title}</div>
          <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{session.user.name ?? session.user.mobile?.replace(/^91/, '') ?? session.user.email}</div>
        </div>
        <div className="ml-auto flex items-center gap-4 text-[11px] font-semibold uppercase tracking-[0.12em]">
          <LangSwitch tone="sky" />
          {session.workspace !== 'PATIENT' && <Link href="/security" className="inline-flex items-center gap-1.5 whitespace-nowrap hover:underline"><LockIcon className="h-3 w-3" />{t('Security')}</Link>}
          {session.workspaces.length > 1 && (
            <Link href="/login?switch=1" className="whitespace-nowrap hover:underline">{t('Switch')}</Link>
          )}
          <button onClick={signOut} className="btn-primary btn-sm">{t('Sign out')}</button>
        </div>
      </header>
      <div className="relative z-10 mx-auto mt-5 max-w-5xl px-4 print:hidden"><div className="rule-plus" /></div>
      <main className="relative z-10 mx-auto max-w-5xl px-4 pt-8 pb-12"><div className="animate-page">{children}</div></main>
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return <div role="alert" className="rounded-sm border-[0.8px] border-red-700 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{error}</div>;
}

export const STATUS_STYLE: Record<string, string> = {
  BOOKED: 'border border-ink/60 text-ink',
  CHECKED_IN: 'bg-pop text-ink',
  IN_CONSULTATION: 'bg-ink text-void',
  DONE: 'bg-lime text-ink',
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
