/**
 * Budgeted multi-source buyer radar helpers for the nightly Worker cron.
 * Manual scans in worker-v4.ts already cover HN / GitHub / DEV.to; these
 * helpers keep the scheduled path on the same sources without blowing the
 * Cloudflare subrequest budget.
 */

export const CRON_RADAR_MAX_MONITORS = 4;
export const CRON_RADAR_FETCH_BUDGET = 12;
export const CRON_RADAR_SOURCES = ["hn", "github", "devto"] as const;

export type CronRadarSource = (typeof CRON_RADAR_SOURCES)[number];

export interface CronRadarLead {
  externalId: string;
  source: string;
  community: string;
  author: string;
  title: string;
  excerpt: string;
  url: string;
}

export function rotatePaidMonitors<T extends { last_scanned_at?: string | null }>(
  monitors: T[],
  limit = CRON_RADAR_MAX_MONITORS
): T[] {
  return [...monitors]
    .sort((a, b) => String(a.last_scanned_at || "").localeCompare(String(b.last_scanned_at || "")))
    .slice(0, Math.max(0, limit));
}

export function parseMonitorSources(sourcesJson: string | undefined): CronRadarSource[] {
  let parsed: unknown = [];
  try {
    parsed = JSON.parse(sourcesJson || "[]");
  } catch {
    parsed = [];
  }
  const requested = Array.isArray(parsed) ? parsed.map((item) => String(item).toLowerCase()) : [];
  const selected = CRON_RADAR_SOURCES.filter((source) => requested.includes(source));
  return selected.length > 0 ? selected : [...CRON_RADAR_SOURCES];
}

export function planMonitorFetches(
  sources: CronRadarSource[],
  remainingFetches: number
): CronRadarSource[] {
  return sources.slice(0, Math.max(0, remainingFetches));
}

export function hnCronSearchUrl(keyword: string, cutoffSec: number): string {
  return `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(
    keyword
  )}&tags=comment&numericFilters=created_at_i>${cutoffSec}&hitsPerPage=4`;
}

export function githubCronSearchUrl(keyword: string): string {
  return `https://api.github.com/search/issues?q=${encodeURIComponent(
    keyword
  )}+is:issue+is:open&sort=updated&per_page=6`;
}

export function devtoCronArticlesUrl(keyword: string): string {
  const tag = keyword.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24) || "saas";
  return `https://dev.to/api/articles?tag=${encodeURIComponent(tag)}&per_page=6`;
}

function cleanText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function isNoiseTitle(title: string): boolean {
  return /^\[dead\]|^show hn:|who is hiring|who wants to be hired/i.test(title);
}

export function parseHnCronHits(
  hits: Array<{
    objectID?: string;
    author?: string;
    story_title?: string;
    title?: string;
    comment_text?: string;
  }>
): CronRadarLead[] {
  const leads: CronRadarLead[] = [];
  for (const hit of hits) {
    const objectID = String(hit.objectID || "").trim();
    const title = cleanText(hit.story_title || hit.title || "");
    if (!objectID || !title || isNoiseTitle(title)) continue;
    leads.push({
      externalId: `hn-${objectID}`,
      source: "Hacker News",
      community: "HN Daily Radar",
      author: `@${hit.author || "hn_dev"}`,
      title: title.slice(0, 140),
      excerpt: cleanText(hit.comment_text || title).slice(0, 150),
      url: `https://news.ycombinator.com/item?id=${objectID}`,
    });
  }
  return leads;
}

export function parseGithubCronIssues(
  items: Array<{
    id?: number;
    html_url?: string;
    title?: string;
    body?: string;
    repository_url?: string;
    user?: { login?: string };
  }>
): CronRadarLead[] {
  const leads: CronRadarLead[] = [];
  for (const item of items) {
    const id = Number(item.id || 0);
    const title = cleanText(item.title || "");
    const url = String(item.html_url || "").trim();
    if (!id || !title || !url || isNoiseTitle(title)) continue;
    const repo = (item.repository_url || "").split("/").slice(-2).join("/");
    leads.push({
      externalId: `gh-${id}`,
      source: "GitHub",
      community: repo || "GitHub Issues",
      author: `@${item.user?.login || "dev"}`,
      title: title.slice(0, 140),
      excerpt: cleanText(item.body || title).slice(0, 220),
      url,
    });
  }
  return leads;
}

export function parseDevtoCronArticles(
  items: Array<{
    id?: number;
    title?: string;
    description?: string;
    url?: string;
    user?: { username?: string };
  }>,
  tag: string
): CronRadarLead[] {
  const leads: CronRadarLead[] = [];
  for (const item of items) {
    const id = Number(item.id || 0);
    const title = cleanText(item.title || "");
    const url = String(item.url || "").trim();
    if (!id || !title || !url || isNoiseTitle(title)) continue;
    leads.push({
      externalId: `devto-${id}`,
      source: "DEV.to",
      community: `#${tag || "saas"}`,
      author: `@${item.user?.username || "builder"}`,
      title: title.slice(0, 140),
      excerpt: cleanText(item.description || title).slice(0, 220),
      url,
    });
  }
  return leads;
}

export function collectMonitorKeywords(input: {
  keywordsJson?: string;
  competitorsJson?: string;
  slug?: string;
}): string[] {
  const parseList = (raw: string | undefined): string[] => {
    try {
      const parsed = JSON.parse(raw || "[]");
      return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  };
  const keywords = [...parseList(input.keywordsJson), ...parseList(input.competitorsJson)].slice(0, 2);
  if (keywords.length === 0 && input.slug) {
    const fallback = input.slug.split("-")[0]?.trim();
    if (fallback) keywords.push(fallback);
  }
  return keywords;
}
