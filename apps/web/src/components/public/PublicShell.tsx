'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ClinicIcon } from '@/components/InkHelix';
import { DotField } from '@/components/Paper';
import { homeFor, LOGGED_OUT_FLAG, useSession } from '@/lib/session';
import { Assistant } from './Assistant';
import { FloatingWhatsApp, WhatsAppTargetProvider } from '@/components/FloatingWhatsApp';

export const NAV = [
  { href: '/', label: 'Home' },
  { href: '/doctors', label: 'Find Doctors' },
  { href: '/hospitals', label: 'Hospitals' },
  { href: '/clinics', label: 'Clinics' },
  { href: '/companies', label: 'Companies' },
  { href: '/finance', label: 'Finance Offices' },
  { href: '/nearby', label: 'Nearby Services' },
  { href: '/about', label: 'About' },
  { href: '/contact', label: 'Contact' },
];

export function Brand({ light = false }: { light?: boolean }) {
  return (
    <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="AI Clinic Assistant home">
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-md ${light ? 'bg-white text-teal' : 'bg-teal text-white'} shadow-[3px_3px_0_0_#9fe3cf]`}>
        <ClinicIcon className="h-[18px] w-[18px]" />
      </span>
      <span className={`whitespace-nowrap text-[15px] font-extrabold tracking-tight ${light ? 'text-white' : 'text-ink'}`}>AI Clinic Assistant</span>
    </Link>
  );
}

/** Where a signed-in person's workspace is. */
function useWorkspaceHref() {
  const { session } = useSession();
  if (!session || session.mfa.required) return null;
  if (!session.workspace && !session.clinicId) return '/login?switch=1';
  return homeFor(session);
}

/** "You have successfully logged out.", shown once on the page reached right after signing out. */
function LoggedOutNote() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try { if (!sessionStorage.getItem(LOGGED_OUT_FLAG)) return; } catch { return; }
    setShow(true);
    // Removed a moment later (not at once), so a re-mount still finds it; it shows once only.
    const id = setTimeout(() => { try { sessionStorage.removeItem(LOGGED_OUT_FLAG); } catch { /* blocked */ } }, 500);
    return () => clearTimeout(id);
  }, []);
  useEffect(() => {
    if (!show) return;
    const id = setTimeout(() => setShow(false), 6000);
    return () => clearTimeout(id);
  }, [show]);
  if (!show) return null;
  return (
    <div role="status" className="fixed inset-x-0 top-20 z-50 flex justify-center px-4">
      <div className="flex items-center gap-3 rounded-full border border-teal/30 bg-white px-4 py-2 text-sm font-medium text-ink shadow-lg">
        <span aria-hidden className="text-teal">✓</span>
        You have successfully logged out.
        <button type="button" className="ml-1 text-slate-500 hover:text-ink" aria-label="Dismiss" onClick={() => setShow(false)}>×</button>
      </div>
    </div>
  );
}

/** Frame for every public page: sticky header with a mobile menu, the page, footer and the assistant. */
export function PublicShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const workspace = useWorkspaceHref();
  useEffect(() => { setOpen(false); }, [path]);
  const active = (href: string) => (href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`));

  return (
    <WhatsAppTargetProvider>
    <div className="pub relative min-h-screen overflow-x-clip bg-[#f6f8f7] text-ink">
      <DotField className="pointer-events-none fixed inset-0 h-full w-full opacity-60" />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2">Skip to content</a>
      <header className="sticky top-0 z-40 border-b border-ink/10 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 sm:px-6">
          <Brand />
          <nav aria-label="Main" className="ml-2 hidden flex-1 items-center xl:flex">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} aria-current={active(n.href) ? 'page' : undefined}
                className={`whitespace-nowrap rounded-full px-2 py-1.5 text-[13px] font-medium transition ${active(n.href) ? 'bg-teal text-white' : 'text-slate-700 hover:bg-mint hover:text-teal'}`}>
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto hidden items-center gap-2 md:flex">
            {workspace ? (
              <Link href={workspace} className="pub-btn-primary">My dashboard</Link>
            ) : (
              <>
                <Link href="/login" className="whitespace-nowrap rounded-full px-2 py-1.5 text-[13px] font-semibold text-ink hover:text-teal">Login</Link>
                <Link href="/register" className="whitespace-nowrap rounded-full px-2 py-1.5 text-[13px] font-semibold text-ink hover:text-teal">Register</Link>
              </>
            )}
            <Link href="/list-your-organization" className="pub-btn-ghost">List Your Organization</Link>
          </div>
          <button type="button" className="ml-auto grid h-10 w-10 place-items-center rounded-full border border-ink/15 bg-white xl:hidden md:ml-2"
            aria-expanded={open} aria-controls="mobile-menu" aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen((o) => !o)}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
            </svg>
          </button>
        </div>
        {open && (
          <div id="mobile-menu" className="border-t border-ink/10 bg-white px-4 pb-5 pt-2 xl:hidden">
            <nav aria-label="Mobile" className="grid gap-1 sm:grid-cols-2">
              {NAV.map((n) => (
                <Link key={n.href} href={n.href} className={`rounded-lg px-3 py-2.5 text-sm font-medium ${active(n.href) ? 'bg-teal text-white' : 'hover:bg-mint'}`}>{n.label}</Link>
              ))}
            </nav>
            <div className="mt-3 grid grid-cols-2 gap-2 md:hidden">
              {workspace ? <Link href={workspace} className="pub-btn-primary col-span-2">My dashboard</Link> : (
                <>
                  <Link href="/login" className="pub-btn-ghost">Login</Link>
                  <Link href="/register" className="pub-btn-ghost">Register</Link>
                </>
              )}
              <Link href="/list-your-organization" className="pub-btn-primary col-span-2">List Your Organization</Link>
            </div>
          </div>
        )}
      </header>
      <LoggedOutNote />
      {/* At least a screen tall, so the footer stays below the fold while results load. */}
      <main id="main" className="relative z-10 min-h-screen"><div className="animate-page">{children}</div></main>
      <Footer />
      <Assistant />
      <FloatingWhatsApp
        label={(p) => (p ? `WhatsApp ${p.name}` : 'WhatsApp support')}
        providerText={(name) => `Hello ${name}, I found your profile on AI Clinic Assistant. I would like to enquire about an appointment.`}
        supportText="Hello, I need help with AI Clinic Assistant." />
    </div>
    </WhatsAppTargetProvider>
  );
}

function Footer() {
  return (
    <footer className="relative z-10 mt-20 bg-teal-deep text-white">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <Brand light />
          <p className="mt-4 max-w-sm text-sm text-white/70">Find verified doctors, clinics, hospitals, companies and finance offices, contact them directly and book appointments.</p>
          <p className="mt-4 max-w-sm text-xs text-white/70">Our assistant helps you find and contact providers. It does not give medical advice, diagnoses or prescriptions. In an emergency call 108 or 112.</p>
        </div>
        <FooterCol title="Discover" links={[['Find Doctors', '/doctors'], ['Hospitals', '/hospitals'], ['Clinics', '/clinics'], ['Companies', '/companies'], ['Finance Offices', '/finance'], ['Nearby Services', '/nearby']]} />
        <FooterCol title="For organizations" links={[['List Your Organization', '/list-your-organization'], ['Login', '/login'], ['Register', '/register?as=business']]} />
        <FooterCol title="Platform" links={[['About', '/about'], ['Contact', '/contact'], ['Search', '/search'], ['Terms', '/terms'], ['Privacy', '/privacy']]} />
      </div>
      <div className="border-t border-white/10">
        <div className="mx-auto flex max-w-7xl flex-wrap justify-between gap-2 px-4 py-5 text-xs text-white/70 sm:px-6">
          <span>© {new Date().getFullYear()} AI Clinic Assistant</span>
          <span>Listings are shown only after verification by the platform.</span>
        </div>
      </div>
    </footer>
  );
}

function FooterCol({ title, links }: { title: string; links: [string, string][] }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-mint-strong">{title}</div>
      <ul className="mt-3 space-y-2 text-sm">
        {links.map(([l, h]) => <li key={h}><Link href={h} className="text-white/80 hover:text-white">{l}</Link></li>)}
      </ul>
    </div>
  );
}
