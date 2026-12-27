'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LangSwitch, tk, useT } from '@/lib/i18n';
import type { PortalProfile } from '@/lib/portal';
import { usePageTitle } from '@/lib/page-title';
import { Logo } from '@/components/InkHelix';
import { DotField } from '@/components/Paper';
import { FloatingWhatsApp, WhatsAppTargetProvider } from '@/components/FloatingWhatsApp';

type Item = { href: string; label: string; exact?: boolean };

/** Patients: health providers first. No Security Center here: security is enforced on the server, not configured by patients. */
const PATIENT_NAV: Item[] = [
  { href: '/me', label: tk('Dashboard'), exact: true },
  { href: '/me/appointments', label: tk('My Appointments') },
  { href: '/me/book', label: tk('Book Appointment'), exact: true },
  { href: '/me/book?find=1', label: tk('Find Providers') },
  { href: '/me/whatsapp', label: tk('WhatsApp Conversations') },
  { href: '/me/records', label: tk('Health Records') },
  { href: '/me/notifications', label: tk('Notifications') },
  { href: '/me/profile', label: tk('My Profile') },
  { href: '/me/settings', label: tk('Settings') },
];

/** Clients of companies and finance offices. Invoices are their own bills from providers they linked. */
const CLIENT_NAV: Item[] = [
  { href: '/me', label: tk('Dashboard'), exact: true },
  { href: '/me/appointments', label: tk('My Appointments') },
  { href: '/me/book?find=1', label: tk('Services') },
  { href: '/me/book?category=company', label: tk('Companies') },
  { href: '/me/book?category=finance', label: tk('Finance') },
  { href: '/me/whatsapp', label: tk('WhatsApp Conversations') },
  { href: '/me/invoices', label: tk('Invoices') },
  { href: '/me/notifications', label: tk('Notifications') },
  { href: '/me/profile', label: tk('My Profile') },
  { href: '/me/settings', label: tk('Settings') },
];

const Ctx = createContext<{ profile: PortalProfile | null; reload: () => Promise<void> }>({ profile: null, reload: async () => {} });
export const usePortal = () => useContext(Ctx);

/**
 * Frame of the patient/client portal: masthead, the black menu bar (patient or client menu),
 * the page, and a floating WhatsApp button. Each page's data is still checked on the server.
 */
export function PortalShell({ children, hero }: { children: React.ReactNode; hero?: React.ReactNode }) {
  const { session, signOut } = useSession();
  const t = useT();
  const path = usePathname();
  const [profile, setProfile] = useState<PortalProfile | null>(null);
  const reload = useCallback(() => api<PortalProfile>('/portal/profile').then(setProfile).catch(() => undefined), []);
  useEffect(() => { if (session?.workspace === 'PATIENT') reload(); }, [session?.workspace, reload]);

  const section = (profile?.audience === 'client' ? CLIENT_NAV : PATIENT_NAV)
    .filter((n) => !n.href.includes('?') && (n.exact ? path === n.href : path.startsWith(n.href)))[0];
  usePageTitle(section ? t(section.label) : null);

  if (!session || session.workspace !== 'PATIENT') return null;
  const nav = profile?.audience === 'client' ? CLIENT_NAV : PATIENT_NAV;
  const search = typeof window !== 'undefined' ? window.location.search : '';
  const active = (n: Item) => {
    const [p, q] = n.href.split('?');
    if (q) return path === p && search.includes(q);
    return n.exact ? path === p && (p !== '/me/book' || !search) : path.startsWith(p);
  };

  return (
    <Ctx.Provider value={{ profile, reload }}>
      <WhatsAppTargetProvider>
        <div className="relative min-h-screen overflow-x-clip">
          <DotField className="fixed inset-0 z-0 h-full w-full print:hidden" />
          <header className="relative z-10 mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-3 px-4 pt-5 sm:px-6 print:hidden">
            <Link href="/me" className="flex min-w-0 items-center gap-3">
              <Logo />
              <div className="min-w-0 leading-tight">
                <div className="truncate font-heavy text-lg leading-none sm:text-xl">AI Clinic Assistant</div>
                <div className="mt-1 truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
                  {(profile?.name ?? session.user.name) || (session.user.mobile?.replace(/^91/, '') ?? session.user.email)} · {profile?.audience === 'client' ? t('Client portal') : t('Patient portal')}
                </div>
              </div>
            </Link>
            <div className="ml-auto flex items-center gap-4 text-[11px] font-semibold uppercase tracking-[0.12em]">
              <LangSwitch tone="sky" />
              <Link href="/" className="hidden whitespace-nowrap hover:underline sm:inline">{t('Public site')}</Link>
              {session.workspaces.length > 1 && <Link href="/login?switch=1" className="whitespace-nowrap hover:underline">{t('Switch')}</Link>}
              <button onClick={signOut} className="btn-primary btn-sm">
                {t('Logout')}
                <svg aria-hidden viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3" /></svg>
              </button>
            </div>
          </header>
          <div className="relative z-10 mx-auto mt-5 max-w-7xl px-4 sm:px-6 print:hidden"><div className="rule-plus" /></div>
          <PortalNav items={nav} active={active} />
          <main className="relative z-10">
            {hero && <div className="animate-page mx-auto max-w-7xl px-4 pt-6 sm:px-6 sm:pt-10">{hero}</div>}
            <div className={`animate-page mx-auto max-w-7xl px-4 pb-24 sm:px-6 ${hero ? 'pt-8' : 'pt-6'}`}>{children}</div>
          </main>
          <FloatingWhatsApp
            label={(p) => (p ? t('WhatsApp {name}', { name: p.name }) : t('WhatsApp support'))}
            providerText={(name) => t('Hello {name}, I have a question about my appointment.', { name })}
            supportText={t('Hello, I need help with AI Clinic Assistant.')} />
        </div>
      </WhatsAppTargetProvider>
    </Ctx.Provider>
  );
}

function PortalNav({ items, active }: { items: Item[]; active: (n: Item) => boolean }) {
  const t = useT();
  const bar = useRef<HTMLDivElement>(null);
  const current = items.find(active)?.href;
  useLayoutEffect(() => {
    // Keep the open page's link in view on narrow screens, without moving a bar that already shows it.
    const b = bar.current;
    const el = b?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!b || !el) return;
    const box = b.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left < box.left) b.scrollLeft -= box.left - r.left + 16;
    else if (r.right > box.right) b.scrollLeft += r.right - box.right + 16;
  }, [current]);
  return (
    <nav aria-label={t('Portal')} className="relative z-10 mt-5 bg-ink text-void print:hidden">
      <div ref={bar} className="mx-auto flex max-w-7xl overflow-x-auto px-2 [scrollbar-width:none] sm:px-4 [&::-webkit-scrollbar]:hidden">
        {items.map((n, i) => {
          const on = n.href === current;
          return (
            <Link key={n.href} href={n.href} aria-current={on ? 'page' : undefined}
              className={`group relative flex shrink-0 items-center gap-2 whitespace-nowrap px-4 py-3.5 text-[11px] font-bold uppercase tracking-[0.14em] transition-colors xl:flex-1 xl:justify-center xl:gap-1.5 xl:px-1.5 xl:tracking-[0.06em] ${on ? 'text-pop' : 'text-void/80 hover:text-void'}`}>
              {i > 0 && <span aria-hidden className="absolute top-1/2 left-0 h-3.5 w-px -translate-y-1/2 bg-void/25" />}
              <span aria-hidden className={`h-1.5 w-1.5 transition ${on ? 'bg-pop' : 'bg-void/0 group-hover:bg-void/60'}`} />
              {t(n.label)}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/** A framed section with a small uppercase title, as on the clinic workspace. */
export function Panel({ title, action, children, className = '' }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`border-[0.8px] border-ink bg-void/90 ${className}`}>
      <div className="flex items-center justify-between gap-3 border-b-[0.8px] border-ink/30 px-4 py-3">
        <h2 className="text-[11px] font-bold uppercase tracking-[0.16em]">{title}</h2>
        {action}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

/** Big page title in the editorial style. */
export function PageTitle({ kicker, title, note }: { kicker?: string; title: string; note?: string }) {
  return (
    <div className="space-y-3">
      {kicker && <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">{kicker}</div>}
      <h1 className="font-heavy text-[clamp(2.4rem,9vw,4.5rem)] leading-[0.88] tracking-tight">{title}</h1>
      {note && <p className="max-w-2xl text-sm text-slate-600">{note}</p>}
    </div>
  );
}
