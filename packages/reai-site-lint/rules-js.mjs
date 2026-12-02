import { lineNumberAt } from "./html-scanner.mjs";

const UNSAFE_SINK_RE = /\b(?:eval|document\.write)\s*\(|\bnew\s+Function\s*\(|javascript\s*:/i;
const IMPLIED_EVAL_RE = /\bset(?:Timeout|Interval)\s*\(\s*["'`]/;
const LEGACY_VAR_RE = /^\s*var\s+[A-Za-z_$]/m;
const CONSOLE_LOG_RE = /\bconsole\.log\s*\(/;
const BLOCKING_DIALOG_RE = /\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/;
const DEBUGGER_RE = /\bdebugger\s*;/;
const PROTO_OR_WITH_RE = /\.__proto__\b|\bwith\s*\(/;
const LEGACY_XHR_RE = /\bnew\s+XMLHttpRequest\s*\(/;
const DOCUMENT_DOMAIN_RE = /\bdocument\.domain\b/;
const TS_IGNORE_RE = /@ts-(?:ignore|nocheck)\b/;
const EMPTY_CATCH_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/;

/**
 * Check whether a file is a CLI/tooling helper rather than browser/Worker runtime code.
 * @param {string} relPath
 * @returns {boolean}
 */
function isCliOrToolPath(relPath) {
  return relPath.includes("/github/") || relPath.includes("/tools/") || relPath.startsWith("tools/") || relPath.startsWith("scripts/");
}

/** @returns {import("./lint.mjs").LintRule[]} */
export function jsRules() {
  return [
    {
      id: "js/no-unsafe-sinks",
      severity: "error",
      description: "Prohibit unsafe dynamic code execution sinks (eval, new Function, document.write, javascript: URLs)",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = UNSAFE_SINK_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-unsafe-sinks",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: `uses unsafe sink "${m[0].trim()}"`,
              hint: "replace dynamic code execution with safe DOM/ESM APIs (textContent, createElement, JSON.parse)",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-implied-eval",
      severity: "error",
      description: "Prohibit passing string literals to setTimeout() or setInterval() (implied eval / CSP violation)",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = IMPLIED_EVAL_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-implied-eval",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: `passes string code to ${m[0].trim()} (implied eval)`,
              hint: "pass a function reference () => { ... } instead of a code string",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-var",
      severity: "error",
      description: "Prohibit legacy var declarations in modern JS/ESM; use const or let",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = LEGACY_VAR_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-var",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: "uses legacy var declaration",
              hint: "replace var with const (or let when reassigned) for block-scoped bindings",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-console-log",
      severity: "error",
      description: "Prohibit debug console.log() in production Worker and browser runtime JS",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          if (isCliOrToolPath(f.relPath)) continue;
          const m = CONSOLE_LOG_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-console-log",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: "contains debug console.log()",
              hint: "remove debug logging or use console.error() / console.warn() for actionable runtime failures",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-alert-confirm-prompt",
      severity: "error",
      description: "Prohibit blocking browser dialogs (alert, confirm, prompt) in production JS",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          if (isCliOrToolPath(f.relPath)) continue;
          const m = BLOCKING_DIALOG_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-alert-confirm-prompt",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: `calls blocking browser dialog "${m[0].trim()}"`,
              hint: "use an accessible <dialog> element or inline status feedback instead of alert()/confirm()/prompt()",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-debugger",
      severity: "error",
      description: "Prohibit leftover debugger; statements in production JS",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = DEBUGGER_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-debugger",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: "contains leftover debugger; statement",
              hint: "remove debugger; before committing or deploying",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-proto-or-with",
      severity: "error",
      description: "Prohibit legacy __proto__ access and with() statements in modern JS",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = PROTO_OR_WITH_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-proto-or-with",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: `uses deprecated/unsafe "${m[0].trim()}"`,
              hint: "use Object.getPrototypeOf() / Object.create(null) instead of __proto__, and explicit bindings instead of with()",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-legacy-xhr",
      severity: "error",
      description: "Prohibit legacy XMLHttpRequest; use modern fetch() with AbortSignal.timeout()",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = LEGACY_XHR_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-legacy-xhr",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: "uses legacy XMLHttpRequest",
              hint: "replace XMLHttpRequest with fetch() + AbortSignal.timeout()",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-document-domain",
      severity: "error",
      description: "Prohibit deprecated document.domain (disabled in modern browsers)",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = DOCUMENT_DOMAIN_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-document-domain",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: "references deprecated document.domain",
              hint: "use postMessage() or same-origin endpoints instead of document.domain",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-ts-ignore",
      severity: "error",
      description: "Prohibit @ts-ignore / @ts-nocheck suppressions; fix JSDoc types explicitly",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendJs, ...repo.workerSources]) {
          const m = TS_IGNORE_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-ts-ignore",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: `uses ${m[0]} suppression`,
              hint: "add accurate JSDoc @param / @returns / @type annotations instead of suppressing type checks",
            });
          }
        }
        return out;
      },
    },
    {
      id: "js/no-empty-catch",
      severity: "warn",
      description: "Avoid empty catch {} blocks in Worker code that silently swallow production errors",
      run(repo) {
        const out = [];
        for (const f of repo.workerSources) {
          const m = EMPTY_CATCH_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "js/no-empty-catch",
              severity: "warn",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(f.content, m.index),
              message: "contains empty catch {} block",
              hint: "log the error with console.error() or handle the fallback explicitly",
            });
          }
        }
        return out;
      },
    },
  ];
}
