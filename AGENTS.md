# ReAI Storefront

Standalone Cloudflare Worker storefront exported from `beint-no/reai-site-examples` (storefront).

## Local workflow & checks

Run `npm install` once and commit `package-lock.json` (use `npm ci` afterward). Copy `.dev.vars.example` to ignored `.dev.vars` for local development. Run `npm run check` before publishing (runs the pinned `reai-site-lint` Go binary via `tools/lint.mjs`, tests, and `wrangler deploy --dry-run`). Never edit `packages/reai-site-sdk/` directly—upgrade with `npm run sync:sdk -- --version X.Y.Z`.

Use SDK primitives instead of ad-hoc boilerplate: `handlePublicAssetRoutes(request, env, routes)` for unauthenticated public assets before auth gates, and `<template>`, `el()`/`mount()`, `createElement()`, `textContent`, and `replaceChildren()` instead of `innerHTML`.

## ReAI APIs (Site API + Public API)

`createReaiClients(env)` from `packages/reai-site-sdk/index.mjs` shares `REAI_API_BASE_URL` (`https://app.reai.no`) across two strictly separated server-only tiers:

- **Site API (`/site/v1/*`, `REAI_SITE_CREDENTIAL`)**: storefront catalog, collections, filters, live stock, checkout, newsletter, and analytics. Safe to cache catalog/site reads with `createIsolatedSiteCache` (never cache live availability).
- **Public API (`/api/*`, `REAI_API_TOKEN`, optional)**: privileged tenant API for custom backend features (subscriptions, invoices, bookings, customer portals; see `https://app.reai.no/openapi/public/ui`). Provisioned with zero scopes by default on managed storefronts—grant only the scopes needed in ReAI Settings. Keep `REAI_API_TOKEN` strictly in the Worker, never cache `/api/*` in `caches.default`, and gate every Public API route behind Worker-side auth.

## Launch checklist

- Replace the Worker name in `wrangler.jsonc`, register active/preview domains on the Site in ReAI, and fill in merchant copy/policies in `src/store-content.js`.
- Configure a Cloudflare Turnstile widget for newsletter/stock forms (`turnstileSiteKey` in `src/store-content.js` + Worker secret `TURNSTILE_SECRET_KEY`, plus optional `NEWSLETTER_RATE_LIMIT`).
- Return redirects never prove payment or clear the cart; ReAI's order/payment state is authoritative.

## Deploy & previews

GitHub Actions workflows are manual-only; use `npm run deploy:local`, `npm run preview:deploy -- <name>`, and `npm run preview:remove -- <name>` (with `--dry-run` to verify) for normal work, or manually dispatch the PR preview workflow with the PR number (and again after closing the PR to clean up). Previews are always read-only and `noindex`.

Guide: https://github.com/beint-no/reai-site-examples
