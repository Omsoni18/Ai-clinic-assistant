import type { NextConfig } from 'next';

// Where the web server forwards /api/* requests. The browser only talks to the web app,
// so the API doesn't need to be reachable from the browser (needed for Codespaces).
const apiInternal = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  reactStrictMode: true,
  // Public addresses that share a page with another: /register is the sign-in page in sign-up
  // mode, and /services is the provider search.
  async redirects() {
    return [
      { source: '/register', destination: '/login?register=1', permanent: false },
      { source: '/services', destination: '/search', permanent: false },
    ];
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiInternal}/:path*` }];
  },
};

export default config;
