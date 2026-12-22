export function parseSafePublicHttpsUrl(rawInput: string): URL | null {
  try {
    const trimmed = rawInput.trim();
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      !host.includes(".") ||
      host.startsWith("[") ||
      host.includes(":")
    ) {
      return null;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      const parts = host.split(".").map(Number);
      if (
        parts[0] === 0 ||
        parts[0] === 10 ||
        parts[0] === 127 ||
        (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
        (parts[0] === 169 && parts[1] === 254) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && parts[1] === 168) ||
        (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19))
      ) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

export const CHANNELS = ["directory", "community", "seo", "social", "custom"] as const;

export function isChannel(value: unknown): value is typeof CHANNELS[number] {
  return CHANNELS.some((channel) => channel === value);
}

export function campaignSlug(target: URL) {
  return target.hostname
    .replace(/^www\./, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

export function parseLandingPage(input: string) {
  if (!/^https:\/\//i.test(input.trim()) || /[\\\r\n]/.test(input)) return null;
  const target = parseSafePublicHttpsUrl(input);
  if (!target || target.username || target.password || target.hostname.endsWith(".") || !campaignSlug(target)) return null;
  return target;
}

// Keep the placement identifier compatible with StatementFlow attribution.
export function validPlacement(value: string) {
  return /^[\p{L}\p{N}_. -]{0,48}$/u.test(value);
}

// Keep landing paths, query strings and Finder filters out of the server request.
export function channelDraftHash(destination: string, medium: typeof CHANNELS[number], placement: string, finder: string | null = null) {
  const landing = parseLandingPage(destination);
  if (!landing || !validPlacement(placement)) return "";
  landing.searchParams.delete("lp_ref");
  const params = new URLSearchParams({ destination: landing.href, medium, placement });
  if (finder !== null) params.set("finder", finder);
  return `#${params}`;
}

export function parseChannelDraft(hash: string) {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const landing = parseLandingPage(params.get("destination") ?? "");
  const medium = params.get("medium");
  const placement = (params.get("placement") ?? "").trim();
  if (!landing || !isChannel(medium) || !validPlacement(placement)) return null;
  landing.searchParams.delete("lp_ref");
  return { destination: landing.href, medium, placement, finder: params.get("finder") };
}

// Direct links never borrow a pixel reference. Only a persisted redirect can issue lp_ref.
export function channelUrl(destination: string, channel: string, content = "", code = "") {
  const url = parseLandingPage(destination);
  if (!url || !validPlacement(content)) return "";
  const params = url.searchParams;
  // Bare /r/<code> links have no ref override. Only reuse a saved LaunchPulse placement.
  if (code && !content && params.get("utm_source") === "launchpulse" && params.get("utm_medium") === channel) {
    const saved = params.get("utm_content") || "";
    if (validPlacement(saved)) content = saved;
  }
  params.set("utm_source", "launchpulse");
  params.set("utm_medium", channel);
  params.set("utm_campaign", campaignSlug(url));
  if (content) params.set("utm_content", content);
  else params.delete("utm_content");
  if (code) params.set("lp_ref", code);
  else params.delete("lp_ref");
  return url.toString();
}
