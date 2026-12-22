export const PUBLIC_ORIGIN = "https://pulse.statementflow.win";

function parsePublicHttpsHost(rawInput: string): string {
  try {
    const trimmed = rawInput.trim();
    if (!trimmed) return "";
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    if (parsed.protocol !== "https:") return "";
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
      return "";
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return "";
    return host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export const DIRECTORY_CATEGORIES = [
  "all",
  "SaaS Directory",
  "AI Aggregator",
  "Launchpad",
  "Dev & Indie",
] as const;

export type DirectoryCategoryFilter = (typeof DIRECTORY_CATEGORIES)[number];

export interface DirectoryShareFilters {
  query: string;
  category: DirectoryCategoryFilter;
  dofollow: boolean;
  minDr: number;
}

const ALLOWED_MIN_DR = new Set([0, 50, 70]);

export function normalizeShareDomain(raw: string): string {
  return parsePublicHttpsHost(raw);
}

export function parseAeoShareSearch(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return normalizeShareDomain(params.get("domain") || params.get("url") || "");
}

export function aeoSharePath(domainOrUrl: string): string {
  const domain = normalizeShareDomain(domainOrUrl);
  if (!domain) return "/tools/aeo-checker";
  return `/tools/aeo-checker?domain=${encodeURIComponent(domain)}`;
}

export function aeoShareUrl(domainOrUrl: string, origin = PUBLIC_ORIGIN): string {
  return `${origin.replace(/\/$/, "")}${aeoSharePath(domainOrUrl)}`;
}

export function parseDirectoryShareSearch(search: string): DirectoryShareFilters {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const categoryRaw = params.get("category") || "all";
  const category = (DIRECTORY_CATEGORIES as readonly string[]).includes(categoryRaw)
    ? (categoryRaw as DirectoryCategoryFilter)
    : "all";
  const minDrRaw = Number(params.get("minDr") || "0");
  return {
    query: (params.get("q") || "").trim(),
    category,
    dofollow: params.get("dofollow") === "1",
    minDr: ALLOWED_MIN_DR.has(minDrRaw) ? minDrRaw : 0,
  };
}

export function directoryShareSearch(filters: Partial<DirectoryShareFilters> = {}): string {
  const params = new URLSearchParams();
  const query = (filters.query || "").trim();
  if (query) params.set("q", query);
  if (filters.category && filters.category !== "all") params.set("category", filters.category);
  if (filters.dofollow) params.set("dofollow", "1");
  if (filters.minDr && filters.minDr > 0) params.set("minDr", String(filters.minDr));
  return params.toString();
}

export function directorySharePath(filters: Partial<DirectoryShareFilters> = {}): string {
  const qs = directoryShareSearch(filters);
  return qs ? `/tools/directory-finder?${qs}` : "/tools/directory-finder";
}

export function directoryShareUrl(
  filters: Partial<DirectoryShareFilters> = {},
  origin = PUBLIC_ORIGIN
): string {
  return `${origin.replace(/\/$/, "")}${directorySharePath(filters)}`;
}

export function summarizeDirectoryShare(input: {
  total: number;
  matching: number;
  dofollow: number;
  lastVerified: string;
}): string {
  return `${input.matching} of ${input.total} curated directories match · ${input.dofollow} dofollow · catalog baseline ${input.lastVerified}`;
}
