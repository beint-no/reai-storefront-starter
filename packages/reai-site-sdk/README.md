# `@reai/site-sdk`

Zero-dependency, composable ESM building blocks for ReAI customer sites on Cloudflare Workers.

## Design boundary (how to scale to 1,000+ sites without breaking customizations)

- **Shared (this SDK — pure plumbing, zero DOM selectors):**
  - `ReaiSiteClient` (`../reai-site-client/client.mjs`): typed Site API v1 client.
  - `ReaiPublicApiClient`, `createPublicApiClientFromEnv`, `verifyWebhookHmac` (`public-api-client.mjs`): typed `/api/*` backend client for Worker integrations (memberships, subscriptions, customers, bookings, invoices) with `Authorization: Bearer`, optional `X-Tenant-Id`, `redirect: "manual"`, `AbortSignal.timeout`, safe retries, `{ items, hasNext }` `paginate()` generator, and constant-time HMAC-SHA256 webhook verification.
  - `createIsolatedSiteCache` & `deriveCacheScope` (`worker-cache.mjs`): SHA-256 tenant-isolated `caches.default` + ETag/SWR/stale-if-error + safe `waitUntil`.
  - `applySecurityHeaders`, `handleCanonicalRedirect`, `handleWorkersDevRobots` (`worker-security.mjs`): HSTS, CSP, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `*.workers.dev` `noindex`, `www -> apex` redirects.
  - `htmlResponse`, `jsonResponse`, `withAssetHeaders` (`worker-response.mjs`): secure HTML/JSON/ASSETS response builders.
  - `escapeHtml`, `escapeJsonLd`, `buildSitemapXml` (`worker-html.mjs`): XSS-safe HTML/JSON-LD escaping and XML sitemap builder.
  - `isCheckoutEnabled`, `isSameOriginRequest`, `assertSafeCheckoutUrl` (`worker-checkout.mjs`): checkout safety guards.
  - `verifyTurnstileToken` (`worker-turnstile.mjs`): fail-closed Turnstile verification.
  - `handleAnalyticsIngest` (`worker-analytics.mjs`): `/reai/analytics` proxy with `*.workers.dev` 204 suppression.
  - `createStaticSiteWorker` (`worker-static.mjs`): complete static-site Cloudflare Worker factory built on `worker-security.mjs`.
  - `createStorefrontAnalytics` (`browser-analytics.mjs`): selector-free browser analytics transport (respects GPC/DNT, captures UTM + `referrerHost` + `campaign_recipient`, batches with retry, 200 ms checkout cap).
  - `mountTurnstileWidget` (`browser-turnstile.mjs`): selector-free browser Turnstile loader.
- **Per-site (stays in each site repo — never shared rigidly):**
  - HTML templates, CSS design systems, brand `.avif`/`.woff2` assets, public URL routes (`/produkt/*` vs `/products/*`), and interactive `store.js` UX.

## Distribution via GitHub Releases (no npm registry needed)

Each release tag `sdk-vX.Y.Z` on `beint-no/reai-site-examples` attaches an immutable `reai-site-sdk-vX.Y.Z.tar.gz` archive + `.sha256` checksum containing `packages/reai-site-sdk/`, `packages/reai-site-client/`, and `sdk-manifest.json` (the Go linter binary is distributed separately as `lint-v*` releases and invoked via `tools/lint.mjs`):

```bash
# Build release archive locally:
npm run build:sdk-release

# Install or upgrade any site with SHA-256 verification:
node tools/sync-sdk.mjs --version 1.3.0 --dir /path/to/site
```

Never edit files inside `packages/reai-site-sdk/` directly in a customer site repo (`sdk/manifest-integrity` enforces checksum integrity against `sdk-manifest.json`) — pass options/callbacks from your site's `worker.js` or `store.js`, or upstream improvements to `beint-no/reai-site-examples` and bump the release version.
