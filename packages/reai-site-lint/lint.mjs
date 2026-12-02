import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseJsonc } from "./jsonc.mjs";
import { assetRules } from "./rules-assets.mjs";
import { cssRules, splitPublicPath, stripCssComments } from "./rules-css.mjs";
import { htmlRules } from "./rules-html.mjs";
import { jsRules } from "./rules-js.mjs";
import { workerRules } from "./rules-worker.mjs";
import { wranglerAndStructureRules } from "./rules-wrangler.mjs";

const SKIP_DIRS = new Set([".git", "node_modules", ".wrangler", "dist", "build", ".idea", "coverage"]);
const TRACKED_ASSET_EXTS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".avif", ".bmp", ".tif", ".tiff", ".gif",
  ".ttf", ".otf", ".eot", ".woff", ".woff2",
]);
const IGNORE_DIRECTIVE_RE = /reai-site-lint-ignore\s+([a-z0-9/_-]+)(?:\s*:\s*(.+?))?(?:\s*\*\/|\s*-->)?$/i;

/**
 * @typedef {"error" | "warn"} Severity
 * @typedef {{ rule: string, severity: Severity, repo: string, file?: string, line?: number, message: string, hint?: string }} Finding
 * @typedef {{ relPath: string, content: string, cleaned?: string }} SourceFile
 * @typedef {{ relPath: string, webPath: string, ext: string, size: number }} PublicAsset
 * @typedef {{
 *   relPath: string, absPath: string, name: string, main: string,
 *   workersDev: boolean | null, observability: boolean | null,
 *   routes: Array<{ pattern: string }>, vars: Record<string, string>,
 *   previewVars: Record<string, string>, hasPreviews: boolean,
 *   isTemplate: boolean, isLegacy: boolean, isAlias: boolean, parseErr: string | null
 * }} WranglerInfo
 * @typedef {{
 *   name: string, absPath: string, hasSiteApi: boolean, allWorkerCode: string,
 *   wranglers: WranglerInfo[], workerSources: SourceFile[], clientSources: SourceFile[],
 *   agentsDocs: SourceFile[], frontendHtml: SourceFile[], frontendCss: SourceFile[],
 *   frontendJs: SourceFile[], publicFiles: Map<string, Set<string>>,
 *   publicAssets: PublicAsset[],
 *   fileContents: Map<string, string>
 * }} RepoContext
 * @typedef {{ id: string, severity: Severity, description: string, run: (repo: RepoContext) => Finding[] }} LintRule
 */

/** @returns {LintRule[]} */
export function allRules() {
  return [
    ...wranglerAndStructureRules(),
    ...workerRules(),
    ...cssRules(),
    ...htmlRules(),
    ...jsRules(),
    ...assetRules(),
  ];
}

/** @param {string} rel */
function isWorkerSourcePath(rel) {
  if (rel.endsWith(".test.js") || rel.endsWith(".test.mjs") || rel.endsWith(".type-test.mjs") || rel.endsWith(".d.ts")) return false;
  if (rel.startsWith("tools/") || rel.startsWith(".github/") || rel.startsWith("scripts/") || rel.startsWith("packages/reai-site-lint/")) return false;
  if (!rel.endsWith(".js") && !rel.endsWith(".mjs")) return false;
  const base = path.posix.basename(rel);
  if (/worker|routes|market|redirect|checkout|storefront/.test(base)) return true;
  return rel.startsWith("src/") || rel.startsWith("lib/") || rel.startsWith("packages/") || rel.startsWith("demo/src/") || rel.startsWith("starter/src/");
}

/**
 * Recursively walk a directory in parallel, returning repo-relative POSIX paths.
 * @param {string} rootDir
 * @param {string} [prefix]
 * @returns {Promise<string[]>}
 */
async function walkFiles(rootDir, prefix = "") {
  const dir = prefix ? path.join(rootDir, prefix) : rootDir;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  /** @type {string[]} */
  const files = [];
  /** @type {Promise<string[]>[]} */
  const subPromises = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      subPromises.push(walkFiles(rootDir, nextPrefix));
    } else if (entry.isFile()) {
      files.push(prefix ? `${prefix}/${entry.name}` : entry.name);
    }
  }
  if (subPromises.length > 0) {
    const nested = await Promise.all(subPromises);
    for (const list of nested) {
      for (const item of list) files.push(item);
    }
  }
  return files;
}

/**
 * Parse a wrangler*.jsonc file into WranglerInfo.
 * @param {string} relPath
 * @param {string} absPath
 * @param {string} rawText
 * @returns {WranglerInfo}
 */
function parseWrangler(relPath, absPath, rawText) {
  /** @type {WranglerInfo} */
  const info = {
    relPath,
    absPath,
    name: "",
    main: "",
    workersDev: null,
    observability: null,
    routes: [],
    vars: {},
    previewVars: {},
    hasPreviews: false,
    isTemplate: relPath.startsWith("templates/"),
    isLegacy: relPath.includes("legacy"),
    isAlias: relPath.includes("alias"),
    parseErr: null,
  };
  try {
    const raw = parseJsonc(rawText);
    info.name = typeof raw?.name === "string" ? raw.name : "";
    info.main = typeof raw?.main === "string" ? raw.main : "";
    info.workersDev = typeof raw?.workers_dev === "boolean" ? raw.workers_dev : null;
    info.observability = typeof raw?.observability?.enabled === "boolean" ? raw.observability.enabled : null;
    info.vars = raw?.vars && typeof raw.vars === "object" ? raw.vars : {};
    if (raw?.previews && typeof raw.previews === "object") {
      info.hasPreviews = true;
      info.previewVars = raw.previews.vars && typeof raw.previews.vars === "object" ? raw.previews.vars : {};
    }
    if (Array.isArray(raw?.routes)) {
      for (const r of raw.routes) {
        if (typeof r === "string" && r) info.routes.push({ pattern: r });
        else if (r && typeof r.pattern === "string" && r.pattern) info.routes.push({ pattern: r.pattern });
      }
    }
  } catch (err) {
    info.parseErr = err instanceof Error ? err.message : String(err);
  }
  return info;
}

/**
 * Discover all relevant files in one repository directory in parallel.
 * @param {string} dir
 * @returns {Promise<RepoContext>}
 */
export async function discoverRepo(dir) {
  const absPath = path.resolve(dir);
  const name = path.basename(absPath);
  const allRelPaths = await walkFiles(absPath);
  allRelPaths.sort();

  /** @type {Map<string, Set<string>>} */
  const publicFiles = new Map();
  /** @type {Array<{ rel: string, webPath: string, ext: string }>} */
  const assetRefs = [];
  /** @type {Array<{ rel: string, kind: string }>} */
  const toRead = [];

  for (const rel of allRelPaths) {
    const base = path.posix.basename(rel);
    const ext = path.posix.extname(base).toLowerCase();
    const pub = splitPublicPath(rel);
    if (pub) {
      let set = publicFiles.get(pub.pubRoot);
      if (!set) {
        set = new Set();
        publicFiles.set(pub.pubRoot, set);
      }
      set.add(pub.webPath);
      if (TRACKED_ASSET_EXTS.has(ext)) {
        assetRefs.push({ rel, webPath: pub.webPath, ext });
      }
      if (!rel.endsWith(".test.js") && !rel.endsWith(".test.mjs")) {
        if (ext === ".html") toRead.push({ rel, kind: "html" });
        else if (ext === ".css") toRead.push({ rel, kind: "css" });
        else if (ext === ".js" || ext === ".mjs") toRead.push({ rel, kind: "js" });
      }
      continue;
    }

    if (base.startsWith("wrangler") && (base.endsWith(".jsonc") || base.endsWith(".json"))) {
      toRead.push({ rel, kind: "wrangler" });
    } else if (base === "AGENTS.md") {
      toRead.push({ rel, kind: "agents" });
    } else if (rel.endsWith("reai-site-client/client.mjs") || rel.endsWith("reai-site-client/client.js")) {
      toRead.push({ rel, kind: "client" });
    } else if (isWorkerSourcePath(rel)) {
      toRead.push({ rel, kind: "worker" });
    } else if (ext === ".html") {
      toRead.push({ rel, kind: "html" });
    } else if (ext === ".css") {
      toRead.push({ rel, kind: "css" });
    }
  }

  const [contents, publicAssets] = await Promise.all([
    Promise.all(
      toRead.map(async (item) => {
        const full = path.join(absPath, item.rel);
        try {
          return { ...item, full, content: await readFile(full, "utf8") };
        } catch {
          return { ...item, full, content: null };
        }
      }),
    ),
    Promise.all(
      assetRefs.map(async (ref) => {
        try {
          const st = await stat(path.join(absPath, ref.rel));
          return { relPath: ref.rel, webPath: ref.webPath, ext: ref.ext, size: st.size };
        } catch {
          return { relPath: ref.rel, webPath: ref.webPath, ext: ref.ext, size: 0 };
        }
      }),
    ),
  ]);

  /** @type {WranglerInfo[]} */
  const wranglers = [];
  /** @type {SourceFile[]} */
  const workerSources = [];
  /** @type {SourceFile[]} */
  const clientSources = [];
  /** @type {SourceFile[]} */
  const agentsDocs = [];
  /** @type {SourceFile[]} */
  const frontendHtml = [];
  /** @type {SourceFile[]} */
  const frontendCss = [];
  /** @type {SourceFile[]} */
  const frontendJs = [];
  /** @type {Map<string, string>} */
  const fileContents = new Map();

  for (const item of contents) {
    if (item.content === null) continue;
    fileContents.set(item.rel, item.content);
    switch (item.kind) {
      case "wrangler":
        wranglers.push(parseWrangler(item.rel, item.full, item.content));
        break;
      case "worker":
        workerSources.push({ relPath: item.rel, content: item.content });
        break;
      case "client":
        clientSources.push({ relPath: item.rel, content: item.content });
        break;
      case "agents":
        agentsDocs.push({ relPath: item.rel, content: item.content });
        break;
      case "html":
        frontendHtml.push({ relPath: item.rel, content: item.content });
        break;
      case "css":
        frontendCss.push({ relPath: item.rel, content: item.content, cleaned: stripCssComments(item.content) });
        break;
      case "js":
        frontendJs.push({ relPath: item.rel, content: item.content });
        break;
    }
  }

  const hasSiteApi =
    clientSources.length > 0 ||
    wranglers.some((w) =>
      Object.keys(w.vars).some((k) => k.startsWith("REAI_")) ||
      Object.keys(w.previewVars).some((k) => k.startsWith("REAI_")),
    );

  const allWorkerCode = workerSources.map((s) => `\n// FILE: ${s.relPath}\n${s.content}`).join("");

  return {
    name,
    absPath,
    hasSiteApi,
    allWorkerCode,
    wranglers,
    workerSources,
    clientSources,
    agentsDocs,
    frontendHtml,
    frontendCss,
    frontendJs,
    publicFiles,
    publicAssets,
    fileContents,
  };
}

/**
 * Apply inline `reai-site-lint-ignore <rule-id>: <reason>` directives.
 * Directives without a `: <reason>` emit an error so ignores are always justified.
 * @param {RepoContext} repo
 * @param {Finding[]} findings
 * @returns {Finding[]}
 */
function applyInlineIgnores(repo, findings) {
  /** @type {Map<string, Map<number, Set<string>>>} */
  const ignoresByFile = new Map();
  /** @type {Finding[]} */
  const extraErrors = [];

  for (const [relPath, content] of repo.fileContents) {
    if (!content.includes("reai-site-lint-ignore")) continue;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const m = IGNORE_DIRECTIVE_RE.exec(lines[i]);
      if (!m) continue;
      const ruleId = m[1];
      const reason = (m[2] || "").trim();
      const lineNum = i + 1;
      if (!reason) {
        extraErrors.push({
          rule: "lint/ignore-requires-reason",
          severity: "error",
          repo: repo.name,
          file: relPath,
          line: lineNum,
          message: `reai-site-lint-ignore for "${ruleId}" is missing a reason`,
          hint: `write \`reai-site-lint-ignore ${ruleId}: <clear explanation>\``,
        });
        continue;
      }
      let fileMap = ignoresByFile.get(relPath);
      if (!fileMap) {
        fileMap = new Map();
        ignoresByFile.set(relPath, fileMap);
      }
      // Applies to same line or immediately following line.
      for (const targetLine of [lineNum, lineNum + 1]) {
        let ruleSet = fileMap.get(targetLine);
        if (!ruleSet) {
          ruleSet = new Set();
          fileMap.set(targetLine, ruleSet);
        }
        ruleSet.add(ruleId);
      }
    }
  }

  const filtered = findings.filter((f) => {
    if (!f.file || !f.line) return true;
    const ruleSet = ignoresByFile.get(f.file)?.get(f.line);
    return !ruleSet || !ruleSet.has(f.rule);
  });

  return [...filtered, ...extraErrors];
}

/**
 * Sort findings deterministically (errors first, then repo, rule, file, line).
 * @param {Finding[]} findings
 * @returns {Finding[]}
 */
function sortFindings(findings) {
  return findings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
    if (a.repo !== b.repo) return a.repo.localeCompare(b.repo);
    if (a.rule !== b.rule) return a.rule.localeCompare(b.rule);
    if ((a.file || "") !== (b.file || "")) return (a.file || "").localeCompare(b.file || "");
    if ((a.line || 0) !== (b.line || 0)) return (a.line || 0) - (b.line || 0);
    return a.message.localeCompare(b.message);
  });
}

/**
 * Lint a single repository directory.
 * @param {string} dir
 * @param {{ rulePrefix?: string }} [opts]
 * @returns {Promise<{ repos: number, errors: number, warnings: number, durationMs: number, findings: Finding[] }>}
 */
export async function lintRepo(dir, opts = {}) {
  const start = performance.now();
  const repo = await discoverRepo(dir);
  const rules = allRules();
  /** @type {Finding[]} */
  let findings = [];
  for (const rule of rules) {
    findings.push(...rule.run(repo));
  }
  findings = applyInlineIgnores(repo, findings);
  if (opts.rulePrefix) {
    findings = findings.filter((f) => f.rule.startsWith(opts.rulePrefix));
  }
  sortFindings(findings);
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.length - errors;
  return {
    repos: 1,
    errors,
    warnings,
    durationMs: Math.round((performance.now() - start) * 10) / 10,
    findings,
  };
}

/**
 * Lint multiple repositories in parallel (either an array of paths or a customer-sites hub root).
 * @param {string | string[]} target
 * @param {{ rulePrefix?: string }} [opts]
 * @returns {Promise<{ repos: number, errors: number, warnings: number, durationMs: number, findings: Finding[] }>}
 */
export async function lintFleet(target, opts = {}) {
  const start = performance.now();
  /** @type {string[]} */
  let repoDirs = [];
  if (Array.isArray(target)) {
    repoDirs = target;
  } else {
    const absRoot = path.resolve(target);
    for (const sub of ["sites", "resources"]) {
      const subDir = path.join(absRoot, sub);
      let entries;
      try {
        entries = await readdir(subDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".")) continue;
        const candidate = path.join(subDir, e.name);
        try {
          const inner = await readdir(candidate);
          if (inner.length > 0) repoDirs.push(candidate);
        } catch {
          // skip unreadable
        }
      }
    }
  }

  const results = await Promise.all(repoDirs.map((d) => lintRepo(d, opts)));
  const findings = sortFindings(results.flatMap((r) => r.findings));
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.length - errors;
  return {
    repos: repoDirs.length,
    errors,
    warnings,
    durationMs: Math.round((performance.now() - start) * 10) / 10,
    findings,
  };
}
