/**
 * Zero-dependency HTML, JSON-LD, and XML sitemap safety helpers for Cloudflare Workers.
 * Eliminates copy-pasted `escapeHtml` functions and prevents `</script>` JSON-LD XSS.
 */

const HTML_ESCAPE_RE = /[&<>"']/g;
/** @type {Record<string, string>} */
const HTML_ESCAPE_MAP = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Escape untrusted text for safe interpolation in HTML text nodes and quoted attributes.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Serialize a JSON-LD object safely for embedding inside `<script type="application/ld+json">`.
 * Escapes `<`, `>`, `&`, U+2028, and U+2029 so product titles containing `</script>` can never inject HTML/JS.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeJsonLd(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Build a standards-compliant XML sitemap from absolute HTTPS URL entries.
 * @param {Array<string | { loc: string, lastmod?: string }>} entries
 * @returns {string}
 */
export function buildSitemapXml(entries) {
  const rows = [];
  for (const entry of entries) {
    const loc = typeof entry === "string" ? entry : entry.loc;
    if (!loc || !loc.startsWith("https://")) continue;
    const lastmod = typeof entry === "string" ? "" : entry.lastmod || "";
    const modTag = lastmod ? `<lastmod>${escapeHtml(lastmod)}</lastmod>` : "";
    rows.push(`  <url><loc>${escapeHtml(loc)}</loc>${modTag}</url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`;
}
