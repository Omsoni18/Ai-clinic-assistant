'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api, type Role } from './api';
import { isPublicPath, loginUrl, pageAllows } from './routes';
import { useLang } from './i18n';
import { isClinic } from './specialties';
import { StepUpDialog } from '@/components/StepUp';
import { FrameSkeleton } from '@/components/States';

export type WorkspaceOption =
  | {
      kind: 'CLINIC'; clinicId: string; name: string; role: Role; isDoctor: boolean; suspended: boolean; specialty: string;
      /** The login portal that opens it. Hospital and clinic need the organisation's access code. */
      portal: 'hospital' | 'clinic' | 'client'; needsCode: boolean;
    }
  | { kind: 'PATIENT'; clinics: number }
  | { kind: 'ADMIN'; role: PlatformRole; mfaEnrolled: boolean };
export type PlatformRole = 'SUPPORT' | 'BILLING' | 'SECURITY' | 'SUPER';
/** The five choices on the login page. Choosing one is a request; the server decides what opens. */
export type Portal = 'patient' | 'client' | 'hospital' | 'clinic' | 'admin';

export interface Session {
  /** mobile is null for someone who registered with only an email. */
  user: { id: string; mobile: string | null; name: string | null; email?: string | null };
  /** How sign-in codes are sent right now: sms, or email until SMS is set up. */
  codeChannel?: 'sms' | 'email';
  workspaces: WorkspaceOption[];
  workspace: 'CLINIC' | 'PATIENT' | 'ADMIN' | null;
  clinics: { id: string; name: string; role: Role; suspended?: boolean; specialty?: string }[];
  platformAdmin?: boolean;
  platformRole?: PlatformRole | null;
  mfa: { enabled: boolean; verified: boolean; required: boolean };
  subscription?: { plan: string; status: 'TRIAL' | 'ACTIVE' | 'GRACE' | 'EXPIRED'; endsOn: string | null; daysLeft: number } | null;
  doctorId: string | null;
  clinicId: string | null;
  role: Role | null;
  /** Which login portal the open workspace belongs to. */
  portal?: Portal | null;
  accessCodeVerified?: boolean;
  /** First admin sign-in: the administrator access code still has to be issued. */
  adminAccessCodeSetupRequired?: boolean;
}

const Ctx = createContext<{ session: Session | null; refresh: () => Promise<Session | null>; signOut: () => void } | null>(null);

export { isPublicPath } from './routes';

/** Tells the site's other open tabs that this browser signed out (or in), so they follow at once. */
const AUTH_CHANNEL = 'aica-auth';
/** Set just before the redirect after signing out; the homepage shows the note once and removes it. */
export const LOGGED_OUT_FLAG = 'aica:logged-out';
/** Browser storage that is only a convenience and stays after signing out: the chosen language. */
const KEEP_LOCAL = ['lang'];

/**
 * Removes everything this site keeps in the browser except the language: per-tab caches (the
 * last queue seen, drafts), recent searches and anything older versions stored, such as a role or
 * token. Nothing in browser storage is ever used to decide where a person may go.
 */
export function clearClientData() {
  try { sessionStorage.clear(); } catch { /* blocked */ }
  try {
    for (const k of Object.keys(localStorage)) if (!KEEP_LOCAL.includes(k)) localStorage.removeItem(k);
  } catch { /* blocked */ }
  // Copies of pages kept by a service worker or the Cache API, if any were ever added.
  try { if ('caches' in window) caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))).catch(() => {}); } catch { /* unsupported */ }
}

/** This tab's own id, so it ignores its own messages (another channel object in the same tab hears them). */
const TAB_ID = Math.random().toString(36).slice(2);
function broadcast(type: 'logout' | 'login') {
  try { const c = new BroadcastChannel(AUTH_CHANNEL); c.postMessage({ type, from: TAB_ID }); c.close(); } catch { /* old browser */ }
}

/** Leaves for the public homepage with a fresh page load, so no signed-in screen or state survives. */
function goHomeSignedOut(note: boolean) {
  clearClientData();
  if (note) { try { sessionStorage.setItem(LOGGED_OUT_FLAG, '1'); } catch { /* blocked */ } }
  window.location.replace('/');
}

/** Where each kind of person lands after signing in. Pages still check on the server. */
export function homeFor(s: Pick<Session, 'workspace' | 'role' | 'doctorId'>): string {
  if (s.workspace === 'PATIENT') return '/me';
  if (s.workspace === 'ADMIN') return '/admin';
  if (s.role === 'OWNER' && !s.doctorId) return '/client';
  if (s.role === 'ACCOUNTANT') return '/client';
  return '/today';
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const router = useRouter();
  const path = usePathname();
  const isPublic = isPublicPath(path);

  // Who is signed in, the workspace and the role come only from the server (the cookie cannot be
  // read here). Nothing stored in the browser is used for this.
  const refresh = useCallback(async () => {
    try {
      const s = await api<Session>('/auth/me');
      setSession(s);
      return s;
    } catch {
      setSession(null);
      return null;
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Other tabs: signing out in one signs out all; signing in elsewhere is picked up. Coming back to
  // a tab, or to a page the browser restored from its back/forward cache, asks the server again.
  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(AUTH_CHANNEL);
      channel.onmessage = (e) => {
        if (e.data?.from === TAB_ID) return;
        if (e.data?.type === 'logout') {
          setSession(null);
          if (!isPublicPath(window.location.pathname)) goHomeSignedOut(false);
        } else if (e.data?.type === 'login') refresh();
      };
    } catch { /* old browser: the visibility check below still catches it */ }
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted && !isPublicPath(window.location.pathname)) window.location.reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onShow);
    return () => {
      channel?.close();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onShow);
    };
  }, [refresh]);

  // Wording follows the open business's kind (patient/doctor for clinics, client/consultant and so on for others).
  const { setKind } = useLang();
  const kind = session?.clinics.find((c) => c.id === session.clinicId)?.specialty ?? null;
  useEffect(() => { if (!isPublic) setKind(kind); }, [kind, isPublic, setKind]);

  // Private pages need a verified session whose workspace may open them. Screens are only a
  // convenience: every call is checked again on the server.
  const allowed = !!session && !session.mfa.required && pageAllows(path, session.workspace)
    && !(session.workspace === 'ADMIN' && !session.accessCodeVerified);
  useEffect(() => {
    if (!ready || isPublic) return;
    const here = `${path}${window.location.search}`;
    if (!session) { router.replace(loginUrl(here)); return; }
    if (session.mfa.required) { router.replace(loginUrl(here, { mfa: '1' })); return; }
    if (!session.workspace) { router.replace(loginUrl(here, { switch: '1' })); return; }
    // Admin opened but the administrator access code not yet issued: finish that first.
    if (session.workspace === 'ADMIN' && !session.accessCodeVerified) { router.replace('/login/admin'); return; }
    // Signed in, but this page belongs to another workspace: say so on the sign-in page, which
    // offers this person's own workspaces (and opens this page if one of them may).
    if (!pageAllows(path, session.workspace)) router.replace(loginUrl(here, { denied: '1' }));
  }, [ready, session, isPublic, router, path]);

  const signOut = useCallback(() => {
    // Ends the session on the server and clears its cookies, so the token cannot be reused, then
    // tells other tabs and goes to the public homepage (never back to a dashboard or to sign-in).
    api('/auth/logout', { method: 'POST' }).catch(() => {}).finally(() => {
      setSession(null);
      broadcast('logout');
      goHomeSignedOut(true);
    });
  }, []);

  // Nothing private is drawn until the server has confirmed the session may see this page.
  if (!isPublic && (!ready || !allowed)) return <FrameSkeleton />;
  return (
    <Ctx.Provider value={{ session, refresh, signOut }}>
      {children}
      {session && <StepUpDialog />}
    </Ctx.Provider>
  );
}

/** Call after a successful sign-in so other open tabs pick up the new session. */
export const announceSignIn = () => broadcast('login');

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useSession outside provider');
  return c;
}

export const can = (role: Role | null | undefined, ...roles: Role[]) => !!role && (role === 'OWNER' || roles.includes(role));

/** The open business's kind, and whether it is a medical clinic (prescriptions, vitals, health history). */
export function useBusiness() {
  const { session } = useSession();
  const specialty = session?.clinics.find((c) => c.id === session.clinicId)?.specialty ?? null;
  return { specialty, clinical: isClinic(specialty) };
}
