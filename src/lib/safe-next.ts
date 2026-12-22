const SAFE_ORIGIN = "https://pulse.statementflow.win";

/**
 * Allow only same-origin relative paths for post-login redirects.
 * Reject protocol-relative URLs, backslashes, and absolute/external targets.
 */
export function sanitizeNextPath(raw: string | null | undefined, fallback = "/dashboard"): string {
  if (!raw) return fallback;
  const value = raw.trim();
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//")) return fallback;
  if (value.includes("\\") || /[\r\n]/.test(value)) return fallback;

  try {
    const resolved = new URL(value, SAFE_ORIGIN);
    if (resolved.origin !== SAFE_ORIGIN) return fallback;
    if (!resolved.pathname.startsWith("/") || resolved.pathname.startsWith("//")) return fallback;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}

export function loginHref(options: { next?: string; url?: string } = {}): string {
  const params = new URLSearchParams();
  const next = sanitizeNextPath(options.next, "");
  if (next) params.set("next", next);
  const url = (options.url || "").trim();
  if (url) params.set("url", url);
  const qs = params.toString();
  return qs ? `/login?${qs}` : "/login";
}
