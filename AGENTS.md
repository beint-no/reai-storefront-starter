# Private ReAI storefront

Exported from the public storefront design. This is a standalone source tree; no hub or public repository checkout is required at runtime.

## Workflow & checks

Run npm install once and commit package-lock.json; subsequent installs use npm ci. Run npm run check before changes are published (it runs the pinned `reai-site-lint` Go binary via `tools/lint.mjs`, syntax checks, tests, and a Wrangler dry-run; `wrangler.jsonc` `build.command` also runs the linter automatically before local `wrangler dev` and `wrangler deploy`). Never silence a lint rule without fixing the root cause. Keep `packages/reai-site-sdk/` unmodified (upgrade via `npm run sync:sdk -- --version X.Y.Z`). Use SDK primitives instead of ad-hoc Worker/DOM boilerplate: `handlePublicAssetRoutes(request, env, routes)` for unauthenticated public assets (e.g. email logos or verification files served with 24h `Cache-Control` before any password/auth gate), and `<template>`, `el()`/`mount()` from `@reai/site-sdk`, `createElement()`, `textContent`, and `replaceChildren()` instead of `innerHTML`. Copy .dev.vars.example to the ignored .dev.vars for local Worker development.

## ReAI APIs (Site API + Backend Public API)

Every Worker shares `REAI_API_BASE_URL` (`https://app.reai.no`) and uses `createReaiClients(env)` from `packages/reai-site-sdk/index.mjs` for two strictly separated server-only API tiers:

- **Site API (`/site/v1/*`, `REAI_SITE_CREDENTIAL`)**: Least-privilege storefront API for catalog, collections, filters, live stock, checkout, newsletter, and analytics. Always call via `ReaiSiteClient`; safe to cache catalog/site metadata with `createIsolatedSiteCache` (never cache live availability).
- **Backend Public API (`/api/*`, `REAI_API_TOKEN`, optional)**: Privileged merchant API for custom backend features (memberships, subscriptions, invoices, payment links, customers, bookings). Read `https://app.reai.no/openapi/public` for available endpoints. Provisioned with zero scopes by default (or unset)—enable only the minimal scopes needed in ReAI without rotating Worker secrets. Always call via `ReaiPublicApiClient` / `createReaiClients(env).publicApi` (enforces `redirect: "manual"`, origin locking, and timeouts). **Security**: keep `REAI_API_TOKEN` strictly inside the Worker (never in browser JS), never cache `/api/*` responses in `caches.default`, and gate every Public API route behind Worker-side authentication/authorization.

## Storefront & launch rules

Replace the test Worker name, configure the Site preview/active domains, and fill in approved merchant details and policies in src/store-content.js before launch. Deploy only with authorized account credentials. Catalog, collection membership, filter attributes/options, variant prices, images and availability come from ReAI. The starter includes search/filter/sort, variant selection, a cart drawer plus a cart page, hosted checkout, newsletter consent and practical information pages. Mobile filters support apply/cancel; cart quantities update automatically with undo after removal. It preserves the Site market/language. A return redirect does not confirm payment or clear the cart.

Newsletter signup is enabled by default and records explicit consent; a welcome email requires a configured ReAI flow. Optional stockNotificationsEnabled defaults to false: enable only with an active ReAI back-in-stock flow and approved privacy text. Stock alerts use separate consent and do not subscribe someone to the newsletter. Browser bundles never contain any ReAI credential.

Signup forms email the typed address, so bots use them for subscription bombing, which damages the shared sending reputation. Before launch, create a Cloudflare Turnstile widget for the store domain, set its public key as turnstileSiteKey in src/store-content.js and its secret as the Worker secret TURNSTILE_SECRET_KEY; the Worker then rejects signups without a valid token for this hostname and form action. An optional NEWSLETTER_RATE_LIMIT rate-limit binding throttles repeated signups.

## Deploy & previews

GitHub Actions checks, deployment and PR previews are manual-only. Pushes, PRs and merges do not start workflows. Use the local deployment and preview commands for normal work. The preview build runs without deployment credentials; the deploy job uses reviewed default-branch tooling. Signed GitHub Actions OIDC requests the trusted preview workflow in beint-no/reai-site-examples; customer repositories never receive Cloudflare credentials. The server supplies a PREVIEW credential with only site:read, commerce:catalog:read and commerce:availability:read. New module-created repositories are recognized automatically; independently created repositories must be registered for previews. Previews are noindex and reject orders, payments and form submissions. Manually dispatch PR previews with a pull request number; dispatch again after changes and after closing the PR to remove its preview.

Keep the operator primary checkout on main, work in a dedicated worktree, and use pull requests and squash merges. Record approved business facts, content rules and launch constraints here; do not create a duplicate README.

Direct Cloudflare access: npm run deploy:local, npm run preview:deploy -- design, and npm run preview:remove -- design work without GitHub Actions. Use --dry-run to validate without publishing. Authenticate with Wrangler login or CLOUDFLARE_API_TOKEN; set CLOUDFLARE_ACCOUNT_ID for previews. For catalog previews, set REAI_PREVIEW_CREDENTIAL_FILE to a token outside Git with only site:read, commerce:catalog:read and commerce:availability:read. Local previews use a local- namespace separate from manually dispatched PR previews.

Integration guide: https://github.com/beint-no/reai-site-examples
