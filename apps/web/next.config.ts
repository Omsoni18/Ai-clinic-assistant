import type { NextConfig } from 'next';

// Where the web server forwards /api/* requests. The browser only talks to the web app,
// so the API doesn't need to be reachable from the browser (needed for Codespaces).
const apiInternal = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  reactStrictMode: true,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiInternal}/:path*` }];
  },
};

export default config;
