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
  postedAt: string;
  isComment?: boolean;
}

// 这是原帖复核优先级，不是成交概率。评论不能继承标题作者的购买意图。
export function qualifyRadarLead(
  lead: Pick<CronRadarLead, 'title' | 'excerpt' | 'postedAt' | 'isComment'>,
  keywords: string[], excludeWords: string[], cutoffSec: number, now = Date.now()
) {
  const time = Date.parse(lead.postedAt);
  if (!Number.isFinite(time) || time < cutoffSec * 1000 || time > now) return null;
  const full = `${lead.title} ${lead.excerpt}`.toLowerCase();
  const text = (lead.isComment ? lead.excerpt.toLowerCase() : full).replace(/’/g, "'");
  if (isNoiseTitle(lead.title) || excludeWords.some(w => w.trim() && full.includes(w.trim().toLowerCase()))) return null;
  if (/\b(?:we(?:'re| are) hiring|apply now|full[- ]time|internship|commission[- ]only|for hire|i (?:can|will) help|(?:we|i) (?:built|launched)|sign up now|try our|not looking for|not willing to pay)\b/.test(text)) return null;
  if (/\b(?:hiring|job opening|unpaid|commission only|no budget|budget (?:is )?(?:zero|none|\$0\b)|not (?:interested|seeking|hiring)|(?:don't|do not|no longer) (?:need|want)|(?:won't|can't|cannot) pay|free only)\b/.test(text)) return null;
  const normalize = (word: string) => word.replace(/^(customer|user|statement|agent|tool|channel)s$/, '$1');
  const tokens = new Set(text.match(/[\p{L}\p{N}]+/gu)?.map(normalize));
  const matched = keywords.find(keyword => {
    const parts = keyword.toLowerCase().match(/[\p{L}\p{N}]+/gu);
    return parts?.length && parts.every(word => tokens.has(normalize(word)));
  });
  if (!matched) return null;
  const paid = /\b(?:(?:i am|i'm|we are|we're|i'd be|we'd be) willing to pay|looking to hire|(?:seeking|want|offer|fund) (?:a )?paid (?:pilot|contract|project))\b|\b(?:budget|bounty)\s*(?:is|of|:)?\s*[$€£₹]?\s*[1-9]\d*/.test(text);
  const request = /\b(?:looking for (?:an? |the )?(?:tool|solution|service|software|platform|app|consultant|developer)|can anyone recommend|any recommendations for|(?:i|we) need (?:an?|help)|what (?:tool|software) do you use)\b/.test(text);
  const replace = /(?:looking for|seeking|need|recommend|any |suggest|what |which |\?)/.test(text) && /\b(?:alternatives? to|switch(?:ing)? (?:away )?from|looking to replace)\b/.test(text);
  const pain = /\b(?:struggling|stuck|can't|cannot|how (?:do|did|can) (?:i|we|you)(?! know)|too expensive|any advice|any tips|having trouble)\b/.test(text);
  if (!paid && !request && !replace && !pain) return null;
  const intentType = paid || request ? 'buying' as const : replace ? 'alternative' as const : 'pain' as const;
  return { intentType, intentScore: paid ? 95 : request ? 80 : replace ? 70 : 45,
    reason: paid ? 'payment-language' : request ? 'request' : replace ? 'replacement' : 'problem', matched };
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
  const params = new URLSearchParams({ query: keyword, tags: '(story,comment)', numericFilters: `created_at_i>${cutoffSec}`, hitsPerPage: '20' });
  return `https://hn.algolia.com/api/v1/search_by_date?${params}`;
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
    .replace(/&#x2F;/gi, '/')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function isNoiseTitle(title: string): boolean {
  return /^\[dead\]|^show hn:|who is hiring|who wants to be hired|what are you working on/i.test(title);
}

export function parseHnCronHits(
  hits: Array<{
    objectID?: string;
    author?: string;
    story_title?: string;
    title?: string;
    comment_text?: string;
    story_text?: string;
    created_at?: string;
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
      excerpt: cleanText(hit.comment_text ?? hit.story_text ?? (hit.story_title ? '' : title)).slice(0, 220),
      postedAt: hit.created_at || '',
      isComment: Boolean(hit.story_title || hit.comment_text),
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
    created_at?: string;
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
      postedAt: item.created_at || '',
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
    published_at?: string;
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
      postedAt: item.published_at || '',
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

export function parseRadarList(raw?: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function collectMonitorKeywords(input: {
  keywordsJson?: string;
  competitorsJson?: string;
  slug?: string;
}): string[] {
  const keywords = [...new Set([...parseRadarList(input.keywordsJson), ...parseRadarList(input.competitorsJson)])];
  if (keywords.length === 0 && input.slug) {
    const fallback = input.slug.split("-")[0]?.trim();
    if (fallback) keywords.push(fallback);
  }
  return keywords;
}

// 使用两条扫描路径共用的解析器；错误响应不能计为成功的空扫描。
// 2026-12-27 21:01（北京时间）两个 HN 请求在 5 秒超时后失败。只对超时/网络错误重试一次，HTTP 错误不重试；
// 单次请求最多 2 次尝试，首次 5 秒、重试 8 秒，最坏每个来源多约 8 秒，仍在定时任务时限内。
export const RADAR_FETCH_TIMEOUT_MS = 5000;
export const RADAR_FETCH_RETRY_TIMEOUT_MS = 8000;

function isRadarTimeoutOrNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  // Workers fetch 的网络失败通常是 TypeError（如 "Network connection lost"）。
  return error.name === 'TypeError';
}

export async function fetchRadarWithTimeoutRetry(
  url: string,
  init: { headers: Record<string, string> },
  timeouts: [number, number] = [RADAR_FETCH_TIMEOUT_MS, RADAR_FETCH_RETRY_TIMEOUT_MS]
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeouts[0]) });
  } catch (error) {
    if (!isRadarTimeoutOrNetworkError(error)) throw error;
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeouts[1]) });
  }
}

export async function fetchCronRadarLeads(source: CronRadarSource, keyword: string, cutoffSec: number) {
  const url = source === 'hn' ? hnCronSearchUrl(keyword, cutoffSec)
    : source === 'github' ? githubCronSearchUrl(keyword) : devtoCronArticlesUrl(keyword);
  const res = await fetchRadarWithTimeoutRetry(url, {
    // DEV.to 对 Cloudflare Worker 发出的无 User-Agent 请求直接返回 403（2026-12-27 边缘复测确认），所有来源统一带 UA。
    headers: source === 'github'
      ? { Accept: 'application/vnd.github+json', 'User-Agent': 'LaunchPulseRadarV4/1.0' }
      : { Accept: 'application/json', 'User-Agent': 'LaunchPulseRadarV4/1.0 (+https://pulse.statementflow.win)' },
  });
  if (!res.ok) throw new Error(`Radar HTTP ${res.status}`);
  const data = await res.json() as { hits?: unknown; items?: unknown } | null;
  const rows = source === 'hn' ? data?.hits : source === 'github' ? data?.items : data;
  if (!Array.isArray(rows)) throw new Error('Malformed radar response');
  if (source === 'hn') return parseHnCronHits(rows);
  if (source === 'github') return parseGithubCronIssues(rows);
  return parseDevtoCronArticles(rows, keyword.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24));
}
