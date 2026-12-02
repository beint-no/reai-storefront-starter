import { lineNumberAt, scanHtml } from "./html-scanner.mjs";
import { splitPublicPath } from "./rules-css.mjs";

const DEPRECATED_TAGS = new Set([
  "marquee", "blink", "center", "font", "big", "strike", "tt", "frame", "frameset",
]);
const INTERACTIVE_TAGS = new Set(["a", "button"]);
const INLINE_HANDLER_RE = /^on(?:click|error|load|submit|change|input|mouseover|mouseout|focus|blur|keydown|keyup)$/;
const EXTERNAL_CDN_RE = /https?:\/\/(?:unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|ajax\.googleapis\.com)\b/i;
const STATIC_ASSET_EXT_RE = /\.(?:css|js|mjs|svg|png|webp|jpg|jpeg|avif|woff2|ico)$/i;
const DOCTYPE_RE = /<!doctype\s+html>/i;
const TITLE_RE = /<title\b[^>]*>([^<]+)<\/title>/i;
const ZOOM_LOCK_RE = /(?:user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\.0)?\b)/i;
const PLACEHOLDER_TEXT_RE = /lorem\s+ipsum|\b(?:TODO|FIXME)\s*:|via\.placeholder\.com/i;
const STRIP_COMMENTS_RAWTEXT_RE = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi;

/** @returns {import("./lint.mjs").LintRule[]} */
export function htmlRules() {
  return [
    {
      id: "html/document-checks",
      severity: "error",
      description: "Validate HTML5 structure, accessibility, security, and static asset integrity via HTML5 tokenizer",
      run(repo) {
        const out = [];
        for (const f of repo.frontendHtml) {
          const tokens = scanHtml(f.content);
          const isFullDoc = DOCTYPE_RE.test(f.content);
          const pub = splitPublicPath(f.relPath);
          const publicSet = pub ? repo.publicFiles.get(pub.pubRoot) : null;

          let hasCharset = false;
          let hasViewport = false;
          let viewportZoomLockedLine = 0;
          let hasMetaDesc = false;
          let htmlTagLine = 0;
          let hasLang = false;

          const seenIds = new Set();
          /** @type {Array<{ id: string, line: number }>} */
          const labelFors = [];
          const missingAssets = new Set();
          /** @type {string[]} */
          const interactiveStack = [];

          let reportedDuplicateId = false;
          let reportedEmptyHref = false;
          let reportedNoopener = false;
          let reportedImgAlt = false;
          let reportedInlineHandler = false;
          let reportedMixed = false;
          let reportedDeprecated = false;
          let reportedVideo = false;
          let reportedNestedInteractive = false;
          let reportedExternalCdn = false;
          let reportedSyncScript = false;
          let reportedMetaRefresh = false;
          let reportedPositiveTabindex = false;
          let reportedUnlabeledIframe = false;
          let reportedButtonType = false;
          let reportedImgDims = false;
          let reportedOgImage = false;
          let reportedCanonical = false;
          let h1Count = 0;
          let reportedMultiH1 = false;
          let inHead = false;

          for (const tok of tokens) {
            if (tok.isClose) {
              if (tok.name === "head") inHead = false;
              if (INTERACTIVE_TAGS.has(tok.name) && interactiveStack.length > 0 && interactiveStack[interactiveStack.length - 1] === tok.name) {
                interactiveStack.pop();
              }
              continue;
            }

            if (tok.name === "head") inHead = true;
            if (tok.name === "body") inHead = false;

            if (inHead && tok.name === "script" && !reportedSyncScript && tok.attrs.has("src")) {
              const type = (tok.attrs.get("type") || "").toLowerCase();
              if (!tok.attrs.has("defer") && !tok.attrs.has("async") && type !== "module" && !type.includes("ld+json")) {
                reportedSyncScript = true;
                out.push({
                  rule: "html/no-sync-script-in-head",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: 'render-blocking <script src> in <head> without defer, async, or type="module"',
                  hint: 'add defer or type="module" to <script> tags in <head> so HTML parsing is not blocked',
                });
              }
            }

            // Nested interactive elements (<button> inside <a> or <a> inside <button>)
            if (INTERACTIVE_TAGS.has(tok.name)) {
              if (!reportedNestedInteractive && interactiveStack.length > 0) {
                reportedNestedInteractive = true;
                out.push({
                  rule: "html/no-nested-interactive",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: `nested interactive <${tok.name}> inside <${interactiveStack[interactiveStack.length - 1]}>`,
                  hint: "never nest <button> inside <a> or <a> inside <button>; keep interactive controls as siblings",
                });
              }
              if (!tok.selfClosing) interactiveStack.push(tok.name);
            }

            if (tok.name === "html") {
              htmlTagLine = tok.line;
              if ((tok.attrs.get("lang") || "").trim()) hasLang = true;
            }

            if (tok.name === "meta") {
              if ((tok.attrs.get("charset") || "").toLowerCase() === "utf-8") hasCharset = true;
              if (!reportedMetaRefresh && (tok.attrs.get("http-equiv") || "").toLowerCase() === "refresh") {
                reportedMetaRefresh = true;
                out.push({
                  rule: "html/no-meta-refresh",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: 'uses <meta http-equiv="refresh"> redirect',
                  hint: "use HTTP 301/308 redirects in the Cloudflare Worker instead of meta refresh (WCAG & SEO)",
                });
              }
              const metaName = (tok.attrs.get("name") || "").toLowerCase();
              const metaProp = (tok.attrs.get("property") || "").toLowerCase();
              const metaContent = (tok.attrs.get("content") || "").trim();
              if (metaName === "viewport") {
                hasViewport = true;
                if (ZOOM_LOCK_RE.test(metaContent)) viewportZoomLockedLine = tok.line;
              }
              if (metaName === "description" && metaContent) hasMetaDesc = true;
              if (!reportedOgImage && metaProp === "og:image" && metaContent && !/^https:\/\//i.test(metaContent)) {
                reportedOgImage = true;
                out.push({
                  rule: "html/og-image-absolute",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: `og:image "${metaContent}" is not an absolute https:// URL`,
                  hint: "use a full https://<domain>/... URL for og:image so social crawlers can fetch the preview image",
                });
              }
            }

            if (tok.name === "link" && !reportedCanonical) {
              const rel = (tok.attrs.get("rel") || "").toLowerCase().split(/\s+/);
              if (rel.includes("canonical")) {
                const href = (tok.attrs.get("href") || "").trim();
                if (!/^https:\/\//i.test(href)) {
                  reportedCanonical = true;
                  out.push({
                    rule: "html/canonical-https",
                    severity: "error",
                    repo: repo.name,
                    file: f.relPath,
                    line: tok.line,
                    message: `canonical link href "${href}" is not an absolute https:// URL`,
                    hint: "use a full https://<canonical-domain>/... URL for <link rel=\"canonical\">",
                  });
                }
              }
            }

            if (!reportedPositiveTabindex && tok.attrs.has("tabindex")) {
              const ti = Number.parseInt((tok.attrs.get("tabindex") || "").trim(), 10);
              if (Number.isInteger(ti) && ti > 0) {
                reportedPositiveTabindex = true;
                out.push({
                  rule: "html/no-positive-tabindex",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: `uses positive tabindex="${ti}"`,
                  hint: 'use only tabindex="0" or tabindex="-1" and preserve natural DOM focus order',
                });
              }
            }

            if (tok.name === "iframe" && !reportedUnlabeledIframe && !(tok.attrs.get("title") || "").trim()) {
              reportedUnlabeledIframe = true;
              out.push({
                rule: "html/no-unlabeled-iframe",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: tok.line,
                message: "<iframe> is missing a non-empty title attribute",
                hint: 'add title="..." describing the embedded content for screen readers (WCAG 4.1.2)',
              });
            }

            if (tok.name === "button" && !reportedButtonType && !tok.attrs.has("type")) {
              reportedButtonType = true;
              out.push({
                rule: "html/button-type",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: tok.line,
                message: "<button> is missing an explicit type attribute",
                hint: 'set type="button", type="submit", or type="reset" to prevent accidental form submissions',
              });
            }

            if (!reportedDeprecated && DEPRECATED_TAGS.has(tok.name)) {
              reportedDeprecated = true;
              out.push({
                rule: "html/no-deprecated-tags",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: tok.line,
                message: `uses deprecated HTML tag <${tok.name}>`,
                hint: "replace with semantic HTML elements and CSS styling",
              });
            }

            if (tok.attrs.has("id")) {
              const id = tok.attrs.get("id") || "";
              if (id) {
                if (!reportedDuplicateId && seenIds.has(id)) {
                  reportedDuplicateId = true;
                  out.push({
                    rule: "html/no-duplicate-id",
                    severity: "error",
                    repo: repo.name,
                    file: f.relPath,
                    line: tok.line,
                    message: `duplicate id="${id}" in HTML document`,
                    hint: "IDs must be unique per document so <label for>, ARIA, and getElementById() target the right element",
                  });
                }
                seenIds.add(id);
              }
            }

            if (tok.name === "label" && tok.attrs.has("for")) {
              const target = (tok.attrs.get("for") || "").trim();
              if (target) labelFors.push({ id: target, line: tok.line });
            }

            if (tok.name === "h1") {
              h1Count++;
              if (h1Count > 1 && !reportedMultiH1) {
                reportedMultiH1 = true;
                out.push({
                  rule: "html/no-multiple-h1",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: "HTML document contains multiple <h1> elements",
                  hint: "use a single primary <h1> per page and <h2>-<h6> for section hierarchy",
                });
              }
            }

            if (tok.name === "img") {
              if (!reportedImgAlt && !tok.attrs.has("alt")) {
                reportedImgAlt = true;
                out.push({
                  rule: "html/img-alt",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: "contains <img> without an alt attribute",
                  hint: 'add descriptive alt="..." text for content images, or alt="" for decorative images',
                });
              }
              if (!reportedImgDims && (!tok.attrs.has("width") || !tok.attrs.has("height"))) {
                reportedImgDims = true;
                out.push({
                  rule: "html/img-dimensions",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: "<img> is missing explicit width and/or height attributes",
                  hint: "add intrinsic width and height attributes to prevent Cumulative Layout Shift (CLS)",
                });
              }
            }

            if (tok.name === "video" && !reportedVideo && tok.attrs.has("autoplay") && !tok.attrs.has("muted")) {
              reportedVideo = true;
              out.push({
                rule: "html/no-autoplay-unmuted-video",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: tok.line,
                message: "<video autoplay> is missing the muted attribute",
                hint: "add muted playsinline to autoplaying <video> elements",
              });
            }

            if (tok.name === "a") {
              const target = (tok.attrs.get("target") || "").toLowerCase();
              const rel = (tok.attrs.get("rel") || "").toLowerCase();
              if (!reportedNoopener && target === "_blank" && !rel.split(/\s+/).includes("noopener")) {
                reportedNoopener = true;
                out.push({
                  rule: "html/link-noopener",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: 'contains <a target="_blank"> without rel="noopener"',
                  hint: 'add rel="noopener noreferrer" to links that open in a new tab',
                });
              }
              if (!reportedEmptyHref && tok.attrs.has("href")) {
                const href = (tok.attrs.get("href") || "").trim();
                if (href === "" || href === "#") {
                  reportedEmptyHref = true;
                  out.push({
                    rule: "html/no-empty-href",
                    severity: "error",
                    repo: repo.name,
                    file: f.relPath,
                    line: tok.line,
                    message: 'contains anchor with empty or "#" href',
                    hint: 'use <button type="button"> for interactive actions, or provide a real destination URL/fragment',
                  });
                }
              }
            }

            for (const [attrName, attrVal] of tok.attrs) {
              if (!reportedInlineHandler && INLINE_HANDLER_RE.test(attrName)) {
                reportedInlineHandler = true;
                out.push({
                  rule: "html/no-inline-event-handlers",
                  severity: "error",
                  repo: repo.name,
                  file: f.relPath,
                  line: tok.line,
                  message: `contains inline event handler "${attrName}="`,
                  hint: "attach listeners with addEventListener() in an external JS module to satisfy strict CSP script-src 'self'",
                });
              }
              if (attrName === "src" || attrName === "href") {
                const lowerVal = attrVal.toLowerCase();
                if (
                  !reportedMixed &&
                  lowerVal.startsWith("http://") &&
                  !lowerVal.startsWith("http://localhost") &&
                  !lowerVal.startsWith("http://127.0.0.1") &&
                  !lowerVal.startsWith("http://www.w3.org")
                ) {
                  reportedMixed = true;
                  out.push({
                    rule: "html/no-mixed-content",
                    severity: "error",
                    repo: repo.name,
                    file: f.relPath,
                    line: tok.line,
                    message: `uses insecure http:// URL "${attrVal}"`,
                    hint: "upgrade the URL to https:// so browsers do not block mixed content",
                  });
                }
                if (!reportedExternalCdn && EXTERNAL_CDN_RE.test(attrVal)) {
                  reportedExternalCdn = true;
                  out.push({
                    rule: "html/no-external-cdn",
                    severity: "warn",
                    repo: repo.name,
                    file: f.relPath,
                    line: tok.line,
                    message: `loads asset from third-party CDN "${attrVal}"`,
                    hint: "self-host fonts, styles, and scripts under public/ to eliminate third-party runtime dependencies",
                  });
                }
                if (publicSet && attrVal.startsWith("/")) {
                  const cleanPath = attrVal.split(/[?#]/)[0];
                  if (STATIC_ASSET_EXT_RE.test(cleanPath) && !publicSet.has(cleanPath) && !missingAssets.has(cleanPath)) {
                    missingAssets.add(cleanPath);
                    out.push({
                      rule: "html/local-asset-exists",
                      severity: "error",
                      repo: repo.name,
                      file: f.relPath,
                      line: tok.line,
                      message: `references missing static asset "${cleanPath}" (not found under ${pub.pubRoot}/)`,
                      hint: `add the missing file at ${pub.pubRoot}${cleanPath} or fix the href/src path`,
                    });
                  }
                }
              }
            }
          }

          // Check visible HTML text (outside comments/scripts/styles) for leftover placeholder copy.
          const visibleText = f.content.replace(STRIP_COMMENTS_RAWTEXT_RE, (m) => m.replace(/[^\n]/g, " "));
          const phMatch = PLACEHOLDER_TEXT_RE.exec(visibleText);
          if (phMatch) {
            out.push({
              rule: "html/no-placeholder-text",
              severity: "error",
              repo: repo.name,
              file: f.relPath,
              line: lineNumberAt(visibleText, phMatch.index),
              message: `contains leftover placeholder text "${phMatch[0]}"`,
              hint: "replace Lorem ipsum / TODO / FIXME / placeholder.com markers with real storefront content",
            });
          }

          // Cross-check <label for="x"> against collected IDs in the document.
          for (const lf of labelFors) {
            if (!seenIds.has(lf.id)) {
              out.push({
                rule: "html/label-for-exists",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: lf.line,
                message: `<label for="${lf.id}"> references an id that does not exist in this document`,
                hint: `ensure an element with id="${lf.id}" exists or wrap the input inside <label>`,
              });
              break;
            }
          }

          if (isFullDoc) {
            if (htmlTagLine > 0 && !hasLang) {
              out.push({
                rule: "html/lang-attr",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: htmlTagLine,
                message: "<html> element is missing a lang attribute",
                hint: 'set <html lang="nb"> or <html lang="en"> for screen readers and search engines',
              });
            }
            if (!hasCharset) {
              out.push({
                rule: "html/charset-utf8",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: 1,
                message: 'missing <meta charset="utf-8">',
                hint: 'add <meta charset="utf-8"> as the first element inside <head>',
              });
            }
            const titleMatch = TITLE_RE.exec(f.content);
            if (!titleMatch || !titleMatch[1].trim()) {
              out.push({
                rule: "html/page-title",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: 1,
                message: "HTML document is missing a non-empty <title> element",
                hint: "add a descriptive <title> inside <head>",
              });
            }
            if (!hasViewport) {
              out.push({
                rule: "html/viewport-meta",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: 1,
                message: 'missing <meta name="viewport">',
                hint: 'add <meta name="viewport" content="width=device-width, initial-scale=1"> inside <head>',
              });
            } else if (viewportZoomLockedLine > 0) {
              out.push({
                rule: "html/viewport-meta",
                severity: "error",
                repo: repo.name,
                file: f.relPath,
                line: viewportZoomLockedLine,
                message: "viewport meta disables user zooming (user-scalable=no / maximum-scale=1)",
                hint: 'use content="width=device-width, initial-scale=1" without restricting pinch-to-zoom',
              });
            }
            const lowerRel = f.relPath.toLowerCase();
            if (!hasMetaDesc && !lowerRel.endsWith("/404.html") && lowerRel !== "404.html") {
              out.push({
                rule: "html/meta-description",
                severity: "warn",
                repo: repo.name,
                file: f.relPath,
                line: 1,
                message: 'missing non-empty <meta name="description">',
                hint: 'add <meta name="description" content="..."> inside <head> for search engine snippets',
              });
            }
          }
        }
        return out;
      },
    },
  ];
}
