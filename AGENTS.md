# Private ReAI storefront

Exported from the public storefront design. This is a standalone source tree; no hub or public repository checkout is required at runtime.

Run npm install once and commit package-lock.json; subsequent installs use npm ci. Run npm run check before changes are published (it runs the pinned `reai-site-lint` Go binary via `tools/lint.mjs`, syntax checks, tests, and a Wrangler dry-run; `wrangler.jsonc` `build.command` also runs the linter automatically before local `wrangler dev` and `wrangler deploy`). Never silence a lint rule without fixing the root cause. Keep `packages/reai-site-sdk/` unmodified (upgrade via `npm run sync:sdk -- --version X.Y.Z`). Copy .dev.vars.example to the ignored .dev.vars for local Worker development. Keep REAI_SITE_CREDENTIAL server-side and put it in a Cloudflare Worker secret for deployment.

Replace the test Worker name, configure the Site preview/active domains, and fill in approved merchant details and policies in src/store-content.js before launch. Deploy only with authorized account credentials. Catalog, collection membership, filter attributes/options, variant prices, images and availability come from ReAI. The starter includes search/filter/sort, variant selection, a cart drawer plus a cart page, hosted checkout, newsletter consent and practical information pages. Mobile filters support apply/cancel; cart quantities update automatically with undo after removal. It preserves the Site market/language. A return redirect does not confirm payment or clear the cart.

Newsletter signup is enabled by default and records explicit consent; a welcome email requires a configured ReAI flow. Optional stockNotificationsEnabled defaults to false: enable only with an active ReAI back-in-stock flow and approved privacy text. Stock alerts use separate consent and do not subscribe someone to the newsletter. Browser bundles never contain the Site credential.

Signup forms email the typed address, so bots use them for subscription bombing, which damages the shared sending reputation. Before launch, create a Cloudflare Turnstile widget for the store domain, set its public key as turnstileSiteKey in src/store-content.js and its secret as the Worker secret TURNSTILE_SECRET_KEY; the Worker then rejects signups without a valid token for this hostname and form action. An optional NEWSLETTER_RATE_LIMIT rate-limit binding throttles repeated signups.

GitHub Actions checks, deployment and PR previews are manual-only. Pushes, PRs and merges do not start workflows. Use the local deployment and preview commands for normal work. The preview build runs without deployment credentials; the deploy job uses reviewed default-branch tooling. Signed GitHub Actions OIDC requests the trusted preview workflow in beint-no/reai-site-examples; customer repositories never receive Cloudflare credentials. The server supplies a PREVIEW credential with only site:read, commerce:catalog:read and commerce:availability:read. New module-created repositories are recognized automatically; independently created repositories must be registered for previews. Previews are noindex and reject orders, payments and form submissions. Manually dispatch PR previews with a pull request number; dispatch again after changes and after closing the PR to remove its preview.

Keep the operator primary checkout on main, work in a dedicated worktree, and use pull requests and squash merges. Record approved business facts, content rules and launch constraints here; do not create a duplicate README.

Direct Cloudflare access: npm run deploy:local, npm run preview:deploy -- design, and npm run preview:remove -- design work without GitHub Actions. Use --dry-run to validate without publishing. Authenticate with Wrangler login or CLOUDFLARE_API_TOKEN; set CLOUDFLARE_ACCOUNT_ID for previews. For catalog previews, set REAI_PREVIEW_CREDENTIAL_FILE to a token outside Git with only site:read, commerce:catalog:read and commerce:availability:read. Local previews use a local- namespace separate from manually dispatched PR previews.

Integration guide: https://github.com/beint-no/reai-site-examples

## Shared SDK (`@reai/site-sdk`, GitHub Releases)

Shared plumbing lives in `packages/reai-site-sdk/` (Site API client, ReAI Public API `/api/*` client for Worker backend integrations, SHA-256 tenant-isolated `caches.default`, security headers, checkout guards, fail-closed Turnstile, and selector-free browser analytics).

- Do **not** edit files inside `packages/reai-site-sdk/` directly — pass options/callbacks from your site's `src/worker.js` or `public/assets/*.js`, or upstream improvements to `beint-no/reai-site-examples`.
- Upgrade to a pinned GitHub Release tag (no npm required):
  `curl -fsSL https://github.com/beint-no/reai-site-examples/releases/download/sdk-v1.1.0/reai-site-sdk-v1.1.0.tar.gz | tar -xz`
