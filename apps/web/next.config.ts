import type { NextConfig } from 'next';

// Where the web server forwards /api/* requests. The browser only talks to the web app,
// so the API doesn't need to be reachable from the browser (needed for Codespaces).
const apiInternal = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const isDev = process.env.NODE_ENV !== 'production';

/** Where the browser may send API calls: this site, plus the API's own address if it is elsewhere. */
function apiOrigin(): string {
  const url = process.env.NEXT_PUBLIC_API_URL ?? '/api';
  try {
    return url.startsWith('/') ? '' : new URL(url).origin;
  } catch {
    return '';
  }
}

/**
 * Content Security Policy: what a page may load. Scripts, styles, fonts and API calls come from
 * this site only; images also from OpenStreetMap map tiles. Nothing may frame the site, plugins
 * are off, and forms post only here. Next.js needs inline scripts for its page data, and the dev
 * server needs eval, so those are allowed (eval in development only).
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org",
  "font-src 'self' data:",
  `connect-src 'self' ${apiOrigin()}${isDev ? ' ws: wss:' : ''}`.trim(),
  "media-src 'self' blob:",
  "frame-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // The microphone is for doctor dictation and location for "near me"; nothing else is allowed.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(self), payment=(), usb=(), interest-cohort=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  ...(isDev ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

const config: NextConfig = {
  reactStrictMode: true,
  // Do not advertise the framework, and never ship source maps to browsers.
  poweredByHeader: false,
  // server.mjs compresses every answer (Brotli, or gzip for old browsers); Next.js itself only does gzip.
  compress: false,
  productionBrowserSourceMaps: false,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // Sign-in pages for staff and administrators are not for search engines.
      { source: '/register', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
      { source: '/login/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
    ];
  },
  // Old addresses that still work: registering used to be /login?register=1, and /services is the
  // provider search.
  async redirects() {
    return [
      { source: '/login', has: [{ type: 'query', key: 'register', value: '1' }], destination: '/register', permanent: false },
      { source: '/services', destination: '/search', permanent: false },
    ];
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiInternal}/:path*` }];
  },
};

export default config;
