/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  async redirects() {
    return [
      {
        source: '/',
        destination: '/overview',
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        // HTML documents must never be cached: App Router shells are
        // prerendered at build time and reference content-hashed
        // /_next/static chunks, so a cached shell 404s after every redeploy.
        // Next only adds its own `s-maxage=31536000` in sendRenderResult when
        // Cache-Control is not already set, so pre-setting `no-store` here
        // wins. `/_next/*` is excluded so static assets keep
        // `public, max-age=31536000, immutable`, and `/api/*` is excluded so
        // proxied API responses keep their own cache headers.
        source: '/((?!_next/)(?!api/).*)',
        headers: [{ key: 'Cache-Control', value: 'no-store' }],
      },
    ];
  },
  async rewrites() {
    const apiBase = process.env.INTERNAL_API_URL || 'http://localhost:3010';
    return [
      {
        source: '/api/:path*',
        destination: `${apiBase}/api/:path*`,
      },
    ];
  },
};

module.exports = nextConfig;
