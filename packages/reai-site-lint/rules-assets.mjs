const OVERSIZED_IMAGE_BYTES = 500 * 1024;
const MAX_CSS_BYTES = 150 * 1024;
const MAX_JS_BYTES = 100 * 1024;
const SOCIAL_FAVICON_OR_EMAIL_RE = /(?:^|\/)(?:favicon|apple-touch-icon|og[-_.]|social[-_.]|email[-_.]|emails?\/|mail[-_.]|newsletter[-_.]|icon-\d|mask-icon|mstile|android-chrome|manifest)/i;
const LEGACY_LIBRARY_RE = /lazysizes|jquery(?:\.min)?\.js|moment(?:\.min)?\.js/i;
const KEBAB_FILENAME_RE = /^[a-z0-9][a-z0-9.-]*$/;

/**
 * Returns true if a raster image under public/ already has an AVIF sibling rendition
 * (e.g. `hero.jpg.640.<hash>.avif` or `hero.avif`), meaning it is a source master.
 * @param {import("./lint.mjs").PublicAsset} asset
 * @param {import("./lint.mjs").PublicAsset[]} allAssets
 */
function hasAvifSibling(asset, allAssets) {
  const baseNoExt = asset.relPath.slice(0, asset.relPath.length - asset.ext.length);
  const directAvif = `${baseNoExt}.avif`;
  const renditionPrefix = `${asset.relPath}.`;
  for (const other of allAssets) {
    if (other.ext !== ".avif") continue;
    if (other.relPath === directAvif || other.relPath.startsWith(renditionPrefix)) return true;
  }
  return false;
}

/** @returns {import("./lint.mjs").LintRule[]} */
export function assetRules() {
  return [
    {
      id: "assets/kebab-case-filename",
      severity: "error",
      description: "Require lowercase ASCII kebab-case filenames (^[a-z0-9][a-z0-9.-]*$) for public images, fonts, CSS, and JS",
      run(repo) {
        const out = [];
        /** @param {string} relPath */
        const checkPath = (relPath) => {
          const base = relPath.slice(relPath.lastIndexOf("/") + 1);
          if (!KEBAB_FILENAME_RE.test(base)) {
            out.push({
              rule: "assets/kebab-case-filename",
              severity: "error",
              repo: repo.name,
              file: relPath,
              message: `filename "${base}" is not lowercase ASCII kebab-case`,
              hint: "rename using only lowercase letters, digits, hyphens (-), and dots (.) to avoid case-sensitivity 404s and URL encoding bugs",
            });
          }
        };
        for (const a of repo.publicAssets) checkPath(a.relPath);
        for (const f of repo.frontendCss) checkPath(f.relPath);
        for (const f of repo.frontendJs) checkPath(f.relPath);
        return out;
      },
    },
    {
      id: "assets/no-legacy-bitmap",
      severity: "error",
      description: "Prohibit obsolete bitmap/animation formats (.bmp, .tif, .tiff, .gif) under public/",
      run(repo) {
        const out = [];
        for (const a of repo.publicAssets) {
          if (a.ext === ".bmp" || a.ext === ".tif" || a.ext === ".tiff" || a.ext === ".gif") {
            out.push({
              rule: "assets/no-legacy-bitmap",
              severity: "error",
              repo: repo.name,
              file: a.relPath,
              message: `uses obsolete image format "${a.ext}"`,
              hint: "convert static images to .avif (or .svg for vectors) and animations to muted <video>",
            });
          }
        }
        return out;
      },
    },
    {
      id: "assets/max-css-size",
      severity: "error",
      description: "Enforce a 150 KB size budget on public CSS stylesheets (inspired by Shopify Theme Check AssetSizeCSS)",
      run(repo) {
        const out = [];
        for (const f of repo.frontendCss) {
          const size = Buffer.byteLength(f.content, "utf8");
          if (size > MAX_CSS_BYTES) {
            out.push({
              rule: "assets/max-css-size",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              message: `stylesheet is ${Math.floor(size / 1024)} KB (exceeds 150 KB budget)`,
              hint: "split route-specific CSS or remove unused styles to keep first paint fast",
            });
          }
        }
        return out;
      },
    },
    {
      id: "assets/max-js-size",
      severity: "error",
      description: "Enforce a 100 KB size budget on public browser JS files (inspired by Shopify Theme Check AssetSizeJavaScript)",
      run(repo) {
        const out = [];
        for (const f of repo.frontendJs) {
          const size = Buffer.byteLength(f.content, "utf8");
          if (size > MAX_JS_BYTES) {
            out.push({
              rule: "assets/max-js-size",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              message: `browser script is ${Math.floor(size / 1024)} KB (exceeds 100 KB budget)`,
              hint: "split scripts per route or move logic server-side into the Worker to keep INP/TBT fast",
            });
          }
        }
        return out;
      },
    },
    {
      id: "assets/no-legacy-libraries",
      severity: "error",
      description: "Prohibit legacy browser libraries (lazysizes, jQuery, Moment.js) in public HTML and JS",
      run(repo) {
        const out = [];
        for (const f of [...repo.frontendHtml, ...repo.frontendJs]) {
          const m = LEGACY_LIBRARY_RE.exec(f.content);
          if (m) {
            out.push({
              rule: "assets/no-legacy-libraries",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              message: `references legacy library "${m[0]}"`,
              hint: 'use native browser APIs (<img loading="lazy">, querySelector, fetch, Intl.DateTimeFormat / Temporal) instead',
            });
          }
        }
        return out;
      },
    },
    {
      id: "assets/prefer-avif",
      severity: "warn",
      description: "Prefer AVIF over JPEG, PNG, and WebP for web raster images under public/ (excluding favicons, OG cards, email assets, and AVIF-backed masters)",
      run(repo) {
        const nonAvif = [];
        for (const a of repo.publicAssets) {
          if (a.ext === ".jpg" || a.ext === ".jpeg" || a.ext === ".png" || a.ext === ".webp") {
            if (SOCIAL_FAVICON_OR_EMAIL_RE.test(a.relPath)) continue;
            if (hasAvifSibling(a, repo.publicAssets)) continue;
            nonAvif.push(a.relPath);
          }
        }
        if (nonAvif.length === 0) return [];
        const examples = nonAvif.slice(0, 3).join(", ");
        return [{
          rule: "assets/prefer-avif",
          severity: "warn",
          repo: repo.name,
          message: `${nonAvif.length} non-AVIF raster image(s) under public/ (e.g. ${examples})`,
          hint: "convert photographic/raster web images to .avif (keep PNG/JPEG only for favicons, og:image cards, and email-* assets)",
        }];
      },
    },
    {
      id: "assets/no-oversized-image",
      severity: "error",
      description: "Prohibit raster images larger than 500 KB under public/ (excluding AVIF-backed source masters)",
      run(repo) {
        const out = [];
        for (const a of repo.publicAssets) {
          if (a.ext === ".jpg" || a.ext === ".jpeg" || a.ext === ".png" || a.ext === ".webp" || a.ext === ".avif") {
            if (a.ext !== ".avif" && hasAvifSibling(a, repo.publicAssets)) continue;
            if (a.size > OVERSIZED_IMAGE_BYTES) {
              out.push({
                rule: "assets/no-oversized-image",
                severity: "error",
                repo: repo.name,
                file: a.relPath,
                message: `raster image is ${Math.floor(a.size / 1024)} KB (exceeds 500 KB budget)`,
                hint: "resize to display dimensions and re-encode as .avif (quality ~60-70) to protect LCP",
              });
            }
          }
        }
        return out;
      },
    },
    {
      id: "assets/prefer-woff2-fonts",
      severity: "warn",
      description: "Prefer .woff2 over legacy webfont formats (.ttf, .otf, .eot, .woff) under public/",
      run(repo) {
        const out = [];
        for (const a of repo.publicAssets) {
          if (a.ext === ".ttf" || a.ext === ".otf" || a.ext === ".eot" || a.ext === ".woff") {
            out.push({
              rule: "assets/prefer-woff2-fonts",
              severity: "warn",
              repo: repo.name,
              file: a.relPath,
              message: `uses legacy webfont format "${a.ext}"`,
              hint: "convert to .woff2 (30%+ smaller with universal modern browser support) and drop legacy font files",
            });
          }
        }
        return out;
      },
    },
  ];
}
