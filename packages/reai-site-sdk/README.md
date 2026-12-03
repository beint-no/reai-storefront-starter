# `@reai/site-sdk`

Zero-dependency, composable ESM building blocks for ReAI customer sites on Cloudflare Workers.

## Design boundary (how to scale to 1,000+ sites without breaking customizations)

- **Shared (this SDK — pure plumbing, zero DOM selectors):**
  - `ReaiSiteClient` (`../reai-site-client/client.mjs`): typed Site API v1 client.
  - `ReaiPublicApiClient`, `createPublicApiClientFromEnv`, `verifyWebhookHmac` (`public-api-client.mjs`): typed `/api/*` backend client for Worker integrations (memberships, subscriptions, customers, bookings, invoices) with `Authorization: Bearer`, optional `X-Tenant-Id`, `redirect: "manual"`, `AbortSignal.timeout`, safe retries, `{ items, hasNext }` `paginate()` generator, and constant-time HMAC-SHA256 webhook verification.
  - `REAI_ENV_BINDINGS`, `createReaiClients`, `createSiteApiClientFromEnv`, `resolveReaiApiBaseUrl` (`worker-clients.mjs`): canonical dual-API env binding contract (`REAI_API_BASE_URL` + `REAI_SITE_CREDENTIAL` for Site API, optional opt-in `REAI_API_TOKEN` + `REAI_TENANT_ID` for Public API).
  - `createIsolatedSiteCache` & `deriveCacheScope` (`worker-cache.mjs`): SHA-256 tenant-isolated `caches.default` + ETag/SWR/stale-if-error + safe `waitUntil`.
  - `applySecurityHeaders`, `finalizeResponse`, `handleCanonicalRedirect`, `handleWorkersDevRobots` (`worker-security.mjs`): HSTS, CSP, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `*.workers.dev` `noindex`, `www -> apex` redirects.
  - `htmlResponse`, `jsonResponse`, `withAssetHeaders`, `handlePublicAssetRoutes`, `DEFAULT_PUBLIC_ASSET_CACHE` (`worker-response.mjs`): secure HTML/JSON/ASSETS response builders and pre-gate public asset routing (e.g. email logos or verification files served with `Cache-Control: public, max-age=86400`).
  - `escapeHtml`, `escapeJsonLd`, `buildSitemapXml` (`worker-html.mjs`): XSS-safe HTML/JSON-LD escaping and XML sitemap builder.
  - `isCheckoutEnabled`, `isSameOriginRequest`, `assertSafeCheckoutUrl` (`worker-checkout.mjs`): checkout safety guards.
  - `verifyTurnstileToken` (`worker-turnstile.mjs`): fail-closed Turnstile verification.
  - `handleAnalyticsIngest` (`worker-analytics.mjs`): `/reai/analytics` proxy with `*.workers.dev` 204 suppression.
  - `createStaticSiteWorker` (`worker-static.mjs`): complete static-site Cloudflare Worker factory built on `worker-security.mjs`.
  - `createStorefrontAnalytics` (`browser-analytics.mjs`): selector-free browser analytics transport (respects GPC/DNT, captures UTM + `referrerHost` + `campaign_recipient`, batches with retry, 200 ms checkout cap).
  - `el`, `mount`, `clear` (`browser-dom.mjs`): zero-dependency XSS-safe DOM builders replacing legacy `innerHTML`.
  - `mountTurnstileWidget` (`browser-turnstile.mjs`): selector-free browser Turnstile loader.
- **Per-site (stays in each site repo — never shared rigidly):**
  - HTML templates, CSS design systems, brand `.avif`/`.woff2` assets, public URL routes (`/produkt/*` vs `/products/*`), and interactive `store.js` UX.

## Canonical Dual-API Worker Bindings

Every ReAI customer Worker shares one base URL and up to two strictly separated server-only credential tiers:

| Binding | Type | Required | Purpose |
| --- | --- | --- | --- |
| `REAI_API_BASE_URL` | `var` | Yes | Shared ReAI origin (`https://app.reai.no`) |
| `REAI_SITE_CREDENTIAL` | `secret` | Storefronts | Site API (`/site/v1/*`): catalog, live stock, checkout, newsletter, analytics |
| `REAI_API_TOKEN` | `secret` | Optional (opt-in) | Public API (`/api/*`): subscriptions, invoices, bookings, customer portals |
| `REAI_TENANT_ID` | `var` | Optional | Explicit `X-Tenant-Id` for multi-tenant Public API tokens |

```js
import { createReaiClients } from "./packages/reai-site-sdk/index.mjs";

const { site, publicApi } = createReaiClients(env);
// `site` is ready whenever REAI_SITE_CREDENTIAL is configured.
// `publicApi` is null unless the Worker opts in with REAI_API_TOKEN.
```

## Distribution via GitHub Releases (no npm registry needed)

Each release tag `sdk-vX.Y.Z` on `beint-no/reai-site-examples` attaches an immutable `reai-site-sdk-vX.Y.Z.tar.gz` archive + `.sha256` checksum containing `packages/reai-site-sdk/` and `sdk-manifest.json` (the Go linter binary is distributed separately as `lint-v*` releases and invoked via `tools/lint.mjs`):

```bash
# Build release archive locally:
npm run build:sdk-release

# Install or upgrade any site with SHA-256 verification:
node tools/sync-sdk.mjs --version 1.5.0 --dir /path/to/site
```

Never edit files inside `packages/reai-site-sdk/` directly in a customer site repo (`sdk/manifest-integrity` enforces checksum integrity against `sdk-manifest.json`) — pass options/callbacks from your site's `worker.js` or `store.js`, or upstream improvements to `beint-no/reai-site-examples` and bump the release version.
