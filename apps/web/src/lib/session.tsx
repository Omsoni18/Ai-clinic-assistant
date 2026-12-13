'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api, getToken, type Role, setToken } from './api';

interface Session {
  user: { id: string; mobile: string; name: string | null };
  clinics: { id: string; name: string; role: Role; suspended?: boolean }[];
  platformAdmin?: boolean;
  subscription?: { plan: string; status: 'TRIAL' | 'ACTIVE' | 'GRACE' | 'EXPIRED'; endsOn: string | null; daysLeft: number } | null;
  doctorId: string | null;
  clinicId: string | null;
  role: Role | null;
}

const Ctx = createContext<{ session: Session | null; refresh: () => Promise<void>; signOut: () => void } | null>(null);

const PUBLIC = ['/login', '/verify'];
/** Pages for a signed-in person who has no clinic picked: patients and platform admins. */
const NO_CLINIC = ['/me', '/admin'];

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const router = useRouter();
  const path = usePathname();
  const isPublic = PUBLIC.some((p) => path.startsWith(p));
  const noClinic = NO_CLINIC.some((p) => path.startsWith(p));

  const refresh = useCallback(async () => {
    const token = getToken();
    if (!token) {
      setSession(null);
      setReady(true);
      return;
    }
    // Clinic and role come from the server, which reads them fresh for this session.
    setSession(await api('/auth/me'));
    setReady(true);
  }, []);

  useEffect(() => {
    refresh().catch(() => setReady(true));
  }, [refresh]);

  useEffect(() => {
    if (!ready || isPublic) return;
    if (!session || (!session.clinicId && !noClinic)) router.replace('/login');
  }, [ready, session, isPublic, noClinic, router]);

  const signOut = () => {
    // End the session on the server too, so this token cannot be reused.
    api('/auth/logout', { method: 'POST' }).catch(() => {});
    setToken(null);
    setSession(null);
    router.replace('/login');
  };

  if (!ready && !isPublic) return <div className="p-8 text-sm text-slate-500">Loading…</div>;
  return <Ctx.Provider value={{ session, refresh, signOut }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useSession outside provider');
  return c;
}

export const can = (role: Role | null | undefined, ...roles: Role[]) => !!role && (role === 'OWNER' || roles.includes(role));
