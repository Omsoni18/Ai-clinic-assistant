'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api, type Role } from './api';
import { useLang } from './i18n';
import { isClinic } from './specialties';
import { StepUpDialog } from '@/components/StepUp';

export type WorkspaceOption =
  | { kind: 'CLINIC'; clinicId: string; name: string; role: Role; isDoctor: boolean; suspended: boolean; specialty: string }
  | { kind: 'PATIENT'; clinics: number }
  | { kind: 'ADMIN'; role: PlatformRole; mfaEnrolled: boolean };
export type PlatformRole = 'SUPPORT' | 'BILLING' | 'SECURITY' | 'SUPER';

export interface Session {
  user: { id: string; mobile: string; name: string | null };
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
}

const Ctx = createContext<{ session: Session | null; refresh: () => Promise<Session | null>; signOut: () => void } | null>(null);

const PUBLIC = ['/login', '/verify'];
/** The public website: homepage, directory, profiles and info pages. Never sent to /login. */
const PUBLIC_SITE = ['/doctors', '/clinics', '/hospitals', '/companies', '/finance', '/nearby', '/search', '/listing', '/appointment', '/about', '/contact', '/list-your-organization', '/terms', '/privacy'];
export const isPublicPath = (path: string) => path === '/' || PUBLIC.some((p) => path.startsWith(p)) || PUBLIC_SITE.some((p) => path === p || path.startsWith(`${p}/`));
/** Pages that need a signed-in person but no clinic: the patient/client portal, platform admins, the staff Security Center. */
const NO_CLINIC: { prefix: string; workspace: Session['workspace'] | 'ANY' }[] = [
  { prefix: '/me', workspace: 'PATIENT' },
  { prefix: '/admin', workspace: 'ADMIN' },
  { prefix: '/security', workspace: 'ANY' },
];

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
  const page = NO_CLINIC.find((p) => path.startsWith(p.prefix));

  // Who is signed in comes from the server (the cookie cannot be read here).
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

  // Wording follows the open business's kind (patient/doctor for clinics, client/consultant and so on for others).
  const { setKind } = useLang();
  const kind = session?.clinics.find((c) => c.id === session.clinicId)?.specialty ?? null;
  useEffect(() => { if (!isPublic) setKind(kind); }, [kind, isPublic, setKind]);

  // Screens are only a convenience: every call is checked again on the server.
  useEffect(() => {
    if (!ready || isPublic) return;
    // Signing in is asked for only here, when a private page is opened; the person comes back to it after.
    if (!session || session.mfa.required) { router.replace(session?.mfa.required ? '/login?mfa=1' : `/login?next=${encodeURIComponent(path)}`); return; }
    // Security settings are for staff and administrators; the patient/client portal has none.
    if (page?.prefix === '/security' && session.workspace === 'PATIENT') { router.replace('/me'); return; }
    if (page) {
      if (page.workspace !== 'ANY' && session.workspace !== page.workspace) router.replace('/login?switch=1');
    } else if (!session.clinicId) router.replace('/login?switch=1');
  }, [ready, session, isPublic, page, router, path]);

  const signOut = () => {
    // Ends the session on the server and clears the cookie, so it cannot be reused.
    api('/auth/logout', { method: 'POST' }).catch(() => {}).finally(() => {
      setSession(null);
      router.replace('/');
    });
  };

  if (!ready && !isPublic) return <div className="p-8 text-sm text-slate-500">Loading…</div>;
  return (
    <Ctx.Provider value={{ session, refresh, signOut }}>
      {children}
      {session && <StepUpDialog />}
    </Ctx.Provider>
  );
}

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
