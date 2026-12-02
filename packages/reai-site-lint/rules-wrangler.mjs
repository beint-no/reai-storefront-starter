import { createHash } from "node:crypto";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";

/** @param {string} key */
function isSecretVarName(key) {
  const u = key.toUpperCase();
  if (["REAI_SITE_CREDENTIAL", "REAI_SITE_TOKEN", "TURNSTILE_SECRET_KEY", "RESEND_API_KEY"].includes(u)) return true;
  return u.includes("SECRET") || u.includes("PRIVATE_KEY") || u.includes("PASSWORD") || u.endsWith("_TOKEN") || u.endsWith("_API_KEY");
}

/** @returns {import("./lint.mjs").LintRule[]} */
export function wranglerAndStructureRules() {
  return [
    {
      id: "wrangler/valid-jsonc",
      severity: "error",
      description: "All wrangler*.jsonc files must parse cleanly as valid JSONC",
      run(repo) {
        return repo.wranglers
          .filter((w) => w.parseErr)
          .map((w) => ({
            rule: "wrangler/valid-jsonc",
            severity: "error",
            repo: repo.name,
            file: w.relPath,
            message: `failed to parse JSONC: ${w.parseErr}`,
            hint: "fix syntax errors in wrangler.jsonc",
          }));
      },
    },
    {
      id: "site-api/no-nonprod-api-url",
      severity: "error",
      description: "Production wrangler.jsonc vars must never point REAI_API_BASE_URL / REAI_BASE_URL at localhost, ngrok, or plain http://",
      run(repo) {
        const out = [];
        for (const w of repo.wranglers) {
          if (w.parseErr || w.isTemplate) continue;
          for (const key of ["REAI_API_BASE_URL", "REAI_BASE_URL"]) {
            const val = String(w.vars[key] || "").trim();
            if (!val) continue;
            const lower = val.toLowerCase();
            if (lower.startsWith("http://") || lower.includes("localhost") || lower.includes("127.0.0.1") || lower.includes("ngrok")) {
              out.push({
                rule: "site-api/no-nonprod-api-url",
                severity: "error",
                repo: repo.name,
                file: w.relPath,
                message: `vars.${key} points to non-production URL "${val}"`,
                hint: 'set "https://app.reai.no" in wrangler.jsonc vars and keep local overrides in ignored .dev.vars',
              });
            }
          }
        }
        return out;
      },
    },
    {
      id: "wrangler/no-hardcoded-secrets",
      severity: "error",
      description: "Secrets and Site API tokens must never be committed in wrangler.jsonc vars",
      run(repo) {
        const out = [];
        for (const w of repo.wranglers) {
          if (w.parseErr) continue;
          for (const [k, v] of Object.entries(w.vars)) {
            if (isSecretVarName(k) && String(v).trim() !== "") {
              out.push({
                rule: "wrangler/no-hardcoded-secrets",
                severity: "error",
                repo: repo.name,
                file: w.relPath,
                message: `vars.${k} looks like a secret committed in wrangler config`,
                hint: `remove ${k} from wrangler.jsonc vars and set it via \`npx wrangler secret put ${k}\``,
              });
            }
          }
          for (const [k, v] of Object.entries(w.previewVars)) {
            if (isSecretVarName(k) && String(v).trim() !== "") {
              out.push({
                rule: "wrangler/no-hardcoded-secrets",
                severity: "error",
                repo: repo.name,
                file: w.relPath,
                message: `previews.vars.${k} looks like a secret committed in wrangler config`,
                hint: `remove ${k} from wrangler.jsonc previews.vars and use Cloudflare Worker secrets`,
              });
            }
          }
        }
        return out;
      },
    },
    {
      id: "wrangler/observability",
      severity: "error",
      description: "Every Worker wrangler config must enable observability ({ enabled: true })",
      run(repo) {
        const out = [];
        for (const w of repo.wranglers) {
          if (w.parseErr) continue;
          if (w.observability !== true) {
            out.push({
              rule: "wrangler/observability",
              severity: "error",
              repo: repo.name,
              file: w.relPath,
              message: 'missing or disabled observability ({ "enabled": true })',
              hint: 'add "observability": { "enabled": true } to wrangler.jsonc',
            });
          }
        }
        return out;
      },
    },
    {
      id: "wrangler/previews-checkout-disabled",
      severity: "error",
      description: "Site API wrangler configs with previews.vars must disable checkout in preview environments",
      run(repo) {
        if (!repo.hasSiteApi) return [];
        const out = [];
        for (const w of repo.wranglers) {
          if (w.parseErr || w.isTemplate || !w.hasPreviews) continue;
          if (
            w.previewVars.CHECKOUT_ENABLED !== "false" &&
            w.previewVars.DEMO_CHECKOUT_ENABLED !== "false" &&
            w.previewVars.STOREFRONT_CHECKOUT_ENABLED !== "false" &&
            w.previewVars.REAI_MANAGED_PREVIEWS !== "true"
          ) {
            out.push({
              rule: "wrangler/previews-checkout-disabled",
              severity: "error",
              repo: repo.name,
              file: w.relPath,
              message: 'previews.vars does not set CHECKOUT_ENABLED: "false"',
              hint: 'add "CHECKOUT_ENABLED": "false" under previews.vars so preview deployments cannot submit live orders',
            });
          }
        }
        return out;
      },
    },
    {
      id: "structure/agents-md",
      severity: "error",
      description: "Every site repository must have a root AGENTS.md documenting site kind, owners, and deploy steps",
      run(repo) {
        if (!repo.absPath) return [];
        if (repo.agentsDocs.some((d) => d.relPath === "AGENTS.md")) return [];
        return [{
          rule: "structure/agents-md",
          severity: "error",
          repo: repo.name,
          file: "AGENTS.md",
          message: "missing root AGENTS.md",
          hint: "add AGENTS.md at the repository root documenting tenant/site IDs, data owners, and check/deploy commands",
        }];
      },
    },
    {
      id: "structure/site-client-path",
      severity: "error",
      description: "Site API repositories must keep the generated client at packages/reai-site-client/client.mjs (storefront URL routes stay flexible)",
      run(repo) {
        if (!repo.hasSiteApi) return [];
        const hasCanonical = repo.clientSources.some(
          (s) => s.relPath === "packages/reai-site-client/client.mjs" || s.relPath.endsWith("/packages/reai-site-client/client.mjs"),
        );
        if (hasCanonical) return [];
        return [{
          rule: "structure/site-client-path",
          severity: "error",
          repo: repo.name,
          message: "Site API repository is missing the canonical client at packages/reai-site-client/client.mjs",
          hint: "keep the generated ReAI Site API client at packages/reai-site-client/client.mjs",
        }];
      },
    },
    {
      id: "structure/wrangler-entrypoints",
      severity: "error",
      description: "Every non-template wrangler*.jsonc main entrypoint must exist on disk",
      run(repo) {
        if (!repo.absPath) return [];
        const out = [];
        for (const w of repo.wranglers) {
          if (w.parseErr || w.isTemplate || !w.main) continue;
          const target = path.resolve(path.dirname(w.absPath), w.main);
          if (!existsSync(target)) {
            out.push({
              rule: "structure/wrangler-entrypoints",
              severity: "error",
              repo: repo.name,
              file: w.relPath,
              message: `wrangler main entrypoint "${w.main}" does not exist on disk`,
              hint: `fix "main" in ${w.relPath} or restore the missing Worker file`,
            });
          }
        }
        return out;
      },
    },
    {
      id: "sdk/manifest-integrity",
      severity: "error",
      description: "Verify vendored @reai/site-sdk files match their sdk-manifest.json SHA-256 checksums (prevents accidental per-site forks)",
      run(repo) {
        const manifestRel = "packages/reai-site-sdk/sdk-manifest.json";
        const manifestPath = path.join(repo.absPath, manifestRel);
        if (!existsSync(manifestPath)) return [];
        /** @type {{ version?: string, files?: Record<string, string> }} */
        let manifest;
        try {
          manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        } catch {
          return [{
            rule: "sdk/manifest-integrity",
            severity: "error",
            repo: repo.name,
            file: manifestRel,
            message: "sdk-manifest.json is not valid JSON",
            hint: "re-install @reai/site-sdk from a pinned GitHub Release with tools/sync-sdk.mjs",
          }];
        }
        const files = manifest?.files;
        if (!files || typeof files !== "object") return [];
        const out = [];
        for (const [rel, expectedSha] of Object.entries(files)) {
          const abs = path.join(repo.absPath, rel);
          if (!existsSync(abs)) {
            out.push({
              rule: "sdk/manifest-integrity",
              severity: "error",
              repo: repo.name,
              file: rel,
              message: `vendored @reai/site-sdk file is missing (manifest v${manifest.version || "unknown"})`,
              hint: "re-install @reai/site-sdk from a pinned GitHub Release or run npm run build:sdk-release in reai-site-examples",
            });
            continue;
          }
          const actualSha = createHash("sha256").update(readFileSync(abs)).digest("hex");
          if (actualSha !== expectedSha) {
            out.push({
              rule: "sdk/manifest-integrity",
              severity: "error",
              repo: repo.name,
              file: rel,
              message: `vendored @reai/site-sdk file was modified locally (checksum mismatch vs sdk-manifest.json v${manifest.version || "unknown"})`,
              hint: "do not fork SDK files per site; pass options/callbacks from site code, or upstream changes to reai-site-examples and bump the release",
            });
          }
        }
        return out;
      },
    },
  ];
}
