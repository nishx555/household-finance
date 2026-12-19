/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  // A separate build dir lets a long-running preview `next dev` coexist with
  // `next build`/Playwright runs without corrupting each other's cache.
  // eslint-disable-next-line no-undef -- process is available in the Node build runtime
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // Linting runs from the repo root (`npm run lint`), not during `next build`.
  eslint: { ignoreDuringBuilds: true },
  // Same-origin reverse proxy for the API so the httpOnly session cookie flows
  // without cross-origin/CORS issues. The web client calls /api/* (default BASE)
  // and these rewrites forward to the API server. API_PROXY_TARGET defaults to
  // the local dev API; in the compose/NAS stack set it to http://api:3001.
  async rewrites() {
    // eslint-disable-next-line no-undef -- process is available in the Node build runtime
    const target = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3001";
    return [{ source: "/api/:path*", destination: `${target}/:path*` }];
  },
};

export default nextConfig;
