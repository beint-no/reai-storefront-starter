import { lineNumberAt } from "./html-scanner.mjs";

const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const LEGACY_VENDOR_PREFIX_RE = /-(?:webkit|moz|ms|o)-(?:transition|transform|border-radius|box-shadow|flex|animation|linear-gradient)\s*:/i;
const CSS_IMPORT_RE = /^\s*@import\b/m;
const DEPRECATED_PROP_RE = /\b(word-wrap|page-break-before|page-break-after|page-break-inside|grid-gap|grid-row-gap|grid-column-gap)\s*:/i;
const TRANSITION_ALL_RE = /\btransition(?:-property)?\s*:[^;{}]*\ball\b/i;
const EXTERNAL_CDN_RE = /https?:\/\/(?:unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|ajax\.googleapis\.com)\b/i;
const LOCAL_ASSET_URL_RE = /url\(\s*["']?(\/[^"')?#]+\.(?:svg|png|webp|jpg|jpeg|avif|woff2|woff|ico))(?:\?[^"')]+)?(?:#[^"')]+)?["']?\s*\)/gi;
const KEYFRAMES_RE = /@keyframes\b/i;
const KEYFRAMES_BLOCK_RE = /@keyframes[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/gi;
const FONT_FACE_BLOCK_RE = /@font-face\s*\{([^}]*)\}/gi;
const INVALID_HEX_RE = /:[^;{}]*#(?:[0-9a-f]{5}|[0-9a-f]{7})\b/i;
const CSS_EXPRESSION_RE = /\bexpression\s*\(|(?:^|[;\s{])behavior\s*:|-moz-binding\s*:/i;
const MAGIC_Z_INDEX_RE = /\bz-index\s*:\s*(\d+)\b/gi;
const VIEWPORT_100VH_RE = /\b100vh\b/i;
const FLOAT_LAYOUT_RE = /\bfloat\s*:\s*(?:left|right)\b/i;

/**
 * Return pre-stripped CSS (computed once during discovery) or strip on demand.
 * @param {import("./lint.mjs").SourceFile} f
 * @returns {string}
 */
function cleanedCss(f) {
  return f.cleaned !== undefined ? f.cleaned : stripCssComments(f.content);
}

/**
 * Strip CSS block comments while preserving newlines so offsets map to exact lines.
 * @param {string} css
 * @returns {string}
 */
export function stripCssComments(css) {
  return css.replace(CSS_COMMENT_RE, (m) => m.replace(/[^\n]/g, " "));
}

/**
 * Split a repo-relative path inside any "public/" directory into public root and web path.
 * @param {string} rel
 * @returns {{ pubRoot: string, webPath: string } | null}
 */
export function splitPublicPath(rel) {
  if (rel.startsWith("public/")) {
    return { pubRoot: "public", webPath: "/" + rel.slice("public/".length) };
  }
  const idx = rel.indexOf("/public/");
  if (idx !== -1) {
    return {
      pubRoot: rel.slice(0, idx + "/public".length),
      webPath: "/" + rel.slice(idx + "/public/".length),
    };
  }
  return null;
}

/** @returns {import("./lint.mjs").LintRule[]} */
export function cssRules() {
  return [
    {
      id: "css/no-legacy-vendor-prefixes",
      severity: "error",
      description: "Prohibit obsolete CSS vendor prefixes (-webkit-transition, -moz-border-radius, etc.); use standard properties",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = LEGACY_VENDOR_PREFIX_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-legacy-vendor-prefixes",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: `uses obsolete vendor prefix "${m[0].trim()}"`,
              hint: "replace with the standard unprefixed CSS property",
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/no-import",
      severity: "error",
      description: "Prohibit render-blocking CSS @import rules",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = CSS_IMPORT_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-import",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: "uses render-blocking @import",
              hint: 'load stylesheets via <link rel="stylesheet"> in HTML or bundle them at build time',
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/no-deprecated-properties",
      severity: "error",
      description: "Prohibit deprecated CSS properties (word-wrap, grid-gap, page-break-*) with modern equivalents",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = DEPRECATED_PROP_RE.exec(clean);
          if (m) {
            const prop = m[1].toLowerCase();
            const replacement = prop === "word-wrap"
              ? "overflow-wrap"
              : prop.startsWith("grid-")
                ? prop.slice("grid-".length)
                : prop.slice("page-".length);
            out.push({
              rule: "css/no-deprecated-properties",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: `uses deprecated CSS property "${prop}"`,
              hint: `replace "${prop}" with standard "${replacement}"`,
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/no-transition-all",
      severity: "error",
      description: "Prohibit transition: all; animate explicit properties such as transform or opacity",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = TRANSITION_ALL_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-transition-all",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: "uses transition: all",
              hint: "animate explicit properties (e.g. transition: transform 150ms ease, opacity 150ms ease)",
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/no-external-cdn",
      severity: "error",
      description: "Prohibit third-party CDN URLs in CSS; self-host fonts and assets",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = EXTERNAL_CDN_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-external-cdn",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: `references third-party CDN "${m[0]}"`,
              hint: "self-host .woff2 fonts and assets under public/ so CSP stays strict and visitor IPs are not leaked",
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/local-asset-exists",
      severity: "error",
      description: 'Every root-relative url("/...") static asset in public CSS must exist on disk',
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const pub = splitPublicPath(f.relPath);
          if (!pub) continue;
          const files = repo.publicFiles.get(pub.pubRoot);
          if (!files || files.size === 0) continue;
          const clean = cleanedCss(f);
          const seen = new Set();
          LOCAL_ASSET_URL_RE.lastIndex = 0;
          let m;
          while ((m = LOCAL_ASSET_URL_RE.exec(clean)) !== null) {
            const assetPath = m[1];
            if (!files.has(assetPath) && !seen.has(assetPath)) {
              seen.add(assetPath);
              out.push({
                rule: "css/local-asset-exists",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: lineNumberAt(clean, m.index),
                message: `url("${assetPath}") points to a missing file under ${pub.pubRoot}/`,
                hint: `add the missing file at ${pub.pubRoot}${assetPath} or remove the stale url() reference`,
              });
            }
          }
        }
        return out;
      },
    },
    {
      id: "css/prefers-reduced-motion",
      severity: "error",
      description: "Stylesheets defining @keyframes must include @media (prefers-reduced-motion: reduce)",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = KEYFRAMES_RE.exec(clean);
          if (m && !clean.toLowerCase().includes("prefers-reduced-motion")) {
            out.push({
              rule: "css/prefers-reduced-motion",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: "defines @keyframes without a prefers-reduced-motion media query",
              hint: "add @media (prefers-reduced-motion: reduce) { ... } to tone down animations for motion-sensitive users",
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/font-display-swap",
      severity: "error",
      description: "Every @font-face block must declare font-display (e.g. swap or optional) to prevent FOIT",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          FONT_FACE_BLOCK_RE.lastIndex = 0;
          let m;
          while ((m = FONT_FACE_BLOCK_RE.exec(clean)) !== null) {
            if (!m[1].toLowerCase().includes("font-display")) {
              out.push({
                rule: "css/font-display-swap",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: lineNumberAt(clean, m.index),
                message: "@font-face block is missing font-display",
                hint: "add font-display: swap; (or optional) inside @font-face so text renders immediately",
              });
              break;
            }
          }
        }
        return out;
      },
    },
    {
      id: "css/no-invalid-hex",
      severity: "error",
      description: "Prohibit invalid 5-digit or 7-digit CSS hex color typos",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = INVALID_HEX_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-invalid-hex",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: `contains invalid hex color in "${m[0].trim()}"`,
              hint: "valid CSS hex colors have 3, 4, 6, or 8 hex digits (#rgb, #rgba, #rrggbb, #rrggbbaa)",
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/no-important-in-keyframes",
      severity: "error",
      description: "Prohibit !important inside @keyframes rules (invalid per CSS spec and ignored by browsers)",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          KEYFRAMES_BLOCK_RE.lastIndex = 0;
          let m;
          while ((m = KEYFRAMES_BLOCK_RE.exec(clean)) !== null) {
            const idx = m[0].toLowerCase().indexOf("!important");
            if (idx !== -1) {
              out.push({
                rule: "css/no-important-in-keyframes",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: lineNumberAt(clean, m.index + idx),
                message: "uses !important inside @keyframes (ignored by browsers)",
                hint: "remove !important from @keyframes declarations",
              });
              break;
            }
          }
        }
        return out;
      },
    },
    {
      id: "css/no-css-expression",
      severity: "error",
      description: "Prohibit obsolete IE/Firefox CSS code execution (expression(), behavior:, -moz-binding:)",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = CSS_EXPRESSION_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-css-expression",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: `uses obsolete/unsafe CSS directive "${m[0].trim()}"`,
              hint: "remove legacy expression()/behavior:/-moz-binding: directives and use standard CSS",
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/no-magic-z-index",
      severity: "error",
      description: "Prohibit extreme z-index values (> 9999) that signal stacking-context arms races",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          for (const m of clean.matchAll(MAGIC_Z_INDEX_RE)) {
            const val = Number.parseInt(m[1] || "0", 10);
            if (val > 9999) {
              out.push({
                rule: "css/no-magic-z-index",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: lineNumberAt(clean, m.index ?? 0),
                message: `uses extreme z-index: ${val} (exceeds 9999)`,
                hint: "define a small semantic z-index scale in :root (e.g. 10, 20, 30, 40) or use top-layer <dialog>/popover",
              });
              break;
            }
          }
        }
        return out;
      },
    },
    {
      id: "css/no-100vh",
      severity: "warn",
      description: "Prefer dynamic viewport units (100dvh / 100svh) over 100vh for mobile viewport stability",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = VIEWPORT_100VH_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-100vh",
              severity: "warn",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: "uses 100vh",
              hint: "use 100dvh or 100svh so mobile browser address bars do not clip content",
            });
          }
        }
        return out;
      },
    },
    {
      id: "css/no-float-layout",
      severity: "warn",
      description: "Avoid float: left/right for layout; prefer CSS Grid or Flexbox",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const clean = cleanedCss(f);
          const m = FLOAT_LAYOUT_RE.exec(clean);
          if (m) {
            out.push({
              rule: "css/no-float-layout",
              severity: "warn",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(clean, m.index),
              message: "uses float: left/right",
              hint: "replace float-based layout with display: flex or display: grid",
            });
          }
        }
        return out;
      },
    },
  ];
}
