/**
 * Which pages are public and which workspace a private page belongs to. Plain data with no React,
 * so the web server's proxy (src/proxy.ts) and the pages share one list.
 *
 * These checks only decide what to show and where to send people. The API checks the session,
 * the workspace and the role on every call, so a screen opened by hand still gets nothing.
 */

export type WorkspaceKind = 'CLINIC' | 'PATIENT' | 'ADMIN';

/** Sign-in pages: always open, never sent anywhere else first. */
const AUTH_PAGES = ['/login', '/register', '/verify'];
/** The public website: homepage, directory, profiles and info pages. Never sent to /login. */
const PUBLIC_SITE = [
  '/doctors', '/clinics', '/hospitals', '/companies', '/finance', '/services', '/nearby', '/search', '/listing',
  '/appointment', '/about', '/contact', '/list-your-organization', '/terms', '/privacy',
];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export const isPublicPath = (path: string) =>
  path === '/' || AUTH_PAGES.some((p) => under(path, p)) || PUBLIC_SITE.some((p) => under(path, p));

/**
 * Which workspaces may open a private page. The patient/client portal is /me, platform admin is
 * /admin, the Security Center is for staff and admins, and every other private page is a clinic
 * (business) page. Null for public pages.
 */
export function workspacesFor(path: string): WorkspaceKind[] | null {
  if (isPublicPath(path)) return null;
  if (under(path, '/me')) return ['PATIENT'];
  if (under(path, '/admin')) return ['ADMIN'];
  if (under(path, '/security')) return ['CLINIC', 'ADMIN'];
  return ['CLINIC'];
}

/** True when a session in this workspace may open this page (public pages: always). */
export function pageAllows(path: string, workspace: WorkspaceKind | null | undefined): boolean {
  const allowed = workspacesFor(path);
  return !allowed || (!!workspace && allowed.includes(workspace));
}

const BASE = 'https://same-site.invalid';

/**
 * A "come back here after signing in" address, kept only when it is a page on this site. Anything
 * that could leave the site (//evil.example, /\evil.example, https://…, encoded tricks) or loop
 * back to sign-in is dropped, so it can never be used as an open redirect.
 */
export function safeNext(next: string | null | undefined): string | null {
  if (!next || next.length > 512) return null;
  if (!next.startsWith('/') || next.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(next)) return null;
  let u: URL;
  try { u = new URL(next, BASE); } catch { return null; }
  if (u.origin !== BASE) return null;
  if (under(u.pathname, '/login') || under(u.pathname, '/register') || under(u.pathname, '/api')) return null;
  return `${u.pathname}${u.search}${u.hash}`;
}

/** The sign-in page, asking to come back to `next` afterwards when that is a safe address. */
export function loginUrl(next?: string | null, extra?: Record<string, string>): string {
  const q = new URLSearchParams();
  const safe = safeNext(next);
  if (safe && safe !== '/') q.set('next', safe);
  for (const [k, v] of Object.entries(extra ?? {})) q.set(k, v);
  const s = q.toString();
  return s ? `/login?${s}` : '/login';
}
