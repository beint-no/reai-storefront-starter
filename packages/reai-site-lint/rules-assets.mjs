const OVERSIZED_IMAGE_BYTES = 500 * 1024;
const SOCIAL_OR_FAVICON_RE = /(?:^|\/)(?:favicon|apple-touch-icon|og[-_.]|social[-_.]|icon-\d|mask-icon|mstile|android-chrome|manifest)/i;

/** @returns {import("./lint.mjs").LintRule[]} */
export function assetRules() {
  return [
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
      id: "assets/prefer-avif",
      severity: "warn",
      description: "Prefer AVIF over JPEG, PNG, and WebP for web raster images under public/ (excluding favicons and OG cards)",
      run(repo) {
        const nonAvif = [];
        for (const a of repo.publicAssets) {
          if (a.ext === ".jpg" || a.ext === ".jpeg" || a.ext === ".png" || a.ext === ".webp") {
            if (SOCIAL_OR_FAVICON_RE.test(a.relPath)) continue;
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
          hint: "convert photographic/raster web images to .avif (30-50% smaller than WebP/JPEG with baseline browser support; keep PNG/JPEG only for favicons and og:image cards)",
        }];
      },
    },
    {
      id: "assets/no-oversized-image",
      severity: "warn",
      description: "Warn on raster images larger than 500 KB under public/ that hurt LCP and bandwidth",
      run(repo) {
        const out = [];
        for (const a of repo.publicAssets) {
          if (a.ext === ".jpg" || a.ext === ".jpeg" || a.ext === ".png" || a.ext === ".webp" || a.ext === ".avif") {
            if (a.size > OVERSIZED_IMAGE_BYTES) {
              out.push({
                rule: "assets/no-oversized-image",
                severity: "warn",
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
