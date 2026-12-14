'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, dateLabel, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LangSwitch, tk, useT } from '@/lib/i18n';
import { InkHelix, Logo } from './InkHelix';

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
    <div className="relative min-h-screen overflow-x-clip">
      <InkBackdrop tall={!!hero} />
      <header className="relative z-10 mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 gap-y-3 px-4 pt-5 print:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <Logo />
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[15px] font-semibold">{clinic?.name}</div>
            <div className="truncate text-xs text-muted">{session.user.name ?? session.user.mobile} · {role ? t(ROLE_LABEL[role]) : ''}</div>
          </div>
        </div>
        <NavLinks items={items} activeHref={activeHref} alerts={alerts} />
        <div className="ml-auto flex items-center gap-3 rounded-full bg-void/70 py-1 pr-3 pl-1 text-sm text-muted backdrop-blur-sm md:ml-0">
          <LangSwitch tone="sky" />
          {session.clinics.length > 1 && <Link href="/login?switch=1" className="whitespace-nowrap hover:text-ink">{t('Switch clinic')}</Link>}
          <Link href="/account" className="hover:text-ink">{t('Account')}</Link>
          <button onClick={signOut} className="whitespace-nowrap hover:text-ink">{t('Sign out')}</button>
        </div>
      </header>
      <div className="relative z-10 mt-4"><PlanBanner /></div>
      {hero && <div className="relative z-10 mx-auto max-w-7xl px-4 pt-8 sm:pt-12">{hero}</div>}
      <main className={`relative z-10 mx-auto max-w-7xl px-4 pb-12 print:p-0 ${hero ? 'pt-8' : 'pt-6'}`}>{children}</main>
    </div>
  );
}

/** The helix behind the top of the page. Taller on the Today screen, smaller and to the side elsewhere. */
function InkBackdrop({ tall }: { tall: boolean }) {
  return (
    <div aria-hidden className={`pointer-events-none absolute inset-x-0 top-0 z-0 [mask-image:linear-gradient(to_bottom,black_55%,transparent)] print:hidden ${tall ? 'h-[620px]' : 'h-[300px]'}`}>
      <InkHelix className="absolute top-0 right-0 h-full w-full opacity-60 sm:opacity-100 lg:w-[65%]" x={tall ? 0.62 : 0.97} xSmall={0.95} top={tall ? -0.05 : 0.3} radius={tall ? 72 : 46} turns={tall ? 1.6 : 1} />
    </div>
  );
}

/** The menu: plain links with a glowing green line that slides under the open page. Scrolls sideways on phones. */
function NavLinks({ items, activeHref, alerts }: { items: typeof NAV; activeHref?: string; alerts: number }) {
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
      <div className="relative inline-flex gap-1 pb-2">
        {mark && (
          <span aria-hidden className="absolute bottom-0.5 h-0.5 rounded-full bg-brand-500 shadow-[0_0_12px_rgb(62_240_143)] transition-all duration-300 ease-out"
            style={{ left: mark.left + 10, width: mark.width - 20 }} />
        )}
        {items.map((n) => {
          const active = n.href === activeHref;
          return (
            <Link key={n.href} href={n.href} ref={(el) => { refs.current[n.href] = el; }}
              aria-current={active ? 'page' : undefined}
              className={`relative z-10 flex shrink-0 items-center whitespace-nowrap rounded-full px-2.5 py-1.5 text-sm transition-colors ${active ? 'font-semibold text-ink' : 'text-muted hover:text-ink'}`}>
              {t(n.label)}
              {n.href === '/inbox' && alerts > 0 && (
                <span className="ml-1.5 rounded-full bg-lime-ink px-1.5 py-0.5 text-[10px] font-bold text-void">{alerts}</span>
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
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-full border px-4 py-2 text-sm backdrop-blur ${sub.status === 'TRIAL' ? 'border-brand-500/30 bg-brand-50/70 text-brand-700' : 'border-amber-200 bg-amber-50/80 text-amber-900'}`}>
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
    <div className="relative min-h-screen overflow-x-clip">
      <InkBackdrop tall={false} />
      <header className="relative z-10 mx-auto flex max-w-5xl items-center gap-3 px-4 pt-5 print:hidden">
        <Logo />
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[15px] font-semibold">{title}</div>
          <div className="text-xs text-muted">{session.user.name ?? session.user.mobile.replace(/^91/, '')}</div>
        </div>
        <div className="ml-auto flex items-center gap-3 rounded-full bg-void/70 py-1 pr-3 pl-1 text-sm text-muted backdrop-blur-sm">
          <LangSwitch tone="sky" />
          {(session.clinics.length > 0 || session.platformAdmin) && (
            <Link href="/login?switch=1" className="whitespace-nowrap hover:text-ink">{t('Switch')}</Link>
          )}
          <button onClick={signOut} className="whitespace-nowrap hover:text-ink">{t('Sign out')}</button>
        </div>
      </header>
      <main className="relative z-10 mx-auto max-w-5xl px-4 pt-8 pb-12">{children}</main>
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{error}</div>;
}

export const STATUS_STYLE: Record<string, string> = {
  BOOKED: 'bg-[#9aa7ff] text-void',
  CHECKED_IN: 'bg-lime-ink text-void',
  IN_CONSULTATION: 'bg-brand-500 text-void',
  DONE: 'bg-slate-200 text-slate-600',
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
