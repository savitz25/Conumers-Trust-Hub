import type { NextConfig } from 'next';
import { withSentryConfig } from '@sentry/nextjs/config';

const nextConfig: NextConfig = {
  // Prefer trailingSlash false + host redirects handled at edge (Vercel www primary).
  trailingSlash: false,
  images: {
    formats: ['image/avif', 'image/webp'],
  },
  async headers() {
    const privateHeaders = [
      { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
      { key: 'Vary', value: 'Cookie' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ];
    // Chrome sends Origin:null on form POSTs from no-referrer documents, which
    // Ask /my/specialist-continue and hub /arrive reject. strict-origin sends
    // only scheme+host, never the path or query, so a mint nonce cannot leak
    // through Referer. Apply it only on pages that host the specialist handoff
    // forms, the post-sign-in restart page, and the mint relay.
    const handoffHeaders = privateHeaders.map((header) =>
      header.key === 'Referrer-Policy' ? { ...header, value: 'strict-origin' } : header,
    );
    const handoffFormPages = [
      '/my',
      '/my/saved',
      '/my/projects',
      '/my/projects/:projectId',
      '/my/you',
      '/my/watches',
      '/my/alerts',
      '/my/alerts/:alertId',
      '/my/hubs/move',
      '/my/sessions/:sessionId',
      '/my/specialist-continue',
      '/my/specialist-continue/mint',
    ];

    return [
      { source: '/my/:path*', headers: privateHeaders },
      { source: '/auth/:path*', headers: privateHeaders },
      ...handoffFormPages.map((source) => ({ source, headers: handoffHeaders })),
      {
        source: '/research-services/sample-report.html',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }],
      },
      {
        source: '/research-services/sample-report.pdf',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }],
      },
    ];
  },
  async redirects() {
    return [
      // Legal / policy aliases (/trust is a real Trust Center index page — do not redirect it)
      { source: '/independence', destination: '/promise', permanent: true },
      { source: '/standard', destination: '/methodology', permanent: true },
      { source: '/the-standard', destination: '/methodology', permanent: true },
      { source: '/editorial', destination: '/editorial-standards', permanent: true },
      { source: '/privacy-policy', destination: '/privacy', permanent: true },
      { source: '/terms-of-service', destination: '/terms', permanent: true },

      // Canonical six-state explorer alias for the established Florida Place Lens.
      { source: '/florida', destination: '/places/florida', permanent: true },

      // Vertical roots / mistaken parent paths → specialist domains
      { source: '/moving', destination: 'https://www.movetrusthub.com', permanent: true },
      { source: '/moving/:path*', destination: 'https://www.movetrusthub.com', permanent: true },
      // Destination hub path often typed on parent by mistake
      {
        source: '/moving-to',
        destination: 'https://www.movetrusthub.com/moving-to',
        permanent: true,
      },
      {
        source: '/moving-to/:path*',
        destination: 'https://www.movetrusthub.com/moving-to/:path*',
        permanent: true,
      },
      { source: '/companies', destination: 'https://www.movetrusthub.com/companies', permanent: true },
      {
        source: '/companies/:path*',
        destination: 'https://www.movetrusthub.com/companies/:path*',
        permanent: true,
      },
      { source: '/verify-dot', destination: 'https://www.movetrusthub.com/verify-dot', permanent: true },
      { source: '/insurance', destination: 'https://www.insurancetrusthub.com', permanent: true },
      {
        source: '/insurance/:path*',
        destination: 'https://www.insurancetrusthub.com',
        permanent: true,
      },
      { source: '/lending', destination: 'https://www.lendertrusthub.com', permanent: true },
      {
        source: '/lending/:path*',
        destination: 'https://www.lendertrusthub.com',
        permanent: true,
      },
      { source: '/lender', destination: 'https://www.lendertrusthub.com', permanent: true },
      {
        source: '/lender/:path*',
        destination: 'https://www.lendertrusthub.com',
        permanent: true,
      },
      {
        source: '/local-lenders',
        destination: 'https://www.lendertrusthub.com/local-lenders',
        permanent: true,
      },
      {
        source: '/local-lenders/:path*',
        destination: 'https://www.lendertrusthub.com/local-lenders/:path*',
        permanent: true,
      },

      // Retired product surfaces → parent homepage
      { source: '/dashboard', destination: '/', permanent: true },
      { source: '/dashboard/:path*', destination: '/', permanent: true },
      { source: '/onboarding', destination: '/', permanent: true },
      { source: '/onboarding/:path*', destination: '/', permanent: true },
      { source: '/concierge', destination: '/', permanent: true },
      { source: '/concierge/:path*', destination: '/', permanent: true },
      { source: '/checklist', destination: '/', permanent: true },
      { source: '/checklist/:path*', destination: '/', permanent: true },
      { source: '/vault', destination: '/', permanent: true },
      { source: '/vault/:path*', destination: '/', permanent: true },
      { source: '/account', destination: '/', permanent: true },
      { source: '/account/:path*', destination: '/', permanent: true },
      { source: '/pricing', destination: '/how-we-make-money', permanent: true },
      { source: '/community', destination: '/about', permanent: true },
      { source: '/resources', destination: '/about', permanent: true },
      { source: '/resources/:path*', destination: '/about', permanent: true },
    ];
  },
};

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;
const sentryOrg = process.env.SENTRY_ORG;
const sentryProject = process.env.SENTRY_PROJECT;

export default withSentryConfig(nextConfig, {
  org: sentryOrg,
  project: sentryProject,
  authToken: sentryAuthToken,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  tunnelRoute: '/sentry-tunnel',
  sourcemaps: {
    disable: !sentryAuthToken || !sentryOrg || !sentryProject,
    deleteSourcemapsAfterUpload: true,
  },
  release: {
    name: process.env.VERCEL_GIT_COMMIT_SHA,
  },
  bundleSizeOptimizations: {
    excludeDebugStatements: true,
    excludeReplayIframe: true,
    excludeReplayShadowDom: true,
    excludeReplayWorker: true,
  },
});
