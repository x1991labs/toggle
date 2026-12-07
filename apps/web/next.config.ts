import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

const config: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@x1991/ui', '@x1991/toggle-engine', '@x1991/toggle-sdk'],
  experimental: {
    // Keep visited workspace pages in the client router cache for a short while
    // so going back and forth doesn't wait on the server. The pages are client
    // components that load their own data, so nothing stale is shown from here.
    staleTimes: { dynamic: 30 },
  },
  async rewrites() {
    return [
      { source: '/docs/:slug*.md', destination: '/docs/raw/:slug*.md' },
      { source: '/guides/:slug*.md', destination: '/guides/raw/:slug*.md' },
    ];
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default config;
