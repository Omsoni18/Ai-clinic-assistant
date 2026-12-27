import { NextResponse, type NextRequest } from 'next/server';
import { isPublicPath, loginUrl } from './lib/routes';

/** The API's HttpOnly session cookie. Only its presence is checked here; the API verifies it. */
const SESSION_COOKIES = ['__Host-cs_session', 'cs_session']; // the first over HTTPS, the second on http://localhost

/**
 * The session cookie is visible to this server only when the browser talks to the API through
 * /api on the same site (the default). With an API on another address the pages still check
 * the session in the browser, and the API checks every call.
 */
const sameSiteApi = !process.env.NEXT_PUBLIC_API_URL || process.env.NEXT_PUBLIC_API_URL.startsWith('/');

/**
 * Runs before every page and API call.
 *
 * Pages: a private page opened without a session goes straight to /login, which brings the person
 * back afterwards (only to a page on this site). Private pages are never stored by the browser or
 * a shared proxy, so Back after signing out asks the server again instead of showing an old copy.
 * Public pages and /login are always served as they are, signed in or not.
 *
 * API: the API reads the user's address from X-Forwarded-For. A browser can send that header
 * itself, and the web server passes /api calls straight through, so it is dropped here unless the
 * site runs behind a load balancer or reverse proxy that sets it (WEB_TRUST_FORWARDED_FOR=true).
 */
export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (path === '/api' || path.startsWith('/api/')) {
    if (process.env.WEB_TRUST_FORWARDED_FOR === 'true') return NextResponse.next();
    const headers = new Headers(req.headers);
    for (const h of ['x-forwarded-for', 'x-real-ip', 'forwarded']) headers.delete(h);
    return NextResponse.next({ request: { headers } });
  }

  if (isPublicPath(path)) return NextResponse.next();

  if (sameSiteApi && !SESSION_COOKIES.some((c) => req.cookies.get(c)?.value)) {
    const to = new URL(loginUrl(`${path}${req.nextUrl.search}`), req.url);
    const res = NextResponse.redirect(to);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
  }
  const res = NextResponse.next();
  res.headers.set('Cache-Control', 'private, no-store, max-age=0');
  // Private pages (dashboards, admin) are never listed by search engines.
  res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return res;
}

export const config = {
  // Everything except Next's own files and static assets (anything with a file extension).
  matcher: ['/api/:path*', '/((?!_next/|.*\\.[A-Za-z0-9]+$).*)'],
};
