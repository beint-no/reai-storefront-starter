# `@reai/site-sdk`

Zero-dependency, composable ESM building blocks for ReAI customer sites on Cloudflare Workers.

## Design boundary (how to scale to 1,000+ sites without breaking customizations)

- **Shared (this SDK — pure plumbing, zero DOM selectors):**
  - `ReaiSiteClient` (`../reai-site-client/client.mjs`): typed Site API v1 client.
  - `ReaiPublicApiClient` & `verifyWebhookHmac` (`public-api-client.mjs`): typed `/api/*` backend client for Worker integrations (e.g. memberships, subscriptions, customers, bookings, invoices) with `Authorization: Bearer` auth, `AbortSignal.timeout`, safe retries, and HMAC webhook verification.
  - `createIsolatedSiteCache` & `deriveCacheScope` (`worker-cache.mjs`): SHA-256 tenant-isolated `caches.default` + ETag/SWR/stale-if-error + safe `waitUntil`.
  - `applySecurityHeaders`, `handleCanonicalRedirect`, `handleWorkersDevRobots` (`worker-security.mjs`): HSTS, CSP, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `*.workers.dev` `noindex`, `www -> apex` redirects.
  - `isCheckoutEnabled`, `isSameOriginRequest`, `assertSafeCheckoutUrl` (`worker-checkout.mjs`): checkout safety guards.
  - `verifyTurnstileToken` (`worker-turnstile.mjs`): fail-closed Turnstile verification.
  - `handleAnalyticsIngest` (`worker-analytics.mjs`): `/reai/analytics` proxy with `*.workers.dev` 204 suppression.
  - `createStorefrontAnalytics` (`browser-analytics.mjs`): selector-free browser analytics transport (respects GPC/DNT, captures UTM + `referrerHost` + `campaign_recipient`, batches with retry, 200 ms checkout cap).
  - `mountTurnstileWidget` (`browser-turnstile.mjs`): selector-free browser Turnstile loader.
- **Per-site (stays in each site repo — never shared rigidly):**
  - HTML templates, CSS design systems, brand `.avif`/`.woff2` assets, public URL routes (`/produkt/*` vs `/products/*`), and interactive `store.js` UX.

## Distribution via GitHub Releases (no npm registry needed)

Each release tag `sdk-vX.Y.Z` on `beint-no/reai-site-examples` attaches an immutable `reai-site-sdk-vX.Y.Z.tar.gz` archive containing `packages/reai-site-sdk/`, `packages/reai-site-client/`, `packages/reai-site-lint/`, and a `sdk-manifest.json` with SHA-256 checksums:

```bash
# Build release archive locally:
node tools/build-sdk-release.mjs

# Vendor or upgrade a site to a pinned GitHub Release:
curl -fsSL https://github.com/beint-no/reai-site-examples/releases/download/sdk-v1.0.0/reai-site-sdk-v1.0.0.tar.gz | tar -xz
```

Never edit files inside `packages/reai-site-sdk/` directly in a customer site repo — pass options/callbacks from your site's `worker.js` or `store.js`, or upstream improvements to `beint-no/reai-site-examples` and bump the release version.
