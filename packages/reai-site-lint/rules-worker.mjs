import { lineNumberAt } from "./html-scanner.mjs";

const SHARED_CACHE_HOST_RE = /reai-(?:starter|demo)-cache\.invalid/;
const DIRECT_SITE_API_FETCH_RE = /fetch\s*\([^)]*\/site\/v1\//;
const LEAKED_SECRET_RE = /reai_site_[A-Za-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const WAIT_UNTIL_REFRESH_RE = /waitUntil\(\s*refreshStorefront\([^)]*\)\s*\)/;
const ERROR_STACK_LEAK_RE = /\b(?:error|err)\.stack\b/;
const NODE_ONLY_FS_RE = /from\s+["'](?:node:)?(?:fs|child_process)["']/;
const CACHED_AVAILABILITY_RE = /caches\.default\.put\s*\([^)]*availabilit/i;

/** @param {string} relPath */
function isCliOrToolPath(relPath) {
  return relPath.includes("/github/") || relPath.includes("/tools/") || relPath.startsWith("tools/") || relPath.startsWith("scripts/");
}

/** @returns {import("./lint.mjs").LintRule[]} */
export function workerRules() {
  return [
    {
      id: "worker/cache-key-isolation",
      severity: "error",
      description: "Site API caches.default keys must be isolated per store/origin/credential",
      run(repo) {
        if (repo.workerSources.length === 0) return [];
        const out = [];
        for (const src of repo.workerSources) {
          if (src.content.includes("crypto.subtle.digest")) continue;
          const m = SHARED_CACHE_HOST_RE.exec(src.content);
          if (m) {
            out.push({
              rule: "worker/cache-key-isolation",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              line: lineNumberAt(src.content, m.index),
              message: `uses shared unscoped cache key host "${m[0]}"`,
              hint: "derive a SHA-256 prefix from [url.origin, apiBaseUrl, env.REAI_SITE_CREDENTIAL] (https://reai-site-cache.invalid/<hex>/...)",
            });
          }
        }
        if (out.length > 0) return out;
        const code = repo.allWorkerCode;
        if (!code.includes("caches.default") || !code.includes(".invalid/")) return [];
        const hasDigest = code.includes("crypto.subtle.digest");
        const hasOrigin = code.includes(".origin") || code.includes("origin");
        const hasPerSiteKey = code.includes("createReaiStorefrontWorker") && code.includes("cacheKey");
        if (!hasDigest && !hasOrigin && !hasPerSiteKey) {
          return [{
            rule: "worker/cache-key-isolation",
            severity: "error",
            repo: repo.name,
            message: "uses caches.default with a synthetic .invalid/ cache key without scoping by credential digest, origin, or per-site cacheKey",
            hint: "hash [url.origin, apiBaseUrl, env.REAI_SITE_CREDENTIAL] with crypto.subtle.digest('SHA-256', ...) into the cache key",
          }];
        }
        return [];
      },
    },
    {
      id: "worker/no-leaked-secrets",
      severity: "error",
      description: "Prohibit hardcoded ReAI site tokens or private key blocks in Worker or frontend source",
      run(repo) {
        const out = [];
        for (const f of [...repo.workerSources, ...repo.frontendJs, ...repo.frontendHtml]) {
          const m = LEAKED_SECRET_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "worker/no-leaked-secrets",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: "contains hardcoded ReAI site credential or private key material",
              hint: "rotate the leaked credential immediately and inject it via wrangler secret put REAI_SITE_CREDENTIAL",
            });
          }
        }
        return out;
      },
    },
    {
      id: "worker/site-api-client-boundary",
      severity: "error",
      description: "Site API calls must go through ReaiSiteClient rather than direct fetch() calls to /site/v1/",
      run(repo) {
        const out = [];
        for (const src of repo.workerSources) {
          if (src.relPath.endsWith(".type-test.mjs") || src.relPath.startsWith("demo/content/")) continue;
          const m = DIRECT_SITE_API_FETCH_RE.exec(src.content);
          if (m) {
            out.push({
              rule: "worker/site-api-client-boundary",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              line: lineNumberAt(src.content, m.index),
              message: "calls fetch() directly against /site/v1/",
              hint: "route all Site API calls through ReaiSiteClient in packages/reai-site-client/client.mjs",
            });
          }
        }
        return out;
      },
    },
    {
      id: "worker/client-timeout",
      severity: "error",
      description: "Site API client (reai-site-client/client.mjs) must apply a default AbortSignal.timeout",
      run(repo) {
        const out = [];
        for (const src of repo.clientSources) {
          if (!src.content.includes("AbortSignal.timeout")) {
            out.push({
              rule: "worker/client-timeout",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              message: "Site API client does not configure a default AbortSignal.timeout",
              hint: "pass signal: AbortSignal.timeout(timeoutMs) on upstream fetch calls so hung requests fail fast",
            });
          }
        }
        return out;
      },
    },
    {
      id: "worker/hsts",
      severity: "error",
      description: "Every Worker must set Strict-Transport-Security on HTTPS responses",
      run(repo) {
        if (repo.workerSources.length === 0) return [];
        if (!repo.allWorkerCode.toLowerCase().includes("strict-transport-security")) {
          return [{
            rule: "worker/hsts",
            severity: "error",
            repo: repo.name,
            message: "Worker source never sets Strict-Transport-Security header",
            hint: 'set "Strict-Transport-Security": "max-age=31536000" on HTTPS responses',
          }];
        }
        return [];
      },
    },
    {
      id: "worker/workers-dev-noindex",
      severity: "error",
      description: "Workers with workers_dev enabled must guard *.workers.dev with X-Robots-Tag: noindex",
      run(repo) {
        const needsGuard = repo.wranglers.some((w) => !w.parseErr && (w.workersDev === null || w.workersDev === true));
        if (!needsGuard || repo.workerSources.length === 0) return [];
        const lower = repo.allWorkerCode.toLowerCase();
        const hasHeader = lower.includes("x-robots-tag") && lower.includes("noindex");
        const hasHostCheck = lower.includes("workers.dev") || (lower.includes(".hostname") && lower.includes("x-robots-tag"));
        if (!hasHeader || !hasHostCheck) {
          return [{
            rule: "worker/workers-dev-noindex",
            severity: "error",
            repo: repo.name,
            message: "Worker has workers_dev enabled but does not guard *.workers.dev with X-Robots-Tag: noindex",
            hint: 'set headers.set("X-Robots-Tag", "noindex, nofollow") when url.hostname.endsWith(".workers.dev")',
          }];
        }
        return [];
      },
    },
    {
      id: "worker/security-headers",
      severity: "error",
      description: "Workers must set Content-Security-Policy, X-Content-Type-Options, Referrer-Policy, and Permissions-Policy",
      run(repo) {
        if (repo.workerSources.length === 0) return [];
        const lower = repo.allWorkerCode.toLowerCase();
        const missing = [
          "content-security-policy",
          "x-content-type-options",
          "referrer-policy",
          "permissions-policy",
        ].filter((h) => !lower.includes(h));
        if (missing.length > 0) {
          return [{
            rule: "worker/security-headers",
            severity: "error",
            repo: repo.name,
            message: `missing security headers in Worker code: ${missing.join(", ")}`,
            hint: "add all four baseline security headers on HTML/JSON responses",
          }];
        }
        return [];
      },
    },
    {
      id: "worker/no-unsafe-eval-csp",
      severity: "error",
      description: "Prohibit 'unsafe-eval' in Content-Security-Policy headers in Cloudflare Worker code",
      run(repo) {
        const out = [];
        for (const src of repo.workerSources) {
          const idx = src.content.toLowerCase().indexOf("'unsafe-eval'");
          if (idx !== -1) {
            out.push({
              rule: "worker/no-unsafe-eval-csp",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              line: lineNumberAt(src.content, idx),
              message: "CSP permits 'unsafe-eval'",
              hint: "remove 'unsafe-eval' from Content-Security-Policy; modern zero-dep storefronts never need dynamic eval",
            });
          }
        }
        return out;
      },
    },
    {
      id: "worker/www-redirect",
      severity: "error",
      description: "Workers binding both apex and www.<domain> routes must implement a www canonical redirect",
      run(repo) {
        const dualDomains = [];
        for (const w of repo.wranglers) {
          if (w.parseErr || w.isLegacy || w.isAlias || w.isTemplate) continue;
          const hosts = new Set(w.routes.map((r) => r.pattern.replace(/\/\*$/, "").replace(/\/$/, "").toLowerCase()));
          for (const h of hosts) {
            if (h.startsWith("www.") && hosts.has(h.slice(4))) dualDomains.push(h.slice(4));
          }
        }
        if (dualDomains.length === 0) return [];
        const lower = repo.allWorkerCode.toLowerCase();
        if (!lower.includes("www.") && !lower.includes("canonicalhost") && !lower.includes("canonical_host") && !lower.includes("canonicalorigin")) {
          return [{
            rule: "worker/www-redirect",
            severity: "error",
            repo: repo.name,
            message: `binds both apex and www for ${dualDomains.join(", ")} without a www->apex redirect in Worker code`,
            hint: "301/308 redirect www.<domain> requests to the canonical apex origin",
          }];
        }
        return [];
      },
    },
    {
      id: "worker/waituntil-catch",
      severity: "error",
      description: "Background waitUntil(refreshStorefront(...)) calls must attach .catch()",
      run(repo) {
        const out = [];
        for (const src of repo.workerSources) {
          const m = WAIT_UNTIL_REFRESH_RE.exec(src.content);
          if (m) {
            out.push({
              rule: "worker/waituntil-catch",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              line: lineNumberAt(src.content, m.index),
              message: "waitUntil(refreshStorefront(...)) is missing a .catch() handler",
              hint: "attach .catch(console.error) so background revalidations never trigger unhandled rejections",
            });
          }
        }
        return out;
      },
    },
    {
      id: "worker/checkout-enabled-guard",
      severity: "error",
      description: "If wrangler.jsonc sets CHECKOUT_ENABLED, Worker code must read and enforce it",
      run(repo) {
        let cfgFile = "";
        for (const w of repo.wranglers) {
          if (w.parseErr || w.isTemplate) continue;
          if ("CHECKOUT_ENABLED" in w.vars || "CHECKOUT_ENABLED" in w.previewVars) {
            cfgFile = w.relPath;
            break;
          }
        }
        if (!cfgFile) return [];
        const code = repo.allWorkerCode;
        if (!code.includes(".CHECKOUT_ENABLED") && !code.includes('["CHECKOUT_ENABLED"]') && !code.includes("['CHECKOUT_ENABLED']")) {
          return [{
            rule: "worker/checkout-enabled-guard",
            severity: "error",
            repo: repo.name,
            file: cfgFile,
            message: "CHECKOUT_ENABLED is configured in wrangler.jsonc but never enforced in Worker code",
            hint: 'reject checkout POSTs with 403 when env.CHECKOUT_ENABLED === "false"',
          }];
        }
        return [];
      },
    },
    {
      id: "worker/analytics-workers-dev-guard",
      severity: "error",
      description: "Workers exposing /reai/analytics must suppress analytics ingestion on *.workers.dev previews",
      run(repo) {
        if (repo.workerSources.length === 0) return [];
        const code = repo.allWorkerCode;
        if (!code.includes('"/reai/analytics"') && !code.includes("'/reai/analytics'")) return [];
        if (!code.includes(".workers.dev")) {
          return [{
            rule: "worker/analytics-workers-dev-guard",
            severity: "error",
            repo: repo.name,
            message: "handles /reai/analytics without guarding against *.workers.dev preview traffic",
            hint: 'return 204 No Content (with Cache-Control: no-store) when url.hostname.endsWith(".workers.dev")',
          }];
        }
        return [];
      },
    },
    {
      id: "worker/no-error-stack-leak",
      severity: "error",
      description: "Prohibit exposing error.stack in Cloudflare Worker runtime code",
      run(repo) {
        const out = [];
        for (const src of repo.workerSources) {
          if (isCliOrToolPath(src.relPath)) continue;
          const m = ERROR_STACK_LEAK_RE.exec(src.content);
          if (m) {
            out.push({
              rule: "worker/no-error-stack-leak",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              line: lineNumberAt(src.content, m.index),
              message: "references error.stack in Worker runtime code",
              hint: "log errors with console.error(error) instead of returning stack traces to clients",
            });
          }
        }
        return out;
      },
    },
    {
      id: "worker/no-wildcard-cors-credentials",
      severity: "error",
      description: "Prohibit combining Access-Control-Allow-Origin: * with Access-Control-Allow-Credentials: true",
      run(repo) {
        const out = [];
        for (const src of repo.workerSources) {
          const lower = src.content.toLowerCase();
          if (lower.includes("access-control-allow-origin") && src.content.includes('"*"') && lower.includes("access-control-allow-credentials")) {
            out.push({
              rule: "worker/no-wildcard-cors-credentials",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              message: "combines wildcard Access-Control-Allow-Origin with Access-Control-Allow-Credentials",
              hint: "reflect an explicit allowlisted origin or omit Access-Control-Allow-Credentials",
            });
          }
        }
        return out;
      },
    },
    {
      id: "worker/no-node-fs-child-process",
      severity: "error",
      description: "Prohibit importing Node-only fs or child_process modules in Cloudflare Worker runtime code",
      run(repo) {
        const out = [];
        for (const src of repo.workerSources) {
          if (isCliOrToolPath(src.relPath)) continue;
          const m = NODE_ONLY_FS_RE.exec(src.content);
          if (m) {
            out.push({
              rule: "worker/no-node-fs-child-process",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              line: lineNumberAt(src.content, m.index),
              message: `imports Node-only module (${m[0]}) in Worker runtime code`,
              hint: "use Cloudflare Workers Web APIs, ASSETS binding, or build-time scripts under tools/",
            });
          }
        }
        return out;
      },
    },
    {
      id: "site-api/no-cached-availability",
      severity: "error",
      description: "Never cache live ReAI /availability or /availabilities responses in caches.default",
      run(repo) {
        const out = [];
        for (const src of repo.workerSources) {
          const m = CACHED_AVAILABILITY_RE.exec(src.content);
          if (m) {
            out.push({
              rule: "site-api/no-cached-availability",
              severity: "error",
              repo: repo.name,
              file: src.relPath,
              line: lineNumberAt(src.content, m.index),
              message: "writes live availability data into caches.default",
              hint: "fetch live stock availability fresh from ReaiSiteClient.availabilities() so out-of-stock variants are not oversold",
            });
          }
        }
        return out;
      },
    },
    {
      id: "site-api/checkout-destination-guard",
      severity: "error",
      description: "Workers returning a hosted checkoutUrl must validate its origin before redirecting",
      run(repo) {
        if (repo.workerSources.length === 0) return [];
        const code = repo.allWorkerCode;
        if (!code.includes("createCheckoutSession") || !code.includes("checkoutUrl")) return [];
        const validatesOrigin = code.includes("new URL(") && (code.includes(".origin") || code.includes("hostname"));
        if (!validatesOrigin) {
          return [{
            rule: "site-api/checkout-destination-guard",
            severity: "error",
            repo: repo.name,
            message: "returns checkoutUrl from createCheckoutSession without validating the destination URL origin",
            hint: "parse checkoutUrl with new URL() and verify its origin matches the configured ReAI API host",
          }];
        }
        return [];
      },
    },
    {
      id: "worker/email-form-turnstile",
      severity: "warn",
      description: "Workers with newsletter/stock/email signup forms should verify Cloudflare Turnstile server-side",
      run(repo) {
        if (repo.workerSources.length === 0) return [];
        const code = repo.allWorkerCode;
        const lower = code.toLowerCase();
        const hasEmailForm = lower.includes("/newsletter") || lower.includes("/stock/subscribe") || lower.includes("subscribenewsletter");
        if (!hasEmailForm) return [];
        const hasTurnstile = lower.includes("siteverify") || code.includes("humanCheckFailed") || lower.includes("turnstile");
        if (!hasTurnstile) {
          return [{
            rule: "worker/email-form-turnstile",
            severity: "warn",
            repo: repo.name,
            message: "handles newsletter/email signup without server-side Cloudflare Turnstile verification",
            hint: "verify Turnstile server-side via siteverify (see starter/src/turnstile.js) and fail closed",
          }];
        }
        return [];
      },
    },
    {
      id: "worker/site-api-caching",
      severity: "warn",
      description: "Site API storefronts should use caches.default + ETag / If-None-Match revalidation",
      run(repo) {
        if (!repo.hasSiteApi || repo.workerSources.length === 0) return [];
        const code = repo.allWorkerCode;
        if (!code.includes("caches.default")) {
          return [{
            rule: "worker/site-api-caching",
            severity: "warn",
            repo: repo.name,
            message: "Site API Worker does not use caches.default (every request hits ReAI synchronously)",
            hint: "cache site/storefront snapshots in caches.default with credential-scoped keys and ETag revalidation",
          }];
        }
        const lower = code.toLowerCase();
        if (!lower.includes("if-none-match") && !lower.includes("ifnonematch") && !lower.includes("etag")) {
          return [{
            rule: "worker/site-api-caching",
            severity: "warn",
            repo: repo.name,
            message: "Site API Worker uses caches.default without ETag / If-None-Match revalidation",
            hint: "pass cached.etag to client.storefront(context, etag) and handle 304 Not Modified",
          }];
        }
        return [];
      },
    },
  ];
}
