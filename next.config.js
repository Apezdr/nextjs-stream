// Shared with buildNextOptimizedImageUrl and buildImgproxyTarget, both of
// which build /_next/image URLs that never pass through <Image>'s prop
// validation. See src/utils/imageQualities.js.
const { IMAGE_QUALITIES } = require('./src/utils/imageQualities')

// The dev server refuses its assets to a page on another host. Behind a local
// proxy that host is the site's own address (.env.local). Dev only: a build
// writes this config into the image, where nobody's address belongs.
const devOrigins = () => {
  const site = process.env.NEXT_PUBLIC_BASE_URL
  return process.env.NODE_ENV === 'development' && URL.canParse(site) ? [new URL(site).hostname] : []
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  // The compiler reduces the amount of manual memoization
  // developers have to do through APIs such as useMemo and useCallback
  // - making code simpler, easier to maintain, and less error prone.
  // -----Removed but will be needed to upgrade to React 19-----
  reactCompiler: true,
  // Enable Cache Components for Partial Pre-rendering (PPR)
  // This allows instant static shell loads while dynamic content streams in
  cacheComponents: true,
  // A link prefetches its route's shared shell (the page skeleton and whatever
  // else does not depend on the URL) once per route, instead of each visible
  // link fetching its own copy of the destination. <Link prefetch={true}> adds
  // that link's own cached content, at one server render per visible link, so
  // it is reserved for the banner, the hover card and the prev/next episode
  // cards; grids use IntentPrefetchLink. What each link has ready is pinned by
  // e2e/prefetch-preservation.spec.js (see instant-nav.rig.md).
  partialPrefetching: true,
  experimental: {
    // (No viewTransition key: from 16.3 <ViewTransition> works in the App
    // Router without a flag, and the key was removed from the config schema.)
    //
    // cachedNavigations is ON, which is 16.3's default whenever cacheComponents
    // is on (so there is no key here): the client router keeps parts of pages it
    // has navigated to and replays them on a later navigation to the same page.
    // It was held off through the 16.3 upgrade because it is the same territory
    // as the staleTimes wedge described below, and was turned on once
    // e2e/navigation-stability.spec.js existed to judge it (sixteen unsettled
    // back/forward steps, then a click that must still navigate).
    //
    // A replay lasts as long as the shortest-lived cache entry on the page. On
    // the media pages that is SessionGate's 30 s private session cache, so a
    // replayed page is never older than that; live watch progress is overlaid
    // client-side on top of it (useLiveProgress).
    //
    // If navigation ever wedges again, set `cachedNavigations: false` here
    // first: it is the one client-cache feature that can be switched off alone.
    // From 16.3 `next build` writes a Turbopack cache to .next/cache and
    // starts warm when it finds one. That pays off locally, where .next
    // survives between builds. The Docker build starts from a clean layer
    // (.next is in .dockerignore) and the builder stage is thrown away, so
    // there the cache would be written and never read; the Dockerfile sets
    // NEXT_BUILD_CACHE=off to skip it.
    turbopackFileSystemCacheForBuild: process.env.NEXT_BUILD_CACHE !== 'off',
    // Lets the Playwright instant() helper hold a navigation at its
    // prefetched UI against a production build (prefetching never runs in
    // `next dev`). Compiled into the artifact, so it has to be set for
    // `next build`; real builds never set it. See instant-nav.rig.md.
    exposeTestingApiInProductionBuild: process.env.EXPOSE_TESTING_API === '1',
    // staleTimes is left OFF (default dynamic: 0). Setting it to a positive
    // value caused rapid back/forth navigation to wedge in production — the
    // client router cache + action queue interaction would silently drop
    // navigation clicks (URL didn't even update). Trade-off: in-app Link
    // clicks always do a fresh server fetch on dynamic routes, so navigation
    // is stable but slower than it could be. Browser back/forward still uses
    // the browser's own history-state cache so that path stays fast.
    //
    // Don't re-add staleTimes without re-testing the rapid-back/forth case.
  },
  cacheLife: {
    // Media library lists - 1 minute cache for fresh content while reducing DB load
    mediaLists: {
      stale: 60,        // 1 minute client cache
      revalidate: 60,   // 1 minute server revalidation
      expire: 300,      // 5 minutes max before forced refresh
    },
    // The /list banner query. Movie writes expire its tag at once
    // (expireBannerCache), so these only bound how far behind it can fall
    // after a write that doesn't: at most 30 s, then a background refresh.
    banner: {
      stale: 30,        // 30 seconds client cache (the router's minimum)
      revalidate: 30,   // refresh in the background after 30 seconds
      expire: 300,      // 5 minutes idle before a request waits for fresh data
    },
    // Navigation and UI components - rarely change
    navigation: {
      stale: 300,       // 5 minutes client cache
      revalidate: 3600, // 1 hour server revalidation
      expire: 86400,    // 1 day expiration
    },
    // User-specific content - moderate frequency
    userContent: {
      stale: 60,        // 1 minute client cache
      revalidate: 900,  // 15 minutes server revalidation
      expire: 3600,     // 1 hour expiration
    },
    // External API data (TMDB, etc.) - infrequent updates, expensive to fetch
    externalData: {
      stale: 300,       // 5 minutes client cache
      revalidate: 3600, // 1 hour server revalidation (TMDB data rarely changes)
      expire: 86400,    // 1 day expiration for better performance
    },
    // System status - frequently updated
    systemStatus: {
      stale: 30,        // 30 seconds client cache
      revalidate: 60,   // 1 minute server revalidation
      expire: 300,      // 5 minutes expiration
    },
  },
  //esmExternals: false,
  // ESLint Configuration
  pageExtensions: ['ts', 'tsx', 'js', 'jsx', 'md', 'mdx'],
  allowedDevOrigins: devOrigins(),
  images: {
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 259200,
    // The artwork viewer's "Open full size" opens an optimizer URL in a new tab.
    // Next's default, 'attachment', would download it instead of showing it
    // (and only on the built-in optimizer, so dev and an imgproxy deployment
    // would behave differently). The default exists to defuse scriptable SVGs;
    // dangerouslyAllowSVG is off here, so only raster images are ever served.
    contentDispositionType: 'inline',
    // Which hosts the optimizer may fetch is decided per request in src/proxy.ts
    // (src/lib/imageSources.ts): file servers are configured at runtime, and a
    // standalone build freezes this file at build time. This pattern only keeps
    // the built-in optimizer on https.
    remotePatterns: [{
      protocol: 'https',
      hostname: '**',
      port: '',
      pathname: '/**',
    }],
    // A file server on the home network, or whose name resolves to a home
    // address there (split DNS), is a normal setup, and Next refuses both by
    // default. src/lib/imageSources.ts already keeps the optimizer to the
    // configured servers and a few fixed hosts, the same rule imgproxy runs
    // under. A redirect would step around that rule, so none is followed.
    dangerouslyAllowLocalIP: true,
    maximumRedirects: 0,
    qualities: IMAGE_QUALITIES,
  },
  // Every OpenTelemetry package src/instrumentation.ts loads stays a runtime
  // require from node_modules, so the app, the SDK and the instrumentations
  // share one copy of each (the API's globals, the require hooks that patch
  // mongodb and pino). The standalone build traces these requires, so they
  // reach .next/standalone/node_modules without an outputFileTracingIncludes.
  // mongodb and pino are on Next's own list.
  serverExternalPackages: [
    '@opentelemetry/api',
    '@opentelemetry/api-logs',
    '@opentelemetry/core',
    '@opentelemetry/exporter-logs-otlp-http',
    '@opentelemetry/exporter-metrics-otlp-http',
    '@opentelemetry/instrumentation',
    '@opentelemetry/instrumentation-mongodb',
    '@opentelemetry/instrumentation-pino',
    '@opentelemetry/instrumentation-runtime-node',
    '@opentelemetry/resources',
    '@opentelemetry/sdk-logs',
    '@opentelemetry/sdk-metrics',
    '@opentelemetry/semantic-conventions',
    '@vercel/otel',
  ],
  // The Cast receiver URL registered in the Google Cast Developer Console is
  // https://<host>/receiver, but the receiver must be a STATIC page: a CAF
  // receiver has to call context.start() within a few hundred ms of launch or
  // the sender times out with a black screen on the TV. Rendering it as an app
  // route cannot meet that — the page has to download the client bundle and
  // hydrate first (it works in a desktop browser, which is fast enough, and
  // fails on a Cast device's older Chromium).
  //
  // beforeFiles runs ahead of the filesystem and app routes, so this serves
  // public/receiver/index.html without needing a console change.
  //
  // This rewrite is now LOAD-BEARING WITH NO FALLBACK. The app route that used
  // to sit at src/app/receiver/ was removed, so if the source string is ever
  // edited or this block dropped, /receiver 404s — which on a Cast device is an
  // unrecoverable black screen with no diagnostics. Change it only alongside
  // the Receiver Application URL in the Cast Developer Console.
  async rewrites() {
    return {
      beforeFiles: [{ source: '/receiver', destination: '/receiver/index.html' }],
      afterFiles: [],
      fallback: [],
    }
  },

  // The separate movie and show lists are one page now, /admin/media. Links to
  // the old addresses (Title matching has some) keep their search: Next adds the
  // request's query to the destination's.
  async redirects() {
    return [
      { source: '/admin/media/movies', destination: '/admin/media?type=movies', permanent: false },
      { source: '/admin/media/tv', destination: '/admin/media?type=tv', permanent: false },
    ]
  },

  // Additional Next.js configurations can be added here
  /* webpack(config) {
    Object.defineProperty(config, 'devtool', {
      get() {
        return 'source-map'
      },
      set() {},
    })
    return config
  }, */
  //productionBrowserSourceMaps: true,
}

module.exports = nextConfig
