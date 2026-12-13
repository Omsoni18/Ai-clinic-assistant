import { NextResponse, type NextRequest } from 'next/server';

/**
 * The API reads the user's address from X-Forwarded-For. A browser can send that header
 * itself, and the web server passes /api calls straight through, so it is dropped here unless
 * the site runs behind a load balancer or reverse proxy that sets it (WEB_TRUST_FORWARDED_FOR=true).
 */
export function proxy(req: NextRequest) {
  if (process.env.WEB_TRUST_FORWARDED_FOR === 'true') return NextResponse.next();
  const headers = new Headers(req.headers);
  for (const h of ['x-forwarded-for', 'x-real-ip', 'forwarded']) headers.delete(h);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: '/api/:path*' };
