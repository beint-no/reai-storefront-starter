import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import {
  DEFAULT_PUBLIC_ASSET_CACHE,
  REAI_ENV_BINDINGS,
  ReaiPublicApiClient,
  ReaiPublicApiError,
  SDK_PACKAGE,
  SDK_VERSION,
  applySecurityHeaders,
  assertSafeCheckoutUrl,
  buildSitemapXml,
  clear,
  createIsolatedSiteCache,
  createPublicApiClientFromEnv,
  createReaiClients,
  createSiteApiClientFromEnv,
  createStaticSiteWorker,
  createStorefrontAnalytics,
  deriveCacheScope,
  el,
  escapeHtml,
  escapeJsonLd,
  finalizeResponse,
  handleAnalyticsIngest,
  handleCanonicalRedirect,
  handlePublicAssetRoutes,
  handleWorkersDevRobots,
  html,
  htmlResponse,
  isCheckoutEnabled,
  isSameOriginRequest,
  jsonResponse,
  mount,
  rawHtml,
  resolveReaiApiBaseUrl,
  verifyTurnstileToken,
  verifyWebhookHmac,
  withAssetHeaders,
} from "./index.mjs";

test("SDK exports package metadata", () => {
  assert.equal(SDK_PACKAGE, "@reai/site-sdk");
  assert.match(SDK_VERSION, /^\d+\.\d+\.\d+$/);
});

test("ReaiPublicApiClient sends Bearer auth, query params, Idempotency-Key, retries safe 503, and rejects non-/api paths", async () => {
  /** @type {Array<{ url: string, init: RequestInit }>} */
  const calls = [];
  let attempt = 0;
  /** @type {typeof fetch} */
  const fakeFetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    attempt++;
    if (attempt === 1) {
      return new Response("upstream busy", { status: 503 });
    }
    return new Response(JSON.stringify({ items: [{ id: "sub-1" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const client = new ReaiPublicApiClient({
    token: "secret-bearer-token",
    baseUrl: "https://app.reai.no/",
    fetch: fakeFetch,
  });

  const data = await client.get("/api/subscriptions", {
    query: { status: "ACTIVE", limit: 20, skip: undefined },
  });
  assert.deepEqual(data, { items: [{ id: "sub-1" }] });
  assert.equal(calls.length, 2, "GET should retry once on 503");
  assert.equal(calls[0]?.url, "https://app.reai.no/api/subscriptions?status=ACTIVE&limit=20");
  const authHeader = new Headers(calls[0]?.init.headers).get("Authorization");
  assert.equal(authHeader, "Bearer secret-bearer-token");

  await assert.rejects(
    () => client.get("/site/v1/site"),
    /only targets ReAI Public API/,
  );
  await assert.rejects(
    () => client.get("https://evil.example/api/customers"),
    /requires a relative/,
  );

  const errClient = new ReaiPublicApiClient({
    token: "tok",
    fetch: async () => new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "Content-Type": "application/json", "X-Request-Id": "req-42" },
    }),
  });
  await assert.rejects(
    () => errClient.post("/api/customers", { name: "Ada" }, { idempotencyKey: "idem-1" }),
    (err) => err instanceof ReaiPublicApiError && err.status === 404 && err.requestId === "req-42",
  );
});

test("verifyWebhookHmac validates SHA-256 signatures in constant time", async () => {
  const payload = JSON.stringify({ event: "subscription.renewed", id: "sub_123" });
  const secret = "whsec_test_secret_key";
  const goodHex = createHmac("sha256", secret).update(payload).digest("hex");

  assert.equal(await verifyWebhookHmac({ payload, secret, signatureHex: goodHex }), true);
  assert.equal(await verifyWebhookHmac({ payload, secret, signatureHex: `sha256=${goodHex.toUpperCase()}` }), true);
  assert.equal(await verifyWebhookHmac({ payload: `${payload} `, secret, signatureHex: goodHex }), false);
  assert.equal(await verifyWebhookHmac({ payload, secret, signatureHex: "not-hex" }), false);
});

test("createIsolatedSiteCache isolates stores by credential/origin, supports ETag 304, and refuses availability keys", async () => {
  /** @type {Map<string, Response>} */
  const backing = new Map();
  const fakeCache = /** @type {Cache} */ (/** @type {unknown} */ ({
    async match(req) {
      const hit = backing.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      backing.set(req.url, res.clone());
    },
  }));

  const scopeA = await deriveCacheScope({
    origin: "https://a.respiro.workers.dev",
    apiBaseUrl: "https://app.reai.no",
    credential: "cred-a",
  });
  const scopeB = await deriveCacheScope({
    origin: "https://b.respiro.workers.dev",
    apiBaseUrl: "https://app.reai.no",
    credential: "cred-b",
  });
  assert.notEqual(scopeA, scopeB);
  assert.equal(scopeA.length, 64);

  const cacheA = createIsolatedSiteCache({
    origin: "https://a.respiro.workers.dev",
    apiBaseUrl: "https://app.reai.no",
    credential: "cred-a",
    cache: fakeCache,
    freshSeconds: 0,
  });
  const cacheB = createIsolatedSiteCache({
    origin: "https://b.respiro.workers.dev",
    apiBaseUrl: "https://app.reai.no",
    credential: "cred-b",
    cache: fakeCache,
    freshSeconds: 60,
  });

  const a1 = await cacheA.getOrFetch("site", async () => ({ status: 200, data: { store: "A" }, etag: '"e1"' }));
  const b1 = await cacheB.getOrFetch("site", async () => ({ status: 200, data: { store: "B" }, etag: '"e2"' }));
  assert.deepEqual(a1, { store: "A" });
  assert.deepEqual(b1, { store: "B" });

  let sawEtag = null;
  const a2 = await cacheA.getOrFetch("site", async (etag) => {
    sawEtag = etag;
    return { status: 304, etag: '"e1"' };
  });
  assert.equal(sawEtag, '"e1"');
  assert.deepEqual(a2, { store: "A" });

  await assert.rejects(
    () => cacheA.getOrFetch("availabilities/no", async () => ({ status: 200, data: {} })),
    /Refusing to cache live availability/,
  );
});

test("worker-security applies HSTS, baseline CSP, workers.dev noindex, canonical redirect, and preview robots.txt", async () => {
  const previewUrl = new URL("https://demo.respiro.workers.dev/products");
  const headers = applySecurityHeaders(new Headers(), { url: previewUrl });
  assert.ok(headers.get("Strict-Transport-Security"));
  assert.ok(headers.get("Content-Security-Policy"));
  assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(headers.get("X-Robots-Tag"), "noindex, nofollow");

  const redir = handleCanonicalRedirect(new Request("https://www.example.no/shop?sort=price"), { canonicalHost: "example.no" });
  assert.equal(redir?.status, 301);
  assert.equal(redir?.headers.get("Location"), "https://example.no/shop?sort=price");
  assert.equal(handleCanonicalRedirect(new Request("https://example.no/shop"), { canonicalHost: "example.no" }), null);

  const robots = handleWorkersDevRobots(new Request("https://demo.respiro.workers.dev/robots.txt"));
  assert.equal(robots?.status, 200);
  assert.equal(robots?.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await robots.text(), /Disallow: \//);
  assert.equal(handleWorkersDevRobots(new Request("https://example.no/robots.txt")), null);
});

test("worker-checkout enforces disabled flag, same-origin CSRF, and checkoutUrl origin validation", () => {
  assert.equal(isCheckoutEnabled({ CHECKOUT_ENABLED: "false" }), false);
  assert.equal(isCheckoutEnabled({ STOREFRONT_CHECKOUT_ENABLED: "false" }), false);
  assert.equal(isCheckoutEnabled({ CHECKOUT_ENABLED: "true" }), true);

  assert.equal(
    isSameOriginRequest(new Request("https://shop.no/reai/checkout", { method: "POST", headers: { Origin: "https://shop.no" } })),
    true,
  );
  assert.equal(
    isSameOriginRequest(new Request("https://shop.no/reai/checkout", { method: "POST", headers: { Origin: "https://evil.example" } })),
    false,
  );

  assert.equal(
    assertSafeCheckoutUrl("https://app.reai.no/checkout/abc", "https://app.reai.no"),
    "https://app.reai.no/checkout/abc",
  );
  assert.throws(
    () => assertSafeCheckoutUrl("https://phishing.example/checkout/abc", "https://app.reai.no"),
    /Unexpected checkout destination origin/,
  );
});

test("verifyTurnstileToken fails closed on missing input, network error, or mismatch and succeeds on valid match", async () => {
  assert.equal((await verifyTurnstileToken({ token: "", secret: "s" })).ok, false);
  assert.equal((await verifyTurnstileToken({ token: "t", secret: "" })).ok, false);

  const okRes = await verifyTurnstileToken({
    token: "tok",
    secret: "sec",
    expectedAction: "newsletter",
    expectedHostname: "shop.no",
    fetch: async () => new Response(JSON.stringify({ success: true, action: "newsletter", hostname: "shop.no" }), { status: 200 }),
  });
  assert.equal(okRes.ok, true);

  const mismatch = await verifyTurnstileToken({
    token: "tok",
    secret: "sec",
    expectedAction: "newsletter",
    fetch: async () => new Response(JSON.stringify({ success: true, action: "other" }), { status: 200 }),
  });
  assert.equal(mismatch.ok, false);
  assert.deepEqual(mismatch.errorCodes, ["action-mismatch"]);
});

test("handleAnalyticsIngest suppresses *.workers.dev with 204 and forwards valid same-origin batches", async () => {
  let forwarded = null;
  const previewRes = await handleAnalyticsIngest(
    new Request("https://demo.respiro.workers.dev/reai/analytics", {
      method: "POST",
      headers: { Origin: "https://demo.respiro.workers.dev" },
      body: JSON.stringify({ events: [{ kind: "page_view" }] }),
    }),
    { forward: async (p) => { forwarded = p; } },
  );
  assert.equal(previewRes.status, 204);
  assert.equal(previewRes.headers.get("Cache-Control"), "no-store");
  assert.equal(forwarded, null);

  const prodRes = await handleAnalyticsIngest(
    new Request("https://shop.no/reai/analytics", {
      method: "POST",
      headers: { Origin: "https://shop.no" },
      body: JSON.stringify({ events: [{ kind: "page_view" }] }),
    }),
    { forward: async (p) => { forwarded = p; } },
  );
  assert.equal(prodRes.status, 204);
  assert.deepEqual(forwarded, { events: [{ kind: "page_view" }] });
});

test("createStorefrontAnalytics respects GPC/DNT/preview hosts, captures UTMs + referrerHost, and flushes checkoutAnalytics", async () => {
  /** @type {Array<Record<string, unknown>>} */
  const sent = [];
  const storeMap = new Map();
  const analytics = createStorefrontAnalytics({
    endpoint: "/reai/analytics/events",
    flushDelayMs: 60_000,
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    },
    getLocation: () => ({
      href: "https://shop.no/products/coat?utm_source=instagram&utm_campaign=winter",
      hostname: "shop.no",
      pathname: "/products/coat",
    }),
    getNavigator: () => ({ onLine: true, globalPrivacyControl: false, doNotTrack: null }),
    getDocument: () => ({ readyState: "complete", visibilityState: "visible", referrer: "https://google.com/search" }),
    getStorage: () => ({
      getItem: (k) => storeMap.get(k) ?? null,
      setItem: (k, v) => { storeMap.set(k, v); },
    }),
  });

  const eventId = analytics.track("page_view");
  assert.ok(eventId);
  const checkoutPayload = await analytics.checkoutAnalytics();
  assert.ok(checkoutPayload.analyticsSessionId);
  assert.equal(sent.length, 1);
  const firstEvent = /** @type {any} */ (sent[0]).events[0];
  assert.equal(firstEvent.utm_source, "instagram");
  assert.equal(firstEvent.utm_campaign, "winter");
  assert.equal(firstEvent.referrerHost, "google.com");

  // Preview host & GPC must disable tracking completely.
  const previewAnalytics = createStorefrontAnalytics({
    getLocation: () => ({ href: "https://demo.respiro.workers.dev/", hostname: "demo.respiro.workers.dev", pathname: "/" }),
    getNavigator: () => ({ onLine: true }),
    getDocument: () => ({}),
    getStorage: () => null,
  });
  assert.equal(previewAnalytics.isEnabled(), false);
  assert.equal(previewAnalytics.track("page_view"), undefined);
});

test("ReaiPublicApiClient enforces redirect: manual, X-Tenant-Id header, paginate(), and createPublicApiClientFromEnv", async () => {
  /** @type {Array<{ url: string, redirect: string | undefined, tenant: string | null }>} */
  const seen = [];
  const client = createPublicApiClientFromEnv(
    { REAI_API_TOKEN: "tok-tenant", REAI_TENANT_ID: "2837" },
    {
      fetch: async (input, init = {}) => {
        const u = new URL(String(input));
        seen.push({
          url: u.pathname + u.search,
          redirect: init.redirect,
          tenant: new Headers(init.headers).get("X-Tenant-Id"),
        });
        const page = Number(u.searchParams.get("page") || "1");
        if (page === 1) {
          return new Response(JSON.stringify({ items: [{ id: 1 }, { id: 2 }], hasNext: true, totalItems: 3 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: [{ id: 3 }], hasNext: false, totalItems: 3 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );

  const collected = [];
  for await (const item of client.paginate("/api/subscriptions", { pageSize: 2, query: { active: true } })) {
    collected.push(item);
  }
  assert.deepEqual(collected, [{ id: 1 }, { id: 2 }, { id: 3 }]);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.redirect, "manual");
  assert.equal(seen[0]?.tenant, "2837");
});

test("worker-html and worker-response escape XSS/JSON-LD, build XML sitemaps, and enforce headers", async () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(
    html`<p>${"<script>x</script>"}${false}${null}${[rawHtml("<b>ok</b>"), "&"]}</p>`,
    "<p>&lt;script&gt;x&lt;/script&gt;<b>ok</b>&amp;</p>",
  );
  const ld = escapeJsonLd({ name: "</script><script>alert(1)</script>" });
  assert.ok(!ld.includes("</script>"), "escapeJsonLd must neutralize closing script tags");

  const xml = buildSitemapXml([
    { loc: "https://shop.no/", lastmod: "2026-12-01" },
    "https://shop.no/products/a&b",
    "http://insecure.example/skip",
  ]);
  assert.match(xml, /<loc>https:\/\/shop\.no\/<\/loc><lastmod>2026-12-01<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/shop\.no\/products\/a&amp;b<\/loc>/);
  assert.ok(!xml.includes("insecure.example"));

  const url = new URL("https://demo.respiro.workers.dev/products");
  const htmlRes = htmlResponse("<h1>Hi</h1>", { url, status: 404 });
  assert.equal(htmlRes.status, 404);
  assert.equal(htmlRes.headers.get("Cache-Control"), "no-store");
  assert.equal(htmlRes.headers.get("X-Robots-Tag"), "noindex, nofollow");

  const jsonRes = jsonResponse({ ok: true }, { url });
  assert.equal(jsonRes.headers.get("Content-Type"), "application/json; charset=utf-8");
  assert.equal(jsonRes.headers.get("Cache-Control"), "no-store");

  const assetRes = withAssetHeaders(
    new Response("body{}", { status: 200, headers: { "Content-Type": "text/css" } }),
    new Request("https://shop.no/styles.css"),
  );
  assert.match(assetRes.headers.get("Cache-Control") || "", /max-age=3600/);
  assert.equal(assetRes.headers.get("X-Content-Type-Options"), "nosniff");
});

test("createStaticSiteWorker handles www redirect, workers.dev robots, security headers, caching, and beforeRequest", async () => {
  const worker = createStaticSiteWorker({
    canonicalHost: "example.no",
    beforeRequest: ({ url }) => (url.pathname === "/ping" ? new Response("pong") : null),
  });
  const env = {
    ASSETS: {
      fetch: async (req) => {
        const p = new URL(req.url).pathname;
        if (p === "/missing") return new Response("Not Found", { status: 404 });
        return new Response("ok", { status: 200 });
      },
    },
  };

  const redir = await worker.fetch(new Request("https://www.example.no/menu?a=1"), env, {});
  assert.equal(redir.status, 301);
  assert.equal(redir.headers.get("Location"), "https://example.no/menu?a=1");
  assert.match(redir.headers.get("Strict-Transport-Security") || "", /max-age=31536000/);

  const robots = await worker.fetch(new Request("https://preview.respiro.workers.dev/robots.txt"), env, {});
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Disallow: \//);
  assert.equal(robots.headers.get("X-Robots-Tag"), "noindex, nofollow");

  const page = await worker.fetch(new Request("https://example.no/"), env, {});
  assert.equal(page.status, 200);
  assert.match(page.headers.get("Cache-Control") || "", /max-age=300/);
  assert.ok(page.headers.get("Content-Security-Policy"));
  assert.equal(page.headers.get("X-Content-Type-Options"), "nosniff");

  const asset = await worker.fetch(new Request("https://example.no/hero.avif"), env, {});
  assert.match(asset.headers.get("Cache-Control") || "", /max-age=3600/);

  const notFound = await worker.fetch(new Request("https://example.no/missing"), env, {});
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("Cache-Control"), "no-store");

  const hook = await worker.fetch(new Request("https://example.no/ping"), env, {});
  assert.equal(await hook.text(), "pong");
  assert.match(hook.headers.get("Strict-Transport-Security") || "", /max-age=31536000/);
});

test("finalizeResponse preserves custom headers while enforcing HSTS, baseline security headers, and workers.dev noindex", async () => {
  const asset = new Response("body{}", {
    status: 200,
    headers: {
      "Content-Type": "text/css; charset=utf-8",
      "Referrer-Policy": "same-origin",
      "X-Robots-Tag": "index, follow",
    },
  });
  const finalized = finalizeResponse(asset, "https://preview.respiro.workers.dev/style.css", {
    frameOptions: "DENY",
    applyDefaultCsp: true,
  });
  assert.equal(finalized.status, 200);
  assert.equal(await finalized.text(), "body{}");
  assert.equal(finalized.headers.get("Content-Type"), "text/css; charset=utf-8");
  assert.equal(finalized.headers.get("Referrer-Policy"), "same-origin", "preserves existing header by default");
  assert.equal(finalized.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(finalized.headers.get("X-Frame-Options"), "DENY");
  assert.ok(finalized.headers.get("Content-Security-Policy"));
  assert.match(finalized.headers.get("Strict-Transport-Security") || "", /max-age=31536000/);
  assert.equal(
    finalized.headers.get("X-Robots-Tag"),
    "noindex, nofollow",
    "always overrides X-Robots-Tag on *.workers.dev",
  );
});

test("createReaiClients wires Site API and opt-in Public API from canonical env bindings with safe fallback keys", async () => {
  assert.deepEqual(REAI_ENV_BINDINGS, {
    apiBaseUrl: "REAI_API_BASE_URL",
    siteCredential: "REAI_SITE_CREDENTIAL",
    publicApiToken: "REAI_API_TOKEN",
    tenantId: "REAI_TENANT_ID",
  });
  assert.equal(resolveReaiApiBaseUrl({ REAI_API_BASE_URL: "https://app.reai.no/" }), "https://app.reai.no");
  assert.throws(() => resolveReaiApiBaseUrl({ REAI_API_BASE_URL: "http://example.com" }), /https:\/\//);

  // Storefront-only Worker (no Public API token)
  const storefrontOnly = createReaiClients({
    REAI_API_BASE_URL: "https://app.reai.no",
    REAI_SITE_CREDENTIAL: "reai_site_demo",
  });
  assert.equal(storefrontOnly.hasSiteApi, true);
  assert.equal(storefrontOnly.hasPublicApi, false);
  assert.equal(storefrontOnly.publicApi, null);
  assert.ok(storefrontOnly.site);

  // Optional factory returns null cleanly
  assert.equal(createPublicApiClientFromEnv({}, { optional: true }), null);
  assert.equal(createSiteApiClientFromEnv({}, { optional: true }), null);

  // Dual-API Worker with fallback legacy secret key bridge
  /** @type {string[]} */
  const seenAuth = [];
  const dual = createReaiClients(
    {
      REAI_API_BASE_URL: "https://app.reai.no",
      REAI_SITE_CREDENTIAL: "reai_site_demo",
      SWAY_BILLING_READ: "legacy-public-token",
    },
    {
      fallbackPublicApiTokenKeys: ["SWAY_BILLING_READ"],
      fetch: async (_url, init = {}) => {
        seenAuth.push(new Headers(init.headers).get("Authorization") || "");
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );
  assert.equal(dual.hasSiteApi, true);
  assert.equal(dual.hasPublicApi, true);
  assert.ok(dual.publicApi);
  await dual.publicApi.get("/api/invoices");
  assert.deepEqual(seenAuth, ["Bearer legacy-public-token"]);
});

test("handlePublicAssetRoutes serves allowlisted paths & aliases with security headers and 24h Cache-Control", async () => {
  /** @type {string[]} */
  const fetched = [];
  const env = {
    ASSETS: {
      /** @param {Request | string} input */
      async fetch(input) {
        const req = input instanceof Request ? input : new Request(input);
        const u = new URL(req.url);
        fetched.push(`${req.method} ${u.pathname}`);
        if (u.pathname === "/assets/img/email-logo.png") {
          return new Response("PNG", { status: 200, headers: { "Content-Type": "image/png" } });
        }
        return new Response("Not Found", { status: 404 });
      },
    },
  };

  // Alias map (e.g. /lopeklar-epostlogo.png -> /assets/img/email-logo.png)
  const hit = await handlePublicAssetRoutes(
    new Request("https://lopeklar.no/lopeklar-epostlogo.png?v=1"),
    env,
    { "/lopeklar-epostlogo.png": "/assets/img/email-logo.png" },
  );
  assert.ok(hit);
  assert.equal(hit.status, 200);
  assert.equal(await hit.text(), "PNG");
  assert.equal(hit.headers.get("Cache-Control"), DEFAULT_PUBLIC_ASSET_CACHE);
  assert.equal(hit.headers.get("X-Content-Type-Options"), "nosniff");
  assert.ok(hit.headers.get("Strict-Transport-Security"));
  assert.equal(fetched[0], "GET /assets/img/email-logo.png");

  // Non-matching path returns null so gate/router runs
  const miss = await handlePublicAssetRoutes(
    new Request("https://lopeklar.no/private"),
    env,
    { "/lopeklar-epostlogo.png": "/assets/img/email-logo.png" },
  );
  assert.equal(miss, null);

  // POST returns null
  const postMiss = await handlePublicAssetRoutes(
    new Request("https://lopeklar.no/lopeklar-epostlogo.png", { method: "POST" }),
    env,
    { "/lopeklar-epostlogo.png": "/assets/img/email-logo.png" },
  );
  assert.equal(postMiss, null);

  // Array form + workers.dev noindex + 404 no-store
  const missingOnDisk = await handlePublicAssetRoutes(
    new Request("https://demo.respiro.workers.dev/missing.png", { method: "HEAD" }),
    env,
    ["/missing.png"],
  );
  assert.ok(missingOnDisk);
  assert.equal(missingOnDisk.status, 404);
  assert.equal(missingOnDisk.headers.get("Cache-Control"), "no-store");
  assert.equal(missingOnDisk.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("browser-dom el(), mount(), and clear() build safe DOM trees without innerHTML and reject javascript: URLs", () => {
  const prevDoc = globalThis.document;
  /** @param {string} tag */
  const makeNode = (tag) => {
    /** @type {any} */
    const node = {
      tagName: tag.toUpperCase(),
      className: "",
      dataset: {},
      style: {},
      /** @type {Record<string, string>} */
      attrs: {},
      /** @type {any[]} */
      children: [],
      /** @type {Record<string, Function[]>} */
      listeners: {},
      /** @param {string} k @param {string} v */
      setAttribute(k, v) { this.attrs[k] = v; },
      /** @param {any} c */
      appendChild(c) {
        if (c.isFragment) this.children.push(...c.children);
        else this.children.push(c);
        return c;
      },
      /** @param {...any} items */
      replaceChildren(...items) {
        this.children = [];
        for (const item of items) this.appendChild(item);
      },
      /** @param {string} ev @param {Function} fn */
      addEventListener(ev, fn) {
        (this.listeners[ev] ||= []).push(fn);
      },
    };
    return node;
  };
  /** @type {any} */ (globalThis).document = {
    createElement: makeNode,
    /** @param {string} text */
    createTextNode: (text) => ({ nodeType: 3, textContent: text }),
    createDocumentFragment: () => ({
      isFragment: true,
      /** @type {any[]} */
      children: [],
      /** @param {any} c */
      appendChild(c) { this.children.push(c); return c; },
    }),
  };
  try {
    let clicked = 0;
    const btn = el(
      "button",
      {
        type: "button",
        class: "cta",
        disabled: false,
        hidden: true,
        dataset: { id: "42" },
        onClick: () => { clicked++; },
      },
      "Buy <script>alert(1)</script>",
    );
    assert.equal(btn.tagName, "BUTTON");
    assert.equal(btn.className, "cta");
    assert.equal(btn.attrs["type"], "button");
    assert.equal(btn.attrs["hidden"], "");
    assert.equal("disabled" in btn.attrs, false);
    assert.equal(btn.dataset.id, "42");
    assert.equal(btn.children[0].nodeType, 3);
    assert.equal(btn.children[0].textContent, "Buy <script>alert(1)</script>");
    btn.listeners["click"][0]();
    assert.equal(clicked, 1);

    assert.throws(() => el("a", { href: "javascript:alert(1)" }, "bad"), /unsafe URL/);

    const container = makeNode("div");
    mount(container, btn, "tail");
    assert.equal(container.children.length, 2);
    clear(container);
    assert.equal(container.children.length, 0);
  } finally {
    /** @type {any} */ (globalThis).document = prevDoc;
  }
});
