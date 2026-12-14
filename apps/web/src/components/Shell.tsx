'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, dateLabel, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LangSwitch, tk, useT } from '@/lib/i18n';
import { Logo, Sky } from './Sky';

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

/**
 * Page frame: the coloured band with the menu, then the page. `hero` is shown on the band in white,
 * under the menu (the Today screen uses it for its greeting).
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
  const items = NAV.filter((n) => role && n.roles.includes(role));
  const activeHref = items.find((n) => (n.href === '/' ? path === '/' : path.startsWith(n.href)))?.href;
  return (
    <div className="min-h-screen">
      <Sky className="pb-14 text-white print:hidden sm:pb-20">
        <header className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-3 px-4 pt-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <Logo />
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[15px] font-extrabold">{clinic?.name}</div>
              <div className="truncate text-xs text-white/85">{session.user.name ?? session.user.mobile} · {role ? t(ROLE_LABEL[role]) : ''}</div>
            </div>
          </div>
          <NavPill items={items} activeHref={activeHref} alerts={alerts} />
          <div className="ml-auto flex items-center gap-3 text-sm font-semibold text-white/85 md:ml-0">
            <LangSwitch tone="sky" />
            {session.clinics.length > 1 && <Link href="/login?switch=1" className="whitespace-nowrap hover:text-white">{t('Switch clinic')}</Link>}
            <Link href="/account" className="hover:text-white">{t('Account')}</Link>
            <button onClick={signOut} className="whitespace-nowrap hover:text-white">{t('Sign out')}</button>
          </div>
        </header>
        {hero && <div className="mx-auto max-w-7xl px-4 pt-6">{hero}</div>}
      </Sky>
      <PlanBanner />
      <main className={`mx-auto max-w-7xl px-4 pb-10 print:p-0 ${hero ? '-mt-10 sm:-mt-14' : 'pt-2'}`}>{children}</main>
    </div>
  );
}

/** The menu: a frosted pill with a white marker that slides to the open page. Scrolls sideways on phones. */
function NavPill({ items, activeHref, alerts }: { items: typeof NAV; activeHref?: string; alerts: number }) {
  const t = useT();
  const refs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const [mark, setMark] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = activeHref ? refs.current[activeHref] : null;
    const place = () => setMark(el ? { left: el.offsetLeft, width: el.offsetWidth } : null);
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [activeHref, t]);
  return (
    <nav className="order-last -mx-1 w-full overflow-x-auto md:order-none md:mx-0 md:w-auto md:flex-1">
      <div className="glass-dark relative inline-flex gap-0.5 rounded-full p-1">
        {mark && (
          <span aria-hidden className="absolute top-1 bottom-1 rounded-full bg-white shadow-[0_6px_16px_-6px_rgb(30_27_58_/_0.45)] transition-all duration-300 ease-out"
            style={{ left: mark.left, width: mark.width }} />
        )}
        {items.map((n) => {
          const active = n.href === activeHref;
          return (
            <Link key={n.href} href={n.href} ref={(el) => { refs.current[n.href] = el; }}
              aria-current={active ? 'page' : undefined}
              className={`relative z-10 flex shrink-0 items-center whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-bold transition-colors ${active ? 'text-ink' : 'text-white/90 hover:text-white'}`}>
              {t(n.label)}
              {n.href === '/inbox' && alerts > 0 && (
                <span className="ml-1.5 rounded-full bg-pink-500 px-1.5 py-0.5 text-[10px] font-extrabold text-white">{alerts}</span>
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
    <div className={`print:hidden ${sub.status === 'TRIAL' ? 'bg-brand-50 text-brand-700' : 'bg-amber-50 text-amber-900'}`}>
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
      <Sky className="pb-14 text-white print:hidden sm:pb-20">
        <header className="mx-auto flex max-w-5xl items-center gap-3 px-4 pt-4">
          <Logo />
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[15px] font-extrabold">{title}</div>
            <div className="text-xs text-white/85">{session.user.name ?? session.user.mobile.replace(/^91/, '')}</div>
          </div>
          <div className="ml-auto flex items-center gap-3 text-sm font-semibold text-white/85">
            <LangSwitch tone="sky" />
            {(session.clinics.length > 0 || session.platformAdmin) && (
              <Link href="/login?switch=1" className="whitespace-nowrap hover:text-white">{t('Switch')}</Link>
            )}
            <button onClick={signOut} className="whitespace-nowrap hover:text-white">{t('Sign out')}</button>
          </div>
        </header>
      </Sky>
      <main className="mx-auto max-w-5xl px-4 pt-2 pb-10">{children}</main>
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{error}</div>;
}

export const STATUS_STYLE: Record<string, string> = {
  BOOKED: 'bg-slate-100 text-slate-600',
  CHECKED_IN: 'bg-pink-100 text-pink-700',
  IN_CONSULTATION: 'bg-violet-100 text-violet-700',
  DONE: 'bg-emerald-100 text-emerald-700',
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
