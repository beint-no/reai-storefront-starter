/**
 * Concise, secure HTTP response builders for ReAI Cloudflare Workers.
 * Guarantees security headers, UTF-8 Content-Type, and `Cache-Control: no-store` on non-2xx responses.
 */

import { applySecurityHeaders } from "./worker-security.mjs";

const STATIC_ASSET_RE =
  /\.(?:avif|css|ico|jpe?g|js|mjs|json|map|mp4|png|svg|webm|webp|woff2)$/i;

/**
 * Build an HTML Response with ReAI baseline security headers and safe Cache-Control defaults.
 * @param {string} html
 * @param {{
 *   url: URL,
 *   status?: number,
 *   cacheControl?: string,
 *   csp?: string,
 *   headers?: Record<string, string>,
 * }} options
 */
export function htmlResponse(html, options) {
  const status = options.status ?? 200;
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": status >= 200 && status < 300
      ? (options.cacheControl ?? "public, max-age=300, stale-while-revalidate=3600")
      : "no-store",
  });
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) headers.set(k, v);
  }
  applySecurityHeaders(headers, options.csp ? { url: options.url, csp: options.csp } : { url: options.url });
  return new Response(html, { status, headers });
}

/**
 * Build a JSON Response with ReAI baseline security headers (defaults to `Cache-Control: no-store`).
 * @param {unknown} data
 * @param {{
 *   url: URL,
 *   status?: number,
 *   cacheControl?: string,
 *   csp?: string,
 *   headers?: Record<string, string>,
 * }} options
 */
export function jsonResponse(data, options) {
  const status = options.status ?? 200;
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": options.cacheControl ?? "no-store",
  });
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) headers.set(k, v);
  }
  applySecurityHeaders(headers, options.csp ? { url: options.url, csp: options.csp } : { url: options.url });
  return new Response(JSON.stringify(data), { status, headers });
}

/**
 * Wrap an `env.ASSETS.fetch(request)` Response with baseline ReAI security headers and cache policy.
 * @param {Response} response
 * @param {Request} request
 * @param {{
 *   csp?: string,
 *   staticCacheControl?: string,
 *   pageCacheControl?: string,
 * }} [options]
 */
export function withAssetHeaders(response, request, options = {}) {
  const url = new URL(request.url);
  const headers = new Headers(response.headers);
  applySecurityHeaders(headers, options.csp ? { url, csp: options.csp } : { url });
  if (response.ok) {
    const isStatic = STATIC_ASSET_RE.test(url.pathname);
    headers.set(
      "Cache-Control",
      isStatic
        ? (options.staticCacheControl ?? "public, max-age=3600, stale-while-revalidate=86400")
        : (options.pageCacheControl ?? "public, max-age=300, stale-while-revalidate=3600"),
    );
  } else {
    headers.set("Cache-Control", "no-store");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
