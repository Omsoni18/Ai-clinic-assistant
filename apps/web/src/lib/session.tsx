'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api, getToken, type Role, setToken } from './api';

interface Session {
  user: { id: string; mobile: string; name: string | null };
  clinics: { id: string; name: string; role: Role }[];
  doctorId: string | null;
  clinicId: string | null;
  role: Role | null;
}

const Ctx = createContext<{ session: Session | null; refresh: () => Promise<void>; signOut: () => void } | null>(null);

function decode(token: string): { clinicId?: string; role?: Role } {
  try {
    return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return {};
  }
}

const PUBLIC = ['/login', '/verify'];

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const router = useRouter();
  const path = usePathname();
  const isPublic = PUBLIC.some((p) => path.startsWith(p));

  const refresh = useCallback(async () => {
    const token = getToken();
    if (!token) {
      setSession(null);
      setReady(true);
      return;
    }
    const me = await api('/auth/me');
    const { clinicId, role } = decode(token);
    setSession({ ...me, clinicId: clinicId ?? null, role: role ?? null });
    setReady(true);
  }, []);

  useEffect(() => {
    refresh().catch(() => setReady(true));
  }, [refresh]);

  useEffect(() => {
    if (!ready || isPublic) return;
    if (!session || !session.clinicId) router.replace('/login');
  }, [ready, session, isPublic, router]);

  const signOut = () => {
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
