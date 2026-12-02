import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseJsonc } from "./jsonc.mjs";
import { scanHtml } from "./html-scanner.mjs";
import { allRules, lintFleet, lintRepo } from "./lint.mjs";

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "reai-site-lint-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }
}

test("parseJsonc strips line/block comments and trailing commas while preserving URLs in strings", () => {
  const parsed = parseJsonc(`{
    "$schema": "https://unpkg.com/wrangler/config-schema.json", // keep URL intact
    /* block comment */
    "name": "demo",
    "routes": [{ "pattern": "example.no", "custom_domain": true, },],
  }`);
  assert.equal(parsed.$schema, "https://unpkg.com/wrangler/config-schema.json");
  assert.equal(parsed.name, "demo");
  assert.equal(parsed.routes[0].pattern, "example.no");
});

test("scanHtml skips comments and rawtext script/style bodies and tracks accurate line numbers", () => {
  const html = [
    "<!doctype html>",
    '<html lang="nb">',
    "<!-- <img src='ignored.png'> -->",
    "<script>const x = '<button><a href=\"#\">x</a></button>';</script>",
    '<body><img src="/logo.svg" alt="Logo"></body>',
    "</html>",
  ].join("\n");
  const tokens = scanHtml(html);
  const imgs = tokens.filter((t) => t.name === "img");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].line, 5);
  assert.equal(imgs[0].attrs.get("alt"), "Logo");
  assert.equal(tokens.filter((t) => t.name === "button").length, 0);
});

test("catches every CSS, HTML, JS, Worker, Site API, Wrangler, and Structure anti-rot violation with lines and hints", async () => {
  await withTempDir(async (dir) => {
    await writeFiles(dir, {
      "wrangler.jsonc": JSON.stringify({
        name: "bad-store",
        main: "./src/missing-worker.js",
        workers_dev: true,
        vars: { REAI_SITE_CREDENTIAL: "hardcoded-secret", REAI_API_BASE_URL: "http://localhost:8080", CHECKOUT_ENABLED: "true" },
        previews: { vars: { REAI_API_BASE_URL: "https://app.reai.no" } },
        routes: [{ pattern: "shop.example" }, { pattern: "www.shop.example" }],
      }),
      "packages/reai-site-client/client.mjs": `export function site() { return fetch("https://app.reai.no/site/v1/site"); }\n`,
      "src/worker.js": `
        import fs from "node:fs";
        const secret = "reai_site_1234567890abcdef1234";
        // @ts-ignore
        var oldVar = 1;
        console.log(oldVar);
        alert("hi");
        debugger;
        eval("1+1");
        setTimeout("console.error(1)", 10);
        obj.__proto__ = {};
        export default {
          async fetch(req, env, ctx) {
            const k = \`https://reai-starter-cache.invalid/site/\${host}\`;
            caches.default.put("availabilities", new Response("ok"));
            ctx.waitUntil(refreshStorefront(env, cached));
            if (path === "/reai/analytics") return new Response(null, { status: 204 });
            if (path === "/newsletter") await fetch("https://app.reai.no/site/v1/site");
            const session = await client.createCheckoutSession();
            const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Credentials": "true" };
            try { return new Response(session.checkoutUrl, { headers }); } catch {}
            return new Response(error.stack);
          }
        };
      `,
      "public/old.bmp": "bm",
      "public/hero.jpg": "x".repeat(600 * 1024),
      "public/font.ttf": "ttf",
      "public/huge.css": ".x { color: red; }\n".repeat(9000),
      "public/huge.js": "const x = 1;\n".repeat(9000),
      "public/legacy.js": "// uses lazysizes and jquery.min.js\n",
      "public/styles.css": `
        @import url("https://fonts.googleapis.com/css2?family=Inter");
        @font-face { font-family: "Demo"; src: url("/font.woff2"); }
        @keyframes spin { to { transform: rotate(360deg) !important; } }
        .card {
          -webkit-transition: opacity 0.2s;
          word-wrap: break-word;
          transition: all 0.2s;
          min-height: 100vh;
          float: left;
          color: #12345;
          width: expression(document.body.clientWidth);
          background: url("/missing-bg.webp");
        }
      `,
      "public/index.html": `<!doctype html>
        <html>
        <head>
          <meta http-equiv="refresh" content="5;url=https://other.example">
          <link rel="stylesheet" href="/missing.css">
          <script src="https://unpkg.com/foo/bar.js"></script>
        </head>
        <body>
          <label for="missing-input">Email</label>
          <div id="dup" tabindex="3"></div><div id="dup"></div>
          <iframe src="https://example.com/embed"></iframe>
          <button>No Type</button>
          <video autoplay src="/clip.mp4"></video>
          <center><img src="http://cdn.example.com/a.jpg"></center>
          <a href="#">Dead</a>
          <a href="/buy"><button type="button">Nested</button></a>
          <a href="https://other.example" target="_blank" onclick="alert(1)">Link</a>
        </body>
        </html>`,
    });

    const result = await lintRepo(dir);
    const seen = new Set(result.findings.map((f) => f.rule));

    const mustCatch = [
      "wrangler/no-hardcoded-secrets",
      "site-api/no-nonprod-api-url",
      "wrangler/observability",
      "wrangler/previews-checkout-disabled",
      "structure/agents-md",
      "structure/wrangler-entrypoints",
      "worker/cache-key-isolation",
      "worker/no-leaked-secrets",
      "worker/site-api-client-boundary",
      "worker/client-timeout",
      "worker/hsts",
      "worker/workers-dev-noindex",
      "worker/security-headers",
      "worker/www-redirect",
      "worker/waituntil-catch",
      "worker/checkout-enabled-guard",
      "worker/analytics-workers-dev-guard",
      "worker/no-error-stack-leak",
      "worker/no-wildcard-cors-credentials",
      "worker/no-node-fs-child-process",
      "site-api/no-cached-availability",
      "site-api/checkout-destination-guard",
      "worker/email-form-turnstile",
      "css/no-legacy-vendor-prefixes",
      "css/no-import",
      "css/no-deprecated-properties",
      "css/no-transition-all",
      "css/no-external-cdn",
      "css/local-asset-exists",
      "css/prefers-reduced-motion",
      "css/font-display-swap",
      "css/no-invalid-hex",
      "css/no-important-in-keyframes",
      "css/no-css-expression",
      "css/no-100vh",
      "css/no-float-layout",
      "html/local-asset-exists",
      "html/no-inline-event-handlers",
      "html/no-external-cdn",
      "html/no-mixed-content",
      "html/link-noopener",
      "html/img-alt",
      "html/no-deprecated-tags",
      "html/lang-attr",
      "html/page-title",
      "html/charset-utf8",
      "html/meta-description",
      "html/no-duplicate-id",
      "html/no-empty-href",
      "html/no-autoplay-unmuted-video",
      "html/no-nested-interactive",
      "html/label-for-exists",
      "html/no-sync-script-in-head",
      "html/no-meta-refresh",
      "html/no-positive-tabindex",
      "html/no-unlabeled-iframe",
      "html/button-type",
      "html/viewport-meta",
      "js/no-unsafe-sinks",
      "js/no-implied-eval",
      "js/no-var",
      "js/no-console-log",
      "js/no-alert-confirm-prompt",
      "js/no-debugger",
      "js/no-proto-or-with",
      "js/no-ts-ignore",
      "js/no-empty-catch",
      "assets/no-legacy-bitmap",
      "assets/max-css-size",
      "assets/max-js-size",
      "assets/no-legacy-libraries",
      "assets/prefer-avif",
      "assets/no-oversized-image",
      "assets/prefer-woff2-fonts",
    ];

    for (const rule of mustCatch) {
      assert.ok(seen.has(rule), `expected rule "${rule}" to fire (seen: ${[...seen].join(", ")})`);
    }
    for (const f of result.findings) {
      assert.ok(f.hint && f.hint.length > 5, `expected actionable hint for ${f.rule}`);
      if (f.rule.startsWith("css/") || f.rule.startsWith("html/") || f.rule.startsWith("js/")) {
        assert.ok((f.line || 0) > 0, `expected positive line number for ${f.rule}`);
      }
    }
  });
});

test("passes a clean modern ReAI storefront with 0 errors and 0 warnings", async () => {
  await withTempDir(async (dir) => {
    await writeFiles(dir, {
      "AGENTS.md": "# Clean Store\n",
      "wrangler.jsonc": JSON.stringify({
        name: "clean-store",
        main: "./src/worker.js",
        compatibility_date: "2026-12-01",
        workers_dev: true,
        observability: { enabled: true },
        vars: { REAI_API_BASE_URL: "https://app.reai.no" },
        previews: { vars: { REAI_API_BASE_URL: "https://app.reai.no", CHECKOUT_ENABLED: "false" } },
      }),
      "packages/reai-site-client/client.mjs": `export class ReaiSiteClient { fetch(u) { return fetch(u, { signal: AbortSignal.timeout(15000) }); } }\n`,
      "src/worker.js": `
        async function prefix(origin, apiUrl, cred) {
          const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([origin, apiUrl, cred])));
          return "https://reai-site-cache.invalid/" + Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
        }
        export default {
          async fetch(request, env) {
            const url = new URL(request.url);
            if (env.CHECKOUT_ENABLED === "false" && url.pathname === "/checkout/start") return new Response("disabled", { status: 403 });
            const cached = await caches.default.match(new Request(await prefix(url.origin, env.REAI_API_BASE_URL, env.REAI_SITE_CREDENTIAL)));
            const headers = new Headers({
              "Strict-Transport-Security": "max-age=31536000",
              "Content-Security-Policy": "default-src 'self'",
              "X-Content-Type-Options": "nosniff",
              "Referrer-Policy": "strict-origin-when-cross-origin",
              "Permissions-Policy": "camera=()",
              "ETag": 'W/"1"',
            });
            if (url.hostname.endsWith(".workers.dev")) headers.set("X-Robots-Tag", "noindex, nofollow");
            return cached || new Response("ok", { headers });
          },
        };
      `,
      "public/styles.css": `
        @font-face { font-family: "Brand"; src: url("/brand.woff2"); font-display: swap; }
        @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
        @media (prefers-reduced-motion: reduce) { * { animation: none; } }
        .hero { display: grid; gap: 1rem; min-height: 100dvh; overflow-wrap: anywhere; transition: opacity 150ms ease; color: #112233; }
      `,
      "public/brand.woff2": "woff2",
      "public/hero.jpg": "x".repeat(600 * 1024),
      "public/hero.jpg.1440.deadbeef12345678.avif": "avif-rendition",
      "public/assets/email-logo.png": "png-for-email",
      "public/app.js": `const ready = true;\nif (!ready) console.error("not ready");\n`,
      "public/index.html": `<!doctype html>
        <html lang="nb">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>Clean Store</title>
          <meta name="description" content="Modern ReAI storefront">
          <link rel="stylesheet" href="/styles.css">
          <script type="module" src="/app.js"></script>
        </head>
        <body>
          <label for="email">Email</label>
          <input id="email" type="email">
          <a href="https://reai.no" target="_blank" rel="noopener noreferrer">ReAI</a>
          <img src="/brand.woff2" alt="" width="16" height="16">
        </body>
        </html>`,
    });

    const result = await lintRepo(dir);
    assert.equal(result.errors, 0, JSON.stringify(result.findings, null, 2));
    assert.equal(result.warnings, 0, JSON.stringify(result.findings, null, 2));
  });
});

test("inline reai-site-lint-ignore suppresses only when a reason is provided", async () => {
  await withTempDir(async (dir) => {
    await writeFiles(dir, {
      "AGENTS.md": "# Ignore test\n",
      "public/app.js": [
        "// reai-site-lint-ignore js/no-var: legacy browser widget shim",
        "var okWithReason = 1;",
        "// reai-site-lint-ignore js/no-debugger",
        "debugger;",
      ].join("\n"),
    });

    const result = await lintRepo(dir);
    const rules = result.findings.map((f) => f.rule);
    assert.ok(!rules.includes("js/no-var"), "expected js/no-var to be suppressed when reason is given");
    assert.ok(rules.includes("js/no-debugger"), "expected js/no-debugger NOT to be suppressed without reason");
    assert.ok(rules.includes("lint/ignore-requires-reason"), "expected missing ignore reason to error");
  });
});

test("performance: lints a 100-file synthetic repo in <250ms and a 10-repo parallel fleet in <350ms", async () => {
  await withTempDir(async (root) => {
    const bigRepo = path.join(root, "big-repo");
    /** @type {Record<string, string>} */
    const files = {
      "AGENTS.md": "# Big Repo\n",
      "public/styles.css": ".a { display: grid; gap: 1rem; }\n",
    };
    for (let i = 0; i < 100; i++) {
      files[`public/page-${i}.html`] = `<!doctype html><html lang="nb"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page ${i}</title><meta name="description" content="Page ${i}"><link rel="stylesheet" href="/styles.css"></head><body><h1>Page ${i}</h1></body></html>`;
    }
    await writeFiles(bigRepo, files);

    const single = await lintRepo(bigRepo);
    assert.equal(single.errors, 0);
    assert.ok(single.durationMs < 250, `expected 100-file repo lint <250ms, took ${single.durationMs}ms`);

    const fleetDirs = [];
    for (let r = 0; r < 10; r++) {
      const repoDir = path.join(root, `site-${r}`);
      fleetDirs.push(repoDir);
      await writeFiles(repoDir, {
        "AGENTS.md": `# Site ${r}\n`,
        "public/styles.css": ".x { display: flex; gap: 8px; }\n",
        "public/index.html": `<!doctype html><html lang="nb"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Site ${r}</title><meta name="description" content="Site ${r}"><link rel="stylesheet" href="/styles.css"></head><body><main>ok</main></body></html>`,
      });
    }
    const fleet = await lintFleet(fleetDirs);
    assert.equal(fleet.repos, 10);
    assert.equal(fleet.errors, 0);
    assert.ok(fleet.durationMs < 350, `expected 10-repo parallel fleet lint <350ms, took ${fleet.durationMs}ms`);
  });
});

test("allRules returns non-empty catalog with unique ids", () => {
  const rules = allRules();
  assert.ok(rules.length >= 30);
  const ids = new Set(rules.map((r) => r.id));
  assert.equal(ids.size, rules.length);
  const oversized = rules.find((r) => r.id === "assets/no-oversized-image");
  assert.equal(oversized?.severity, "error");
});

test("html/button-type, assets/no-oversized-image, assets/kebab-case-filename, html/img-dimensions, html/no-multiple-h1, html/no-placeholder-text, and css/no-magic-z-index fail as hard errors", async () => {
  await withTempDir(async (dir) => {
    await writeFiles(dir, {
      "AGENTS.md": "# Severity test\n",
      "public/Bad_Hero.jpg": "x".repeat(520 * 1024),
      "public/styles.css": ".modal { z-index: 99999; }\n",
      "public/index.html": `<!doctype html><html lang="nb"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T</title><meta name="description" content="D"></head><body><h1>One</h1><h1>Two</h1><p>Lorem ipsum dolor</p><img src="/Bad_Hero.jpg" alt="Hero"><button>Click</button></body></html>`,
    });
    const result = await lintRepo(dir);
    for (const ruleId of [
      "html/button-type",
      "assets/no-oversized-image",
      "assets/kebab-case-filename",
      "html/img-dimensions",
      "html/no-multiple-h1",
      "html/no-placeholder-text",
      "css/no-magic-z-index",
    ]) {
      const f = result.findings.find((x) => x.rule === ruleId);
      assert.equal(f?.severity, "error", `${ruleId} must be severity error (got ${JSON.stringify(f)})`);
    }
  });
});

test("sdk/manifest-integrity, worker/no-unsafe-eval-csp, js/no-legacy-xhr, js/no-document-domain, html/og-image-absolute, and html/canonical-https fail as hard errors", async () => {
  await withTempDir(async (dir) => {
    await writeFiles(dir, {
      "AGENTS.md": "# Deep rules test\n",
      "packages/reai-site-sdk/sdk-manifest.json": JSON.stringify({
        package: "@reai/site-sdk",
        version: "1.1.0",
        files: { "packages/reai-site-sdk/version.mjs": "0".repeat(64) },
      }),
      "packages/reai-site-sdk/version.mjs": 'export const SDK_VERSION = "tampered";\n',
      "src/worker.js": `const csp = "script-src 'self' 'unsafe-eval'";\nconst x = new XMLHttpRequest();\ndocument.domain = "example.com";\n`,
      "public/index.html": `<!doctype html><html lang="nb"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T</title><meta name="description" content="D"><meta property="og:image" content="/assets/og.png"><link rel="canonical" href="http://shop.no/"></head><body><h1>Hi</h1></body></html>`,
    });
    const result = await lintRepo(dir);
    for (const ruleId of [
      "sdk/manifest-integrity",
      "worker/no-unsafe-eval-csp",
      "js/no-legacy-xhr",
      "js/no-document-domain",
      "html/og-image-absolute",
      "html/canonical-https",
    ]) {
      const f = result.findings.find((x) => x.rule === ruleId);
      assert.equal(f?.severity, "error", `${ruleId} must be severity error (got ${JSON.stringify(f)})`);
    }
  });
});
