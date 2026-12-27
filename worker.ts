/**
 * LaunchPulse Cloudflare Workers 边缘网关（D1 动态底座版）：
 * 1. POST /api/scan            — 100% 被动无害实时 SEO/AEO/安全头体检 + HN 真实买家匹配（内置防 SSRF）
 * 2. POST /api/track           — 战情页热力埋点（访问次数 / 视频播放最大秒数 / 买家线索点击数）实时写入 D1
 * 3. POST /api/checkout        — 直连 Creem.io 实时收银（$39 100+ Directory Starter / $29/mo Radar Pro / $299 DFY）
 * 4. POST /api/webhook         — Creem HMAC-SHA256 验签并自动入账 D1 customers_orders + 签发 Magic Token
 * 5. POST /api/portal/lookup   — 免密客户工作台查询（凭 Magic Token 或付款邮箱拉取已购报告与买家线索）
 * 6. POST /api/portal/lead-status — 客户在工作台标记线索状态（new / replied / won）
 * 7. GET  /api/admin/overview  — 受 ADMIN_API_KEY 保护的内部指挥台同步接口（对接开源 PocketBase）
 */

import { campaignSlug, channelUrl, isChannel, parseSafePublicHttpsUrl, parseLandingPage } from "./src/lib/channel-links";
import { REVOKE_ORDERS_SQL, revokeStatusForEvent } from "./src/lib/billing-revoke";
import {
  CRON_RUNS_INDEX_SQL,
  CRON_RUNS_TABLE_SQL,
  formatCronDigestLines,
  sanitizeCronError,
  type CronRunRecord,
} from "./src/lib/cron-runs";
import {
  CRON_RADAR_FETCH_BUDGET,
  CRON_RADAR_MAX_MONITORS,
  collectMonitorKeywords,
  fetchCronRadarLeads,
  parseRadarList,
  parseMonitorSources,
  planMonitorFetches,
  qualifyRadarLead,
  rotatePaidMonitors,
  type CronRadarLead,
} from "./src/lib/radar-cron";
import {
  handleAutofillBrandKit,
  handleDeepLiveScan,
  handleGenerateRadarReply,
  handleGetPublicReport,
  handleReportPreview,
  handleRunRadarScan,
  handleSaveBrandKit,
  handleSaveDirectoryPref,
  handleSaveRadarMonitor,
  handleSelfSubmitDirectory,
  handleTestRadarWebhook,
  handleUpdateRadarLead,
  handleUpsertPublicReport,
  handleV4DashboardOverview,
  runBacklinkHealthCheck,
} from "./worker-v4";

interface D1PreparedStatement {
  bind: (...values: unknown[]) => D1PreparedStatement;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[] }>;
  run: () => Promise<{ success: boolean }>;
}

interface D1Database {
  batch: (statements: D1PreparedStatement[]) => Promise<Array<{ meta?: { changes?: number } }>>;
  prepare: (query: string) => D1PreparedStatement;
}

interface Env {
  ASSETS: {
    fetch: (request: Request) => Promise<Response>;
  };
  STATEMENTFLOW_SVC?: {
    fetch: (request: Request) => Promise<Response>;
  };
  HARDCALL_SVC?: {
    fetch: (request: Request) => Promise<Response>;
  };
  DB?: D1Database;
  AI?: {
    run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
  };
  CREEM_API_KEY?: string;
  CREEM_PRODUCT_ID_FIXPACK?: string;
  CREEM_PRODUCT_ID_BLITZ?: string;
  CREEM_PRODUCT_ID_RADAR?: string;
  CREEM_PRODUCT_ID_DFY?: string;
  CREEM_WEBHOOK_SECRET?: string;
  ADMIN_API_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  LLM_API_KEY?: string;
  LLM_BASE_URL?: string;
  LLM_MODEL?: string;
}

const PLAN_CONFIG = {
  blitz: {
    name: "LaunchPulse 100+ SaaS Directory Starter Kit",
    amountUsd: 39,
  },
  fixpack: {
    name: "LaunchPulse 100+ SaaS Directory Starter Kit",
    amountUsd: 39,
  },
  radar: {
    name: "LaunchPulse Growth Command & Buyer Radar Pro (Monthly)",
    amountUsd: 29,
  },
  dfy: {
    name: "LaunchPulse 100+ Directory Done-For-You Concierge",
    amountUsd: 299,
  },
} as const;

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": "frame-ancestors 'self'",
};

/**
 * V07：基于 CF-Connecting-IP 的轻量滑动窗口限流（单实例每分钟上限 25 次，防刷爆 D1/扫描配额）
 */
const ipRateWindow = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(request: Request, maxPerMinute = 25): boolean {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const entry = ipRateWindow.get(ip);
  if (!entry || now > entry.resetAt) {
    ipRateWindow.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= maxPerMinute) return false;
  entry.count += 1;
  return true;
}

async function logAdminAudit(env: Env, request: Request, action: string, targetSlug = "") {
  if (!env.DB) return;
  try {
    const ip = request.headers.get("cf-connecting-ip") || "";
    await env.DB.prepare(
      `INSERT INTO admin_audit_logs (action, target_slug, ip) VALUES (?1, ?2, ?3)`
    )
      .bind(action, targetSlug, ip)
      .run();
  } catch {
    // ignore
  }
}

// Creem 结账创建防护：仅允许自有站点 Origin/Referer 发起，按 IP 收紧限流，并在服务端记录每次成功创建的结账会话。
const CHECKOUT_RATE_PER_MINUTE = 6;
const LP_CHECKOUT_ORIGINS = ["https://pulse.statementflow.win"];
const D_CHECKOUT_ORIGINS = ["https://relief.statementflow.win", "https://pulse.statementflow.win"];

function checkoutRequestOriginAllowed(request: Request, allowed: string[]): boolean {
  const origin = (request.headers.get("Origin") || "").trim();
  if (origin) return allowed.includes(origin);
  const referer = (request.headers.get("Referer") || "").trim();
  if (!referer) return false;
  try {
    return allowed.includes(new URL(referer).origin);
  } catch {
    return false;
  }
}

// /api/lead-intent abuse protection (2026-12-27 probe incident), consistent with the HardCall lead-capture hardening:
// own-site Origin/Referer only (LP_CHECKOUT_ORIGINS), strict JSON object body, real email format, reserved/placeholder
// email domains, and durable D1-backed limits. The browser calls this endpoint fire-and-forget next to /api/checkout,
// so a rejection here never blocks checkout.
async function readLeadJsonObject(
  request: Request
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  let raw = "";
  try {
    raw = await request.text();
  } catch {
    return { ok: false };
  }
  if (raw.length > 20000) return { ok: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false };
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

function leadEmailFormatValid(email: string): boolean {
  if (email.length > 120) return false;
  return /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(
    email
  );
}

function leadEmailDomainBlocked(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 1) return true;
  const domain = email.slice(at + 1).toLowerCase().replace(/\.+$/, "");
  if (!/^[a-z0-9.-]+$/.test(domain) || !domain.includes(".")) return true;
  if (domain === "localhost" || domain.endsWith(".localhost")) return true;
  const tld = domain.split(".").pop() || "";
  if (["invalid", "test", "localhost", "example", "local"].includes(tld)) return true;
  for (const reserved of ["example.com", "example.org", "example.net"]) {
    if (domain === reserved || domain.endsWith("." + reserved)) return true;
  }
  return false;
}

interface LeadGuardDb {
  prepare: (sql: string) => {
    bind: (...args: unknown[]) => {
      run: () => Promise<unknown>;
      first: <T = Record<string, unknown>>() => Promise<T | null>;
    };
    run: () => Promise<unknown>;
  };
}

async function leadGuardCount(db: LeadGuardDb, sql: string, binds: unknown[]): Promise<number> {
  const row = await db.prepare(sql).bind(...binds).first<{ cnt: number }>();
  return Number(row?.cnt || 0);
}

async function ensureLeadGuardTable(db: LeadGuardDb): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS lead_guard_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          site TEXT NOT NULL,
          ip TEXT NOT NULL,
          email TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`
    )
    .run();
}

// Durable limits on accepted submissions: 3 per IP / 10 min, 8 per IP / day, 1 per email / day, 20 per site / hour globally.
async function checkDurableLeadLimits(
  db: LeadGuardDb | undefined,
  site: string,
  ip: string,
  email: string
): Promise<"ok" | "limited" | "unavailable"> {
  if (!db) return "unavailable";
  try {
    await ensureLeadGuardTable(db);
    const ipRecent = await leadGuardCount(
      db,
      `SELECT COUNT(*) AS cnt FROM lead_guard_log WHERE site = ?1 AND ip = ?2 AND created_at >= datetime('now', '-10 minutes')`,
      [site, ip]
    );
    if (ipRecent >= 3) return "limited";
    const ipDay = await leadGuardCount(
      db,
      `SELECT COUNT(*) AS cnt FROM lead_guard_log WHERE site = ?1 AND ip = ?2 AND created_at >= datetime('now', '-1 day')`,
      [site, ip]
    );
    if (ipDay >= 8) return "limited";
    const dup = await leadGuardCount(
      db,
      `SELECT COUNT(*) AS cnt FROM lead_guard_log WHERE site = ?1 AND email = ?2 AND created_at >= datetime('now', '-1 day')`,
      [site, email]
    );
    if (dup >= 1) return "limited";
    const globalHour = await leadGuardCount(
      db,
      `SELECT COUNT(*) AS cnt FROM lead_guard_log WHERE site = ?1 AND created_at >= datetime('now', '-1 hour')`,
      [site]
    );
    if (globalHour >= 20) return "limited";
    await db.prepare(`INSERT INTO lead_guard_log (site, ip, email) VALUES (?1, ?2, ?3)`).bind(site, ip, email).run();
    return "ok";
  } catch {
    return "unavailable";
  }
}

// LaunchPulse owner notifications are sent straight through Resend (not via email_outbox), so each sent DFY
// notification is recorded in lead_guard_log under its own site key and capped at 5 per hour.
const LP_DFY_NOTIFY_KEY = "launchpulse_dfy_owner_notify";
async function ownerLeadNotificationAllowed(db: LeadGuardDb | undefined, maxPerHour = 5): Promise<boolean> {
  if (!db) return false;
  try {
    await ensureLeadGuardTable(db);
    const n = await leadGuardCount(
      db,
      `SELECT COUNT(*) AS cnt FROM lead_guard_log WHERE site = ?1 AND created_at >= datetime('now', '-1 hour')`,
      [LP_DFY_NOTIFY_KEY]
    );
    if (n >= maxPerHour) return false;
    await db
      .prepare(`INSERT INTO lead_guard_log (site, ip, email) VALUES (?1, '', '')`)
      .bind(LP_DFY_NOTIFY_KEY)
      .run();
    return true;
  } catch {
    return false;
  }
}

function classifyCheckoutUa(ua: string): string {
  const u = ua.toLowerCase();
  if (!u) return "unknown";
  if (u.includes("googlebot") || u.includes("google-inspectiontool") || u.includes("googleother")) return "googlebot";
  if (u.includes("bingbot") || u.includes("bingpreview")) return "bingbot";
  if (/(bot|crawl|spider|slurp|curl|wget|python-requests|python-urllib|httpclient|headless|axios|node-fetch|go-http)/.test(u)) return "bot";
  return "browser";
}

async function logCheckoutSessionCreated(
  env: Env,
  request: Request,
  site: string,
  plan: string,
  hasEmail: boolean,
  extra: Record<string, unknown> = {}
): Promise<void> {
  const country = (request.headers.get("cf-ipcountry") || "XX").slice(0, 8);
  const uaClass = classifyCheckoutUa(request.headers.get("User-Agent") || "");
  const meta = JSON.stringify({ site, plan, ua_class: uaClass, has_email: hasEmail, ...extra }).slice(0, 480);
  console.log(JSON.stringify({ event: "checkout_session_created", site, plan, country, ua_class: uaClass, has_email: hasEmail }));
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      "INSERT INTO sf_funnel_events (event, country, meta_json) VALUES ('checkout_session_created', ?1, ?2)"
    )
      .bind(country, meta)
      .run();
  } catch {
    // 日志失败不影响结账
  }
}

// 结账请求体严格校验：空请求体按 {} 处理（兼容不带 body 的调用）；非空但不是合法 JSON 或不是 JSON 对象时拒绝，避免误建 Creem 会话。
async function readCheckoutJsonObject(
  request: Request
): Promise<{ ok: true; body: Record<string, unknown>; empty: boolean } | { ok: false }> {
  let raw = "";
  try {
    raw = await request.text();
  } catch {
    return { ok: false };
  }
  if (raw.length === 0) return { ok: true, body: {}, empty: true };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false };
    return { ok: true, body: parsed as Record<string, unknown>, empty: false };
  } catch {
    return { ok: false };
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
    },
  });
}

async function safeGet(url: string, timeoutMs = 6000) {
  let currentUrl = url;
  for (let hop = 0; hop < 3; hop += 1) {
    const safeTarget = parseSafePublicHttpsUrl(currentUrl);
    if (!safeTarget) {
      return { ok: false, status: 0, headers: new Headers(), text: "" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(safeTarget.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "LaunchPulseEdgeScanner/1.0 (+https://pulse.statementflow.win)",
          Accept: "text/html,text/plain,application/xml;q=0.9,*/*;q=0.8",
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { ok: false, status: res.status, headers: res.headers, text: "" };
        currentUrl = new URL(loc, safeTarget.toString()).toString();
        continue;
      }
      const text = (await res.text()).slice(0, 120000);
      return { ok: res.ok, status: res.status, headers: res.headers, text };
    } catch {
      return { ok: false, status: 0, headers: new Headers(), text: "" };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 0, headers: new Headers(), text: "" };
}

function cleanEntities(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function handleLiveScan(request: Request): Promise<Response> {
  try {
    const body = (await request.json()) as { url?: string };
    const target = parseSafePublicHttpsUrl(body.url || "");
    if (!target) {
      return jsonResponse(
        { error: "Please enter a valid public HTTPS domain (e.g. https://your-startup.com)." },
        400
      );
    }

    const origin = target.origin;
    const domain = target.hostname.replace(/^www\./, "");

    const t0 = Date.now();
    const [homeRes, llmsRes, sitemapRes] = await Promise.all([
      safeGet(target.toString(), 6500),
      safeGet(`${origin}/llms.txt`, 4500),
      safeGet(`${origin}/sitemap.xml`, 4500),
    ]);
    const ttfbMs = Date.now() - t0;

    if (!homeRes.status) {
      return jsonResponse(
        { error: `Could not reach ${origin} within 6.5s. Check the URL and try again.` },
        422
      );
    }

    const html = homeRes.text;
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = cleanEntities(titleMatch?.[1] || domain);
    const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const h1 = cleanEntities(h1Match?.[1] || "");
    const descMatch =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
    const metaDesc = cleanEntities(descMatch?.[1] || "");
    const hasOgImage = /property=["']og:image["']/i.test(html);
    const hasNoindex = /<meta[^>]+name=["']robots["'][^>]+noindex/i.test(html);
    const hasSoftwareSchema =
      /application\/ld\+json/i.test(html) &&
      /SoftwareApplication|WebApplication|Product/i.test(html);
    const hasVsPages = /\b(\/vs\/|alternatives?|compare)\b/i.test(html);
    const hasCsp = Boolean(homeRes.headers.get("content-security-policy"));
    const hasXfo = Boolean(homeRes.headers.get("x-frame-options"));

    const llmsValid =
      llmsRes.ok && !/<!doctype html|<html[\s>]/i.test(llmsRes.text.slice(0, 300));
    const sitemapValid =
      sitemapRes.ok && /<urlset|<sitemapindex/i.test(sitemapRes.text.slice(0, 600));

    const leaks: Array<{
      severity: "critical" | "high" | "medium";
      category: string;
      title: string;
      evidence: string;
    }> = [];

    if (hasNoindex) {
      leaks.push({
        severity: "critical",
        category: "Google SEO",
        title: "Homepage contains meta robots noindex",
        evidence: `${domain} explicitly instructs search crawlers not to index the page.`,
      });
    }
    if (!llmsValid) {
      leaks.push({
        severity: "critical",
        category: "AEO / AI Visibility",
        title: `Missing valid /llms.txt manifest (HTTP ${llmsRes.status || 404})`,
        evidence: `ChatGPT, Claude, and Perplexity lack a structured entity card for ${domain}.`,
      });
    }
    if (!hasSoftwareSchema) {
      leaks.push({
        severity: "high",
        category: "Google SEO",
        title: "Missing SoftwareApplication JSON-LD rich schema",
        evidence: `No SoftwareApplication / Offer structured schema detected on ${origin}.`,
      });
    }
    if (!hasCsp || !hasXfo) {
      leaks.push({
        severity: "high",
        category: "Security & Trust",
        title: "Missing Content-Security-Policy / X-Frame-Options headers",
        evidence: `Clickjacking & frame-ancestors hardening headers are unset on ${origin}.`,
      });
    }
    if (!hasVsPages) {
      leaks.push({
        severity: "high",
        category: "Conversion UX",
        title: "Zero competitor '/vs/' or 'Alternative to' landing pages",
        evidence: `Missing bottom-of-funnel comparison pages for high-intent buyers.`,
      });
    }
    if (!sitemapValid) {
      leaks.push({
        severity: "high",
        category: "Google SEO",
        title: "Missing or invalid /sitemap.xml",
        evidence: `GET ${origin}/sitemap.xml did not return a valid XML urlset.`,
      });
    }
    if (!hasOgImage || metaDesc.length < 110) {
      leaks.push({
        severity: "medium",
        category: "Conversion UX",
        title: !hasOgImage
          ? "Missing OpenGraph og:image social preview card"
          : `Short meta description (${metaDesc.length} chars vs 145–158 optimal)`,
        evidence: `Sub-optimal social & SERP preview snippet on ${domain}.`,
      });
    }
    if (ttfbMs > 1200) {
      leaks.push({
        severity: "high",
        category: "Conversion UX",
        title: `Slow initial server response (${ttfbMs}ms TTFB > 1,200ms threshold)`,
        evidence: `Edge probe to ${origin} took ${ttfbMs}ms; slow first paint increases mobile bounce rates by 15%+.`,
      });
    }

    const stopWords = new Set([
      "the", "and", "for", "with", "your", "that", "from", "this", "into", "free", "app", "tool", "home", "welcome", "best", "fast", "modern",
    ]);
    const rawWords = `${title} ${h1}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !stopWords.has(w) && !domain.startsWith(w));
    const queryTerm = rawWords.slice(0, 2).join(" ") || domain.split(".")[0];

    const leads: Array<{
      source: string;
      author: string;
      postedAt: string;
      title: string;
      excerpt: string;
      url: string;
      unlocked: boolean;
    }> = [];

    try {
      const since45d = Math.floor((Date.now() - 45 * 86400 * 1000) / 1000);
      const hnRes = await fetch(
        `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(
          queryTerm
        )}&tags=comment&numericFilters=created_at_i%3E${since45d}&hitsPerPage=25`
      );
      const intentRegex =
        /\b(looking for|recommend|alternative|monitor|alert|expir|outage|problem|issue|broken|tool|switch|replace|better than|pain|frustrat|help|manage|automat|renew)\b/i;
      const coreTokens = queryTerm
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 3);
      if (hnRes.ok) {
        const hnData = (await hnRes.json()) as {
          hits?: Array<{
            objectID: string;
            author?: string;
            created_at?: string;
            story_title?: string;
            comment_text?: string;
          }>;
        };
        const seenScanTitles = new Set<string>();
        for (const hit of hnData.hits || []) {
          const st = cleanEntities(hit.story_title || "");
          if (
            !st ||
            /^show hn:/i.test(st) ||
            /^\[dead\]/i.test(st) ||
            /who is hiring|who wants to be hired|what are you working on/i.test(st)
          ) {
            continue;
          }
          const titleKey = st.toLowerCase();
          if (seenScanTitles.has(titleKey)) continue;
          const excerpt = cleanEntities(hit.comment_text || "");
          if (excerpt.length < 45) continue;
          const combined = `${st} ${excerpt}`.toLowerCase();
          const hasTopic = coreTokens.length === 0 || coreTokens.some((tok) => combined.includes(tok));
          const hasIntent = intentRegex.test(combined);
          if (!hasTopic || !hasIntent) continue;
          seenScanTitles.add(titleKey);
          const isLeadUnlocked = leads.length < 2;
          leads.push({
            source: "Hacker News",
            author: isLeadUnlocked ? `@${hit.author || "dev"}` : "@••••",
            postedAt: (hit.created_at || "").slice(0, 10),
            title: st || "Developer thread",
            excerpt: isLeadUnlocked
              ? excerpt.slice(0, 160) + (excerpt.length > 160 ? "..." : "")
              : "Upgrade to Growth Command Pro ($29/mo) to unlock direct thread URL & native reply draft.",
            url: isLeadUnlocked ? `https://news.ycombinator.com/item?id=${hit.objectID}` : "",
            unlocked: isLeadUnlocked,
          });
          if (leads.length >= 6) break;
        }
      }
    } catch {
      // ignore timeout
    }

    const score = Math.max(38, Math.min(96, 94 - leaks.length * 9));

    return jsonResponse({
      domain,
      origin,
      title,
      tagline: h1 || title,
      score,
      queryTerm,
      leaksCount: leaks.length,
      leaks: leaks.slice(0, 4),
      leads,
    });
  } catch {
    return jsonResponse({ error: "Invalid scan payload." }, 400);
  }
}

/**
 * 战情页行为热力埋点：记录访问次数、视频播放最大秒数、点击买家外链次数
 */
async function handleTrack(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ ok: true, persisted: false });
  try {
    const body = (await request.json()) as {
      slug?: string;
      event?: "view" | "video_progress" | "buyer_click";
      seconds?: number;
    };
    const slug = (body.slug || "").toLowerCase().replace(/[^a-z0-9-_]/g, "").slice(0, 64);
    const event = body.event || "view";
    if (!slug) return jsonResponse({ error: "Missing slug" }, 400);

    const sec = Math.max(0, Math.min(600, Math.round(Number(body.seconds || 0))));
    const now = new Date().toISOString();

    // 仅允许对已注册审计页、外联目标或已有 outreach_logs 记录更新热力指标，防止外部随机 slug 灌水污染后台
    const knownSlug = await env.DB.prepare(
      `SELECT 1 FROM outreach_logs WHERE slug = ?1
       UNION ALL SELECT 1 FROM leads_targets WHERE slug = ?1
       UNION ALL SELECT 1 FROM audits_assets WHERE slug = ?1
       UNION ALL SELECT 1 FROM campaigns WHERE slug = ?1
       LIMIT 1`
    )
      .bind(slug)
      .first();
    if (!knownSlug && !/^(certnudge|trieste|multiplecodex|pinpoint|live)$/.test(slug)) {
      return jsonResponse({ ok: true, persisted: false });
    }

    await env.DB.prepare(
      `INSERT INTO outreach_logs (slug, page_views, max_video_seconds, buyer_clicks, last_event_at, last_event_type)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(slug) DO UPDATE SET
         page_views = page_views + ?2,
         max_video_seconds = MAX(max_video_seconds, ?3),
         buyer_clicks = buyer_clicks + ?4,
         last_event_at = ?5,
         last_event_type = ?6`
    )
      .bind(
        slug,
        event === "view" ? 1 : 0,
        event === "video_progress" ? sec : 0,
        event === "buyer_click" ? 1 : 0,
        now,
        event
      )
      .run();

    return jsonResponse({ ok: true, persisted: true });
  } catch {
    return jsonResponse({ ok: false }, 400);
  }
}

async function timingSafeEqualSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ua = new Uint8Array(ha);
  const ub = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ua.length; i += 1) {
    diff |= ua[i] ^ ub[i];
  }
  return diff === 0;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyCreemSignature(
  rawBody: string,
  signature: string,
  secret: string
): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBytes = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  const expectedHex = Array.from(new Uint8Array(sigBytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return timingSafeEqualHex(signature.toLowerCase(), expectedHex);
}

async function handleCheckout(request: Request, env: Env): Promise<Response> {
  try {
    const parsedCheckout = await readCheckoutJsonObject(request);
    if (!parsedCheckout.ok || parsedCheckout.empty) {
      return jsonResponse({ error: "Invalid checkout request" }, 400);
    }
    const body = parsedCheckout.body as {
      plan?: string;
      slug?: string;
      targetUrl?: string;
      email?: string;
      customerEmail?: string;
    };
    const plan: keyof typeof PLAN_CONFIG =
      body.plan === "blitz" || body.plan === "fixpack"
        ? "blitz"
        : body.plan === "dfy"
        ? "dfy"
        : "radar";
    const meta = PLAN_CONFIG[plan];
    const reqUrlOrigin = new URL(request.url).origin;
    const origin =
      reqUrlOrigin === "https://pulse.statementflow.win" || /^http:\/\/localhost:\d+$/i.test(reqUrlOrigin)
        ? reqUrlOrigin
        : "https://pulse.statementflow.win";
    const sessionUser = await getSessionUser(request, env);
    const resolvedEmail = (body.email || body.customerEmail || sessionUser?.email || "").trim().toLowerCase();
    const rawSlug = (body.slug || "").trim().toLowerCase();
    const isKnownStaticAudit = /^(certnudge|trieste|multiplecodex|pinpoint)$/.test(rawSlug);
    const returnPath = sessionUser
      ? `/dashboard?unlocked=1&plan=${plan}`
      : isKnownStaticAudit
        ? `/audit/${encodeURIComponent(rawSlug)}?unlocked=1&plan=${plan}`
        : `/portal?unlocked=1&plan=${plan}`;

    const creemApiKey = env.CREEM_API_KEY?.trim();
    let productId =
      plan === "blitz"
        ? env.CREEM_PRODUCT_ID_BLITZ?.trim() || env.CREEM_PRODUCT_ID_FIXPACK?.trim()
        : plan === "dfy"
        ? env.CREEM_PRODUCT_ID_DFY?.trim()
        : env.CREEM_PRODUCT_ID_RADAR?.trim();

    if (env.DB) {
      try {
        const overrideRow = await env.DB.prepare(
          `SELECT product_id FROM creem_sku_overrides WHERE app_key = 'lp' AND plan_key = ?1 LIMIT 1`
        )
          .bind(plan)
          .first<{ product_id: string }>();
        if (overrideRow?.product_id) {
          productId = overrideRow.product_id;
        }
      } catch {
        // ignore if table not initialized yet
      }
    }

    if (creemApiKey && productId) {
      const creemPayload: Record<string, unknown> = {
        product_id: productId,
        success_url: `${origin}${returnPath}`,
        request_id: `lp_${plan}_${Date.now()}`,
        metadata: {
          plan,
          slug: body.slug || "public",
          targetUrl: body.targetUrl || "",
        },
      };
      if (resolvedEmail) {
        creemPayload.customer = { email: resolvedEmail };
      }

      const creemRes = await fetch("https://api.creem.io/v1/checkouts", {
        method: "POST",
        headers: {
          "x-api-key": creemApiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(creemPayload),
      });

      if (creemRes.ok) {
        const data = (await creemRes.json()) as { checkout_url?: string };
        if (data.checkout_url) {
          await logCheckoutSessionCreated(env, request, "launchpulse", plan, Boolean(resolvedEmail));
          return jsonResponse({
            mode: "live_redirect",
            checkoutUrl: data.checkout_url,
            plan,
            amountUsd: meta.amountUsd,
          });
        }
      }
    }

    if (productId) {
      return jsonResponse({
        mode: "hosted_product_redirect",
        checkoutUrl: `https://www.creem.io/product/${productId}`,
        plan,
        amountUsd: meta.amountUsd,
      });
    }

    return jsonResponse(
      {
        error: "Live checkout is momentarily initializing. Please email hello@statementflow.win.",
      },
      503
    );
  } catch {
    return jsonResponse({ error: "Invalid checkout request" }, 400);
  }
}

/**
 * 付款成功后通过 Resend 自动发送免密 Magic Link 欢迎邮件（配置 RESEND_API_KEY 后自动生效）
 */
async function sendResendEmail(
  env: Env,
  params: { to: string; subject: string; text: string; fromLabel?: string }
): Promise<boolean> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey || !params.to) return false;
  const label = params.fromLabel || "LaunchPulse";
  const rawFrom = env.RESEND_FROM_EMAIL?.trim() || `${label} <hello@mail.statementflow.win>`;
  // 确保发信子域对齐 Resend 已完成 DKIM 认证的 mail.statementflow.win，并允许按子品牌替换发件人名称
  const normalizedAddr = rawFrom.replace(/@statementflow\.win\b/i, "@mail.statementflow.win");
  const from = params.fromLabel
    ? `${params.fromLabel} <hello@mail.statementflow.win>`
    : normalizedAddr;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        reply_to: "hello@statementflow.win",
        to: [params.to],
        subject: params.subject,
        text: params.text,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * 三系统共享 D1 邮件发信队列（email_outbox）：
 * 让同库绑定的 StatementFlow AI 与 HardCall 无需重复维护 RESEND_API_KEY，
 * 写入 email_outbox 后触发 /api/internal/flush-outbox 秒级发出，并由每日 Cron 兜底重试。
 */
async function ensureEmailOutboxTable(env: Env): Promise<void> {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS email_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_label TEXT NOT NULL DEFAULT 'StatementFlow',
        to_email TEXT NOT NULL,
        subject TEXT NOT NULL,
        body_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        sent_at TEXT NOT NULL DEFAULT ''
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS dfy_fulfillment_jobs (
        order_id TEXT PRIMARY KEY,
        customer_email TEXT NOT NULL,
        target_url TEXT NOT NULL DEFAULT '',
        slug TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued_wave1',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS show_hn_prospects (
        domain TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        target_url TEXT NOT NULL,
        hn_url TEXT NOT NULL DEFAULT '',
        hn_author TEXT NOT NULL DEFAULT '',
        founder_email TEXT NOT NULL DEFAULT '',
        aeo_score INTEGER NOT NULL DEFAULT 60,
        has_llms_txt INTEGER NOT NULL DEFAULT 0,
        leaks_summary TEXT NOT NULL DEFAULT '',
        audit_url TEXT NOT NULL DEFAULT '',
        outreach_status TEXT NOT NULL DEFAULT 'queued',
        discovered_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS checkout_intents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        work_email TEXT NOT NULL,
        target_url TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT 'blitz',
        country TEXT NOT NULL DEFAULT 'XX',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS creem_sku_overrides (
        app_key TEXT NOT NULL,
        plan_key TEXT NOT NULL,
        product_id TEXT NOT NULL,
        price_usd INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (app_key, plan_key)
      )`
    ).run();
    await env.DB.prepare(CRON_RUNS_TABLE_SQL).run();
    await env.DB.prepare(CRON_RUNS_INDEX_SQL).run();
    try {
      await env.DB.prepare(
        `ALTER TABLE customers_orders ADD COLUMN email_sent INTEGER NOT NULL DEFAULT 0`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    try {
      await env.DB.prepare(
        `ALTER TABLE show_hn_prospects ADD COLUMN buyer_threads_json TEXT NOT NULL DEFAULT '[]'`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    try {
      await env.DB.prepare(
        `ALTER TABLE customers_orders ADD COLUMN claimed_at TEXT NOT NULL DEFAULT ''`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
  } catch {
    // ignore
  }
}

/**
 * B 计划核心差异化武器：根据 Show HN 项目的标题关键词，自动从 Hacker News 实时抓取 2-3 条
 * 正在痛点求助/寻找替代方案的真实买家讨论原帖（先给创始人送真买家，碾压普通目录代投垃圾邮件）
 */
async function findRealBuyerThreadsForTitle(
  hnTitle: string,
  domain: string
): Promise<Array<{ source: string; title: string; author: string; url: string; snippet: string }>> {
  const stopWords = new Set([
    "show", "hn", "the", "and", "for", "with", "that", "this", "from", "your", "into",
    "open", "source", "free", "tool", "app", "built", "made", "simple", "fast", "new",
    "using", "without", "based", "web", "online", "platform", "service", "system", "local",
  ]);
  const tokens = hnTitle
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w))
    .slice(0, 3);
  const query = tokens.slice(0, 2).join(" ") || domain.split(".")[0];
  if (!query) return [];

  try {
    const cutoffSec = Math.floor(Date.now() / 1000) - 30 * 86400;
    const fetchHnHits = async (q: string) => {
      const r = await fetch(
        `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(
          q
        )}&tags=story&numericFilters=created_at_i%3E${cutoffSec}&hitsPerPage=10`
      );
      if (!r.ok) return [];
      const j = (await r.json()) as {
        hits?: Array<{
          objectID: string;
          author?: string;
          story_title?: string;
          title?: string;
          comment_text?: string;
        }>;
      };
      return j.hits || [];
    };
    let hits = await fetchHnHits(query);
    if (hits.length === 0) {
      const fallbackWord = tokens.find((t) => t.length >= 4);
      if (fallbackWord && fallbackWord !== query) {
        hits = await fetchHnHits(fallbackWord);
      }
    }
    const out: Array<{ source: string; title: string; author: string; url: string; snippet: string }> = [];
    const seen = new Set<string>();
    for (const hit of hits) {
      if (out.length >= 3) break;
      const st = cleanEntities(hit.story_title || hit.title || "").trim();
      const body = cleanEntities(hit.comment_text || "").trim();
      if (!st || /^\[dead\]|^show hn:|who is hiring/i.test(st)) continue;
      if (st.toLowerCase().includes(domain.toLowerCase()) || seen.has(st)) continue;
      seen.add(st);
      out.push({
        source: "Hacker News",
        title: st.slice(0, 120),
        author: `@${hit.author || "hn_user"}`,
        url: `https://news.ycombinator.com/item?id=${hit.objectID}`,
        snippet: body.slice(0, 150),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 每日自动监听最新 Show HN 首发 SaaS 项目 -> 被动扫描 /llms.txt 与 SEO 漏斗 -> 提取公开创始人联系邮箱入池
 */
async function harvestDailyShowHnLaunches(
  env: Env,
  maxProbes = 6
): Promise<{ scanned: number; withEmail: number; items: Array<{ domain: string; email: string; score: number; auditUrl: string }> }> {
  if (!env.DB) return { scanned: 0, withEmail: 0, items: [] };
  await ensureEmailOutboxTable(env);
  const items: Array<{ domain: string; email: string; score: number; auditUrl: string }> = [];
  let scanned = 0;
  let withEmail = 0;

  try {
    const cutoffSec = Math.floor(Date.now() / 1000) - 72 * 3600;
    const hnRes = await fetch(
      `https://hn.algolia.com/api/v1/search_by_date?tags=show_hn&numericFilters=created_at_i%3E${cutoffSec}&hitsPerPage=20`
    );
    if (!hnRes.ok) return { scanned: 0, withEmail: 0, items: [] };
    const hnJson = (await hnRes.json()) as {
      hits?: Array<{ objectID: string; title?: string; url?: string; author?: string }>;
    };

    const skipHosts =
      /(^|\.)(github\.com|gitlab\.com|codeberg\.org|bitbucket\.org|sourceforge\.net|youtube\.com|youtu\.be|medium\.com|substack\.com|arxiv\.org|npmjs\.com|pypi\.org|crates\.io|huggingface\.co|news\.ycombinator\.com|reddit\.com|x\.com|twitter\.com|docs\.google\.com|chromewebstore\.google\.com|addons\.mozilla\.org|apps\.apple\.com|play\.google\.com|producthunt\.com|indiehackers\.com|linkedin\.com|discord\.com|discord\.gg|wikipedia\.org|archive\.org)$/i;

    for (const hit of hnJson.hits || []) {
      if (scanned >= maxProbes) break;
      if (!hit.url) continue;
      const parsed = parseSafePublicHttpsUrl(hit.url);
      if (!parsed) continue;
      const domain = parsed.hostname.replace(/^www\./i, "").toLowerCase();
      if (skipHosts.test(domain) || domain.endsWith(".statementflow.win") || domain === "statementflow.win") {
        continue;
      }

      const exists = await env.DB.prepare(
        `SELECT domain FROM show_hn_prospects WHERE domain = ?1 LIMIT 1`
      )
        .bind(domain)
        .first<{ domain: string }>();
      if (exists) continue;

      scanned += 1;
      const origin = parsed.origin;
      const [homeRes, llmsRes, sitemapRes] = await Promise.all([
        safeGet(origin, 4500),
        safeGet(`${origin}/llms.txt`, 3500),
        safeGet(`${origin}/sitemap.xml`, 3500),
      ]);
      if (!homeRes.status) {
        // 记录不可达站点占位，防止 72 小时窗口内每天重复消耗 Cron 探测名额
        await env.DB.prepare(
          `INSERT OR IGNORE INTO show_hn_prospects (
             domain, title, target_url, hn_url, hn_author, founder_email, aeo_score, has_llms_txt, leaks_summary, audit_url, outreach_status, buyer_threads_json
           ) VALUES (?1, ?2, ?3, ?4, ?5, '', 0, 0, 'unreachable', '', 'unreachable', '[]')`
        )
          .bind(
            domain,
            cleanEntities(hit.title || domain).slice(0, 140),
            origin,
            `https://news.ycombinator.com/item?id=${hit.objectID}`,
            hit.author || ""
          )
          .run();
        continue;
      }

      const html = homeRes.text;
      let combinedContactCorpus = html;
      // 若首页未直接暴露邮箱，并行穿透 /contact 与 HN 创始人主页简介（精简掉 /privacy 请求以严控 Cron 50 次子请求预算）
      if (!/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(html)) {
        const [contactRes, hnUserRes] = await Promise.all([
          safeGet(`${origin}/contact`, 3000),
          hit.author
            ? safeGet(`https://hacker-news.firebaseio.com/v0/user/${encodeURIComponent(hit.author)}.json`, 3000)
            : Promise.resolve({ ok: false, status: 0, headers: new Headers(), text: "" }),
        ]);
        const decodedHnAbout = cleanEntities(hnUserRes.text || "");
        combinedContactCorpus = `${html}\n${contactRes.text}\n${decodedHnAbout}`;
      }
      const rawEmails: string[] =
        combinedContactCorpus.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?![0-9a-zA-Z])/g) || [];
      const cleanEmails: string[] = Array.from(
        new Set<string>(
          rawEmails
            .map((e: string) => e.toLowerCase())
            .filter(
              (e: string) =>
                !/\.(png|jpg|jpeg|gif|webp|svg|css|js|woff2?|mp4|mp3|webm|mov|mp|avi)$/i.test(e) &&
                !/^[^@]+@\d+x\./i.test(e) &&
                !/^[^@]+@\d+p\./i.test(e) &&
                !/(sentry|example\.com|yourdomain|email\.com|acme\.com|acmesaas\.com|wixpress|cloudflare|github\.com|noreply|no-reply|ycombinator\.com)/i.test(e)
            )
        )
      );
      // 优先选择与项目主域名一致的官方联系邮箱，避免误抓页面 Demo 示例里的占位邮箱
      const sameDomainEmail = cleanEmails.find(
        (e: string) => e.endsWith(`@${domain}`) || e.endsWith(`.${domain}`)
      );
      const founderEmail: string = sameDomainEmail || cleanEmails[0] || "";
      if (founderEmail) withEmail += 1;

      const hasLlms = llmsRes.ok && !/<!doctype html|<html[\s>]/i.test(llmsRes.text.slice(0, 300));
      const hasSitemap = sitemapRes.ok && /<urlset|<sitemapindex/i.test(sitemapRes.text.slice(0, 500));
      const hasJsonLd = /application\/ld\+json/i.test(html);
      const hasCsp = Boolean(homeRes.headers.get("content-security-policy") || homeRes.headers.get("x-frame-options"));

      const leakTags: string[] = [];
      let score = 96;
      if (!hasLlms) {
        leakTags.push("missing /llms.txt");
        score -= 18;
      }
      if (!hasJsonLd) {
        leakTags.push("no JSON-LD schema");
        score -= 12;
      }
      if (!hasSitemap) {
        leakTags.push("missing sitemap.xml");
        score -= 10;
      }
      if (!hasCsp) {
        leakTags.push("missing CSP/XFO headers");
        score -= 8;
      }

      const auditUrl = `https://pulse.statementflow.win/audit/live?url=${encodeURIComponent(origin)}`;
      const hnTitle = cleanEntities(hit.title || domain).replace(/^Show HN:\s*/i, "").slice(0, 140);
      const buyerThreads = await findRealBuyerThreadsForTitle(hnTitle, domain);
      await env.DB.prepare(
        `INSERT OR IGNORE INTO show_hn_prospects (
           domain, title, target_url, hn_url, hn_author, founder_email, aeo_score, has_llms_txt, leaks_summary, audit_url, buyer_threads_json
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
      )
        .bind(
          domain,
          hnTitle,
          origin,
          `https://news.ycombinator.com/item?id=${hit.objectID}`,
          hit.author || "",
          founderEmail,
          score,
          hasLlms ? 1 : 0,
          leakTags.join(", ") || "minor directory gap",
          auditUrl,
          JSON.stringify(buyerThreads)
        )
        .run();

      items.push({ domain, email: founderEmail, score, auditUrl });
    }
  } catch {
    // 单次抓取异常不影响主流程
  }

  return { scanned, withEmail, items };
}

async function flushSharedEmailOutbox(env: Env, limit = 15): Promise<number> {
  if (!env.DB || !env.RESEND_API_KEY?.trim()) return 0;
  await ensureEmailOutboxTable(env);
  const pending = await env.DB.prepare(
    `SELECT id, from_label, to_email, subject, body_text, attempts
     FROM email_outbox WHERE status = 'pending' AND attempts < 3 ORDER BY id ASC LIMIT ?1`
  )
    .bind(limit)
    .all<{
      id: number;
      from_label: string;
      to_email: string;
      subject: string;
      body_text: string;
      attempts: number;
    }>();

  let sentCount = 0;
  for (const row of pending.results || []) {
    // 原子抢占锁：将 pending 转为 sending，防止并发请求或 Cron 重叠导致同一封邮件重复发送
    const claimed = (await env.DB.prepare(
      `UPDATE email_outbox SET status = 'sending', attempts = attempts + 1 WHERE id = ?1 AND status = 'pending'`
    )
      .bind(row.id)
      .run()) as { success: boolean; meta?: { changes?: number } };
    if (claimed.meta && typeof claimed.meta.changes === "number" && claimed.meta.changes === 0) {
      continue;
    }
    const ok = await sendResendEmail(env, {
      to: row.to_email,
      subject: row.subject,
      text: row.body_text,
      fromLabel: row.from_label || "StatementFlow",
    });
    if (ok) {
      sentCount += 1;
      await env.DB.prepare(
        `UPDATE email_outbox SET status = 'sent', sent_at = datetime('now') WHERE id = ?1`
      )
        .bind(row.id)
        .run();
    } else {
      await env.DB.prepare(
        `UPDATE email_outbox SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END WHERE id = ?1`
      )
        .bind(row.id)
        .run();
    }
  }
  return sentCount;
}

/**
 * Creem 付款回调：自动写入 D1 customers_orders、签发免密 Magic Token 并触发自动欢迎邮件
 */
async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const secret = env.CREEM_WEBHOOK_SECRET?.trim();
  const signature = request.headers.get("creem-signature") || "";
  if (!secret || !signature) {
    return jsonResponse({ error: "Missing webhook signature" }, 401);
  }
  const rawBody = await request.text();
  const valid = await verifyCreemSignature(rawBody, signature, secret);
  if (!valid) {
    return jsonResponse({ error: "Invalid signature" }, 401);
  }

  if (env.DB) {
    try {
      const payload = JSON.parse(rawBody) as {
        eventType?: string;
        object?: {
          id?: string;
          product?: { id?: string } | string;
          customer?: { email?: string };
          metadata?: { plan?: string; slug?: string; targetUrl?: string };
          order?: { amount?: number };
        };
      };
      const obj = payload.object || {};
      const email = (obj.customer?.email || "").trim().toLowerCase();
      const orderId = obj.id || `ord_${Date.now()}`;
      let detectedPlan = (obj.metadata?.plan || "").toLowerCase();
      const prodId = typeof obj.product === "string" ? obj.product : obj.product?.id || "";
      if (!detectedPlan && prodId) {
        const skuRow = await env.DB.prepare(
          `SELECT plan_key FROM creem_sku_overrides WHERE app_key = 'lp' AND product_id = ?1 LIMIT 1`
        )
          .bind(prodId)
          .first<{ plan_key: string }>()
          .catch(() => null);
        if (skuRow?.plan_key) detectedPlan = skuRow.plan_key.toLowerCase();
      }
      if (!detectedPlan && obj.order?.amount) {
        if (obj.order.amount >= 20000) detectedPlan = "dfy";
        else if (obj.order.amount >= 3500) detectedPlan = "blitz";
        else detectedPlan = "radar";
      }
      const plan = detectedPlan === "dfy" ? "dfy" : detectedPlan === "blitz" || detectedPlan === "fixpack" ? "blitz" : "radar";
      const slug = obj.metadata?.slug || "";
      const targetUrl = obj.metadata?.targetUrl || "";
      const fallbackCents =
        plan === "dfy" ? 29900 : plan === "blitz" ? 3900 : 2900;
      const amountUsd = Math.round((obj.order?.amount || fallbackCents) / 100);
      const magicToken = crypto.randomUUID().replace(/-/g, "");

      if (email) {
        const evt = (payload.eventType || "").toLowerCase();
        const isRevoke = /cancel|expire|refund|dispute|revok/.test(evt);
        const isPaymentFailed = /payment_failed|failed|past_due/.test(evt);

        if (isPaymentFailed) {
          // V13：续费失败自动发送宽限期提醒邮件
          await sendResendEmail(env, {
            to: email,
            subject: "Action needed: Update payment method for LaunchPulse Buyer Radar",
            text: [
              "Hi there,",
              "",
              "Your recent renewal payment for LaunchPulse Buyer Radar Pro could not be processed.",
              "Your workspace remains active during a 3-day grace period. Please update your billing card in Creem or reply to hello@statementflow.win for help.",
              "",
              "— LaunchPulse Team",
            ].join("\n"),
          });
        } else if (isRevoke) {
          // Match only this order (and its `_acct` companion). Never revoke sibling
          // orders that merely share the same customer_email. Replays are no-ops
          // once the row already holds the target status.
          await env.DB.prepare(REVOKE_ORDERS_SQL)
            .bind(revokeStatusForEvent(evt), orderId)
            .run();
        } else {
          await ensureEmailOutboxTable(env);
          const expiresAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
          await env.DB.prepare(
            `INSERT INTO customers_orders (order_id, customer_email, slug, target_url, plan, amount_usd, status, magic_token, token_expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?8)
             ON CONFLICT(order_id) DO UPDATE SET status = 'active', token_expires_at = ?8`
          )
            .bind(orderId, email, slug, targetUrl, plan, amountUsd, magicToken, expiresAt)
            .run();

          if (slug) {
            await env.DB.prepare(
              `UPDATE leads_targets SET status = 'paid', updated_at = datetime('now') WHERE slug = ?1`
            )
              .bind(slug)
              .run();
          }

          // Manual DFY fulfillment is exclusive to the $299 Concierge plan.
          // The $39 Starter Kit is self-serve: 100+ submit URLs, Brand Copy Pack, HTTP 200 checks.
          if (plan === "dfy") {
            await env.DB.prepare(
              `INSERT INTO dfy_fulfillment_jobs (order_id, customer_email, target_url, slug, status, updated_at)
               VALUES (?1, ?2, ?3, ?4, 'queued_wave1', datetime('now'))
               ON CONFLICT(order_id) DO UPDATE SET updated_at = datetime('now')`
            )
              .bind(orderId, email, targetUrl, slug)
              .run();
          }

          // 读取库内真实持久化 magic_token（兼容客户端 /api/checkout/claim 先落库场景）并校验 email_sent 防重发
          const savedOrder = await env.DB.prepare(
            `SELECT magic_token, email_sent FROM customers_orders WHERE order_id = ?1 LIMIT 1`
          )
            .bind(orderId)
            .first<{ magic_token: string; email_sent?: number }>();

          if (!savedOrder || Number(savedOrder.email_sent || 0) === 0) {
            await env.DB.prepare(`UPDATE customers_orders SET email_sent = 1 WHERE order_id = ?1`)
              .bind(orderId)
              .run();
            const activeMagicToken = savedOrder?.magic_token || magicToken;
            const origin = new URL(request.url).origin;
            const portalLink = `${origin}/portal?token=${activeMagicToken}`;
            const isStaticSampleSlug = /^(certnudge|trieste|multiplecodex|pinpoint)$/i.test(slug);
            const warRoomLink = isStaticSampleSlug
              ? `${origin}/audit/${encodeURIComponent(slug)}?token=${activeMagicToken}`
              : portalLink;

            const planDisplayName =
              plan === "dfy"
                ? "Done-For-You Concierge ($299)"
                : plan === "blitz"
                ? "100+ SaaS Directory Starter Kit ($39)"
                : "Growth Command & Buyer Radar Pro ($29/mo)";

            await sendResendEmail(env, {
              to: email,
              subject: `Your LaunchPulse ${planDisplayName} is unlocked`,
              text: [
                "Welcome to LaunchPulse!",
                "",
                "Your payment is confirmed and your workspace is unlocked immediately (no password needed).",
                "",
                `• Customer Portal (workspace, Brand Copy Pack, HTTP 200 checks & Buyer Feed): ${portalLink}`,
                slug ? `• Unlocked War-Room Report: ${warRoomLink}` : "",
                plan === "dfy"
                  ? "• Done-For-You Concierge Queued: Please verify your Brand Launch Kit in the console; Wave 1 starts within 24 hours. This plan covers manual submission to 70+ free high-DR directories plus a ready pack for 30+ gated sites."
                  : plan === "blitz"
                  ? "• 100+ Directory Starter Kit unlocked: all direct Submit URLs, the Brand Copy Pack, Wave 1 pacing, and automated HTTP 200 verification are ready in your workspace. Manual Done-For-You submissions are included only with the $299 Concierge plan."
                  : "",
                "",
                "Need anything? Simply reply to this email (hello@statementflow.win).",
                "",
                "— LaunchPulse Team",
              ]
                .filter(Boolean)
                .join("\n"),
            });

            // 实时向创始人主邮箱发送新订单入账与履约提醒
            await sendResendEmail(env, {
              to: "hello@statementflow.win",
              subject: `💰 [LaunchPulse Paid] $${amountUsd} (${plan.toUpperCase()}) from ${email}`,
              text: [
                `New Paid Order on LaunchPulse!`,
                `- Order ID: ${orderId}`,
                `- Customer: ${email}`,
                `- Plan: ${planDisplayName} ($${amountUsd})`,
                `- Target URL: ${targetUrl || slug || "N/A"}`,
                `- Auto-Unlock Status: Active & Magic Link Sent`,
                plan === "dfy"
                  ? `- Action: Added to /api/admin/dfy-queue (queued_wave1 · Concierge manual submissions).`
                  : plan === "blitz"
                  ? `- Action: Self-serve $39 Starter Kit unlocked (100+ URLs, copy pack, HTTP 200 checks). No manual DFY queue.`
                  : `- Action: 100% Self-Serve Automated Radar.`,
              ].join("\n"),
            });
          }
        }
      }
    } catch {
      // 防止非订单类 webhook 报错重发
    }
  }

  return jsonResponse({ received: true });
}

/**
 * 免密客户工作台查询（严格防撞库：凭 Magic Token 直接解锁；仅输邮箱则只发送 Magic Link 到本人收件箱，绝不直接泄露订单内容）
 */
async function handlePortalLookup(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ found: false, orders: [] });
  try {
    const body = (await request.json()) as { email?: string; token?: string; slug?: string };
    const token = (body.token || "").trim();
    const email = (body.email || "").trim().toLowerCase();

    if (token) {
      const order = await env.DB.prepare(
        `SELECT order_id, customer_email, slug, target_url, plan, amount_usd, status, token_expires_at, created_at
         FROM customers_orders WHERE magic_token = ?1 AND status = 'active' LIMIT 1`
      )
        .bind(token)
        .first<{ customer_email: string; token_expires_at?: string }>();

      const isExpired =
        Boolean(order?.token_expires_at) &&
        new Date(order!.token_expires_at!).getTime() < Date.now();

      if (!order || isExpired) {
        return jsonResponse({
          found: false,
          message: "Invalid or expired Magic Token. Enter your checkout email to receive a fresh 30-day login link.",
        });
      }

      const [deliveries, directories] = await Promise.all([
        env.DB.prepare(
          `SELECT lead_id, source, community, title, excerpt, url, reply_draft, lead_status, delivered_at
           FROM radar_deliveries WHERE customer_email = ?1 ORDER BY id DESC LIMIT 30`
        )
          .bind(order.customer_email)
          .all(),
        env.DB.prepare(
          `SELECT directory_id, directory_name, directory_url, dr, category, status, live_backlink_url, updated_at
           FROM directory_submissions WHERE customer_email = ?1 ORDER BY dr DESC`
        )
          .bind(order.customer_email)
          .all(),
      ]);

      return jsonResponse({
        found: true,
        order,
        deliveries: deliveries.results || [],
        directories: directories.results || [],
      });
    }

    if (email && email.includes("@")) {
      const order = await env.DB.prepare(
        `SELECT magic_token, slug, plan FROM customers_orders WHERE customer_email = ?1 AND status = 'active' ORDER BY id DESC LIMIT 1`
      )
        .bind(email)
        .first<{ magic_token: string; slug: string; plan: string }>();

      if (order) {
        // V08：每次重发 Magic Link 自动轮换新 Token 并续期 30 天
        const rotatedToken = crypto.randomUUID().replace(/-/g, "");
        const newExpiry = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
        await env.DB.prepare(
          `UPDATE customers_orders SET magic_token = ?1, token_expires_at = ?2 WHERE customer_email = ?3 AND status = 'active'`
        )
          .bind(rotatedToken, newExpiry, email)
          .run();

        const origin = new URL(request.url).origin;
        const candidateSlug = (body.slug || order.slug || "").trim();
        const isStaticSampleSlug = /^(certnudge|trieste|multiplecodex|pinpoint)$/i.test(candidateSlug);
        const targetLink = isStaticSampleSlug
          ? `${origin}/audit/${encodeURIComponent(candidateSlug)}?token=${rotatedToken}`
          : `${origin}/portal?token=${rotatedToken}`;
        await sendResendEmail(env, {
          to: email,
          subject: "Your LaunchPulse Magic Login Link (Valid 30 Days)",
          text: `Click below to securely unlock your LaunchPulse workspace:\n\n${targetLink}\n\n— LaunchPulse`,
        });
      }

      // 防邮箱枚举攻击：无论邮箱是否存在，均返回统一中性提示
      return jsonResponse({
        found: false,
        magicLinkSent: true,
        message:
          "If an active paid order exists for this email, we just sent a private Magic Login Link to your inbox.",
      });
    }

    return jsonResponse({ found: false, message: "Please provide a valid email or Magic Token." }, 400);
  } catch {
    return jsonResponse({ error: "Invalid portal lookup" }, 400);
  }
}

/**
 * V2 密码学安全哈希与会话工具（Web Crypto PBKDF2-SHA256 + HttpOnly Session Cookie）
 */
function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPassword(password: string, saltHex?: string): Promise<{ hash: string; salt: string }> {
  const saltBytes = saltHex
    ? new Uint8Array((saltHex.match(/.{1,2}/g) || []).map((b) => parseInt(b, 16)))
    : crypto.getRandomValues(new Uint8Array(16));
  const salt = bytesToHex(saltBytes);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltBytes, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return { hash: bytesToHex(bits), salt };
}

function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get("cookie") || "";
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function makeSessionCookie(token: string, maxAgeSec = 30 * 86400): string {
  return `lp_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

function clearSessionCookie(): string {
  return `lp_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

async function getSessionUser(
  request: Request,
  env: Env
): Promise<{ id: number; email: string; name: string; role: string } | null> {
  if (!env.DB) return null;
  const cookies = parseCookies(request);
  const token = (cookies.lp_session || "").trim();
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, s.expires_at
     FROM sessions s JOIN users u ON s.user_id = u.id
     WHERE s.token = ?1 LIMIT 1`
  )
    .bind(token)
    .first<{ id: number; email: string; name: string; role: string; expires_at: string }>();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare(`DELETE FROM sessions WHERE token = ?1`).bind(token).run();
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

function randomShortCode(prefix = ""): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let rand = "";
  for (const b of bytes) rand += chars[b % chars.length];
  const cleanPrefix = prefix.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6);
  return cleanPrefix ? `${cleanPrefix}-${rand}` : rand;
}

async function handleAuthRegister(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  try {
    const body = (await request.json()) as { email?: string; password?: string; name?: string };
    const email = (body.email || "").trim().toLowerCase();
    const password = body.password || "";
    const name = (body.name || "").trim().slice(0, 60) || email.split("@")[0];
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return jsonResponse({ error: "Please enter a valid email address." }, 400);
    }
    if (password.length < 6) {
      return jsonResponse({ error: "Password must be at least 6 characters." }, 400);
    }
    const existing = await env.DB.prepare(`SELECT id FROM users WHERE email = ?1 LIMIT 1`)
      .bind(email)
      .first();
    if (existing) {
      return jsonResponse({ error: "An account with this email already exists. Please log in." }, 409);
    }
    const { hash, salt } = await hashPassword(password);
    await env.DB.prepare(
      `INSERT INTO users (email, name, password_hash, password_salt, role) VALUES (?1, ?2, ?3, ?4, 'customer')`
    )
      .bind(email, name, hash, salt)
      .run();
    const user = await env.DB.prepare(`SELECT id, email, name, role FROM users WHERE email = ?1 LIMIT 1`)
      .bind(email)
      .first<{ id: number; email: string; name: string; role: string }>();
    if (!user) return jsonResponse({ error: "Account creation failed." }, 500);

    const sessionToken = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
    const expiresAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    await env.DB.prepare(
      `INSERT INTO sessions (token, user_id, email, expires_at) VALUES (?1, ?2, ?3, ?4)`
    )
      .bind(sessionToken, user.id, user.email, expiresAt)
      .run();

    return new Response(JSON.stringify({ ok: true, user }), {
      status: 201,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": makeSessionCookie(sessionToken),
        ...SECURITY_HEADERS,
      },
    });
  } catch {
    return jsonResponse({ error: "Invalid registration payload." }, 400);
  }
}

async function handleAuthLogin(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  try {
    const body = (await request.json()) as { email?: string; password?: string };
    const email = (body.email || "").trim().toLowerCase();
    const password = body.password || "";
    if (!email || !password) {
      return jsonResponse({ error: "Email and password are required." }, 400);
    }
    const user = await env.DB.prepare(
      `SELECT id, email, name, role, password_hash, password_salt FROM users WHERE email = ?1 LIMIT 1`
    )
      .bind(email)
      .first<{
        id: number;
        email: string;
        name: string;
        role: string;
        password_hash: string;
        password_salt: string;
      }>();
    if (!user) {
      return jsonResponse({ error: "Invalid email or password." }, 401);
    }
    const { hash } = await hashPassword(password, user.password_salt);
    if (!timingSafeEqualHex(hash, user.password_hash)) {
      return jsonResponse({ error: "Invalid email or password." }, 401);
    }
    const sessionToken = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
    const expiresAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    await env.DB.prepare(
      `INSERT INTO sessions (token, user_id, email, expires_at) VALUES (?1, ?2, ?3, ?4)`
    )
      .bind(sessionToken, user.id, user.email, expiresAt)
      .run();

    return new Response(
      JSON.stringify({ ok: true, user: { id: user.id, email: user.email, name: user.name, role: user.role } }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Set-Cookie": makeSessionCookie(sessionToken),
          ...SECURITY_HEADERS,
        },
      }
    );
  } catch {
    return jsonResponse({ error: "Invalid login payload." }, 400);
  }
}

async function handleAuthLogout(request: Request, env: Env): Promise<Response> {
  if (env.DB) {
    const cookies = parseCookies(request);
    if (cookies.lp_session) {
      await env.DB.prepare(`DELETE FROM sessions WHERE token = ?1`).bind(cookies.lp_session).run();
    }
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": clearSessionCookie(),
      ...SECURITY_HEADERS,
    },
  });
}

async function handleDashboardOverview(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ error: "Unauthorized" }, 401);

  const [
    ordersRes,
    campaignsRes,
    linksRes,
    dirsRes,
    deliveriesRes,
    clicksDailyRes,
    convDailyRes,
    countryRes,
    deviceRes,
    recentClicksRes,
    convRevenueRes,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT order_id, slug, target_url, plan, amount_usd, status, created_at FROM customers_orders WHERE customer_email = ?1 ORDER BY id DESC`
    )
      .bind(user.email)
      .all(),
    env.DB.prepare(
      `SELECT id, slug, product_name, target_url, tagline, competitors, status, created_at, updated_at FROM campaigns WHERE user_email = ?1 ORDER BY id DESC`
    )
      .bind(user.email)
      .all(),
    env.DB.prepare(
      `SELECT code, campaign_id, channel, label, destination_url, clicks_count, conversions_count, created_at FROM tracking_links WHERE user_email = ?1 ORDER BY clicks_count DESC, created_at DESC`
    )
      .bind(user.email)
      .all<{
        code: string;
        campaign_id: number;
        channel: string;
        label: string;
        destination_url: string;
        clicks_count: number;
        conversions_count: number;
        created_at: string;
      }>(),
    env.DB.prepare(
      `SELECT directory_id, directory_name, directory_url, dr, category, status, live_backlink_url, updated_at FROM directory_submissions WHERE customer_email = ?1 ORDER BY dr DESC`
    )
      .bind(user.email)
      .all<{ status: string }>(),
    env.DB.prepare(
      `SELECT lead_id, source, community, title, excerpt, url, reply_draft, lead_status, delivered_at FROM radar_deliveries WHERE customer_email = ?1 ORDER BY id DESC LIMIT 30`
    )
      .bind(user.email)
      .all(),
    env.DB.prepare(
      `SELECT substr(clicked_at, 1, 10) as day, COUNT(*) as cnt FROM link_clicks WHERE user_email = ?1 AND clicked_at >= datetime('now', '-30 days') GROUP BY day ORDER BY day ASC`
    )
      .bind(user.email)
      .all<{ day: string; cnt: number }>(),
    env.DB.prepare(
      `SELECT substr(created_at, 1, 10) as day, COUNT(*) as cnt FROM conversions WHERE user_email = ?1 AND created_at >= datetime('now', '-30 days') GROUP BY day ORDER BY day ASC`
    )
      .bind(user.email)
      .all<{ day: string; cnt: number }>(),
    env.DB.prepare(
      `SELECT country, COUNT(*) as clicks FROM link_clicks WHERE user_email = ?1 GROUP BY country ORDER BY clicks DESC LIMIT 8`
    )
      .bind(user.email)
      .all<{ country: string; clicks: number }>(),
    env.DB.prepare(
      `SELECT device, COUNT(*) as clicks FROM link_clicks WHERE user_email = ?1 GROUP BY device ORDER BY clicks DESC`
    )
      .bind(user.email)
      .all<{ device: string; clicks: number }>(),
    env.DB.prepare(
      `SELECT code, channel, country, device, referer, clicked_at FROM link_clicks WHERE user_email = ?1 ORDER BY id DESC LIMIT 12`
    )
      .bind(user.email)
      .all<{ code: string; channel: string; country: string; device: string; referer: string; clicked_at: string }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(value_usd), 0) as rev FROM conversions WHERE user_email = ?1`
    )
      .bind(user.email)
      .first<{ rev: number }>(),
  ]);

  const links = linksRes.results || [];
  const dirs = dirsRes.results || [];
  const totalClicks = links.reduce((sum, l) => sum + Number(l.clicks_count || 0), 0);
  const totalConversions = links.reduce((sum, l) => sum + Number(l.conversions_count || 0), 0);
  const conversionRate = totalClicks > 0 ? Number(((totalConversions / totalClicks) * 100).toFixed(2)) : 0;
  const attributedRevenueUsd = Number(convRevenueRes?.rev || 0);

  // 构建近 30 天连续日期序列，支持前端自由切换 7D / 14D / 30D 视图
  const clickMap = new Map((clicksDailyRes.results || []).map((r) => [r.day, Number(r.cnt)]));
  const convMap = new Map((convDailyRes.results || []).map((r) => [r.day, Number(r.cnt)]));
  const dailySeries: Array<{ date: string; clicks: number; conversions: number }> = [];
  for (let i = 29; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400 * 1000).toISOString().slice(0, 10);
    dailySeries.push({ date: d, clicks: clickMap.get(d) || 0, conversions: convMap.get(d) || 0 });
  }

  const channelMap = new Map<string, { clicks: number; conversions: number }>();
  for (const l of links) {
    const cur = channelMap.get(l.channel) || { clicks: 0, conversions: 0 };
    cur.clicks += Number(l.clicks_count || 0);
    cur.conversions += Number(l.conversions_count || 0);
    channelMap.set(l.channel, cur);
  }
  const channelBreakdown = Array.from(channelMap.entries()).map(([channel, v]) => ({
    channel,
    clicks: v.clicks,
    conversions: v.conversions,
    cvr: v.clicks > 0 ? Number(((v.conversions / v.clicks) * 100).toFixed(2)) : 0,
  }));

  return jsonResponse({
    user,
    orders: ordersRes.results || [],
    campaigns: campaignsRes.results || [],
    links,
    directories: dirs,
    deliveries: deliveriesRes.results || [],
    stats: {
      totalClicks,
      totalConversions,
      conversionRate,
      attributedRevenueUsd,
      directoriesLive: dirs.filter((d) => d.status === "live").length,
      directoriesSubmitted: dirs.filter((d) => d.status === "submitted" || d.status === "live").length,
      dailySeries,
      channelBreakdown,
      countryBreakdown: countryRes.results || [],
      deviceBreakdown: deviceRes.results || [],
      recentClicks: recentClicksRes.results || [],
    },
  });
}

async function handleDashboardSaveCampaign(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ error: "Unauthorized" }, 401);

  try {
    const body = (await request.json()) as {
      campaignId?: number;
      productName?: string;
      targetUrl?: string;
      tagline?: string;
      competitors?: string;
      status?: "active" | "paused";
    };
    const target = parseSafePublicHttpsUrl(body.targetUrl || "");
    if (!target) {
      return jsonResponse({ error: "Please enter a valid public HTTPS website URL." }, 400);
    }
    const productName = (body.productName || "").trim().slice(0, 80) || target.hostname.replace(/^www\./, "");
    const tagline = (body.tagline || "").trim().slice(0, 200);
    const competitors = (body.competitors || "").trim().slice(0, 160);
    const status = body.status === "paused" ? "paused" : "active";

    // 若携带 campaignId，则直接按 ID 更新已有项目（支持编辑名称、网址、简介、竞品与状态）
    const editId = Number(body.campaignId || 0);
    if (editId > 0) {
      const own = await env.DB.prepare(`SELECT id, slug FROM campaigns WHERE id = ?1 AND user_email = ?2 LIMIT 1`)
        .bind(editId, user.email)
        .first<{ id: number; slug: string }>();
      if (!own) return jsonResponse({ error: "Campaign not found" }, 404);
      await env.DB.prepare(
        `UPDATE campaigns
         SET product_name = ?1, target_url = ?2, tagline = ?3, competitors = ?4, status = ?5, updated_at = datetime('now')
         WHERE id = ?6 AND user_email = ?7`
      )
        .bind(productName, target.origin, tagline, competitors, status, editId, user.email)
        .run();
      return jsonResponse({
        ok: true,
        campaign: { id: editId, slug: own.slug, product_name: productName, target_url: target.origin, tagline, competitors, status },
      });
    }

    // 使用完整规范化域名生成 slug，彻底避免 app.foo.com 与 app.bar.com 冲突静默覆盖
    const slug = campaignSlug(target);

    await env.DB.prepare(
      `INSERT INTO campaigns (user_email, slug, product_name, target_url, tagline, competitors, status, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))
       ON CONFLICT(user_email, slug) DO UPDATE SET
         product_name = ?3, target_url = ?4, tagline = ?5, competitors = ?6, status = ?7, updated_at = datetime('now')`
    )
      .bind(user.email, slug, productName, target.origin, tagline, competitors, status)
      .run();

    const campaign = await env.DB.prepare(
      `SELECT id, slug, product_name, target_url FROM campaigns WHERE user_email = ?1 AND slug = ?2 LIMIT 1`
    )
      .bind(user.email, slug)
      .first<{ id: number; slug: string; product_name: string; target_url: string }>();

    if (campaign) {
      // 自动为新项目签发 3 条即插即用的归因追踪短链（目录外链 / 社区回复 / SEO 竞品页）
      const existingLinks = await env.DB.prepare(
        `SELECT COUNT(*) as cnt FROM tracking_links WHERE campaign_id = ?1`
      )
        .bind(campaign.id)
        .first<{ cnt: number }>();

      if (!existingLinks || Number(existingLinks.cnt) === 0) {
        const defaults = [
          { channel: "directory", label: "100+ Directory Distribution" },
          { channel: "community", label: "HN / Reddit Buyer Replies" },
          { channel: "seo", label: "Competitor /vs/ & /llms.txt" },
        ];
        for (const d of defaults) {
          const code = randomShortCode(`${slug.replace(/-/g, "").slice(0, 4)}${d.channel[0]}`);
          await env.DB.prepare(
            `INSERT OR IGNORE INTO tracking_links (code, campaign_id, user_email, channel, label, destination_url)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
          )
            .bind(code, campaign.id, user.email, d.channel, d.label, campaign.target_url)
            .run();
        }
      }
    }

    return jsonResponse({ ok: true, campaign });
  } catch {
    return jsonResponse({ error: "Invalid campaign payload." }, 400);
  }
}

async function handleDashboardDeleteCampaign(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ error: "Unauthorized" }, 401);

  try {
    const body = (await request.json()) as { campaignId?: number };
    const campaignId = Number(body.campaignId || 0);
    if (!campaignId) return jsonResponse({ error: "Missing campaignId" }, 400);

    const own = await env.DB.prepare(`SELECT id FROM campaigns WHERE id = ?1 AND user_email = ?2 LIMIT 1`)
      .bind(campaignId, user.email)
      .first();
    if (!own) return jsonResponse({ error: "Campaign not found" }, 404);

    await Promise.all([
      env.DB.prepare(`DELETE FROM brand_kits WHERE campaign_id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM radar_monitors WHERE campaign_id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM radar_leads WHERE campaign_id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM link_clicks WHERE campaign_id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM conversions WHERE campaign_id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM tracking_links WHERE campaign_id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM public_reports WHERE campaign_id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM directory_health_checks WHERE campaign_id = ?1 AND customer_email = ?2`).bind(campaignId, user.email).run(),
      env.DB.prepare(`DELETE FROM campaigns WHERE id = ?1 AND user_email = ?2`).bind(campaignId, user.email).run(),
    ]);

    return jsonResponse({ ok: true, deletedId: campaignId });
  } catch {
    return jsonResponse({ error: "Unable to delete campaign." }, 400);
  }
}

async function handleDashboardCreateLink(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ error: "Unauthorized" }, 401);

  try {
    const body = (await request.json()) as {
      campaignId?: number;
      channel?: string;
      label?: string;
      destinationUrl?: string;
    };
    const campaignId = Number(body.campaignId || 0);
    if (!Number.isSafeInteger(campaignId) || campaignId <= 0 || !isChannel(body.channel)) {
      return jsonResponse({ error: "Select a project and a valid channel." }, 400);
    }
    const camp = await env.DB.prepare(`SELECT target_url FROM campaigns WHERE id = ?1 AND user_email = ?2 LIMIT 1`)
      .bind(campaignId, user.email)
      .first<{ target_url: string }>();
    if (!camp) return jsonResponse({ error: "Campaign not found" }, 404);
    const target = parseLandingPage(body.destinationUrl?.trim() || camp.target_url);
    if (!target || target.origin !== new URL(camp.target_url).origin) {
      return jsonResponse({ error: "Use an HTTPS landing page on this project's origin." }, 400);
    }
    const channel = body.channel;
    const label = (body.label || "Custom Campaign Link").trim().slice(0, 80);
    const code = randomShortCode(channel.slice(0, 3));
    await env.DB.prepare(
      `INSERT INTO tracking_links (code, campaign_id, user_email, channel, label, destination_url)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
    )
      .bind(code, campaignId, user.email, channel, label, target.toString())
      .run();
    return jsonResponse({ ok: true, code, destinationUrl: target.toString() });
  } catch {
    return jsonResponse({ error: "Unable to create link." }, 400);
  }
}

async function handleDashboardDeleteLink(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
  try {
    const body = (await request.json()) as { code?: string };
    const code = String(body.code || "").trim().slice(0, 32);
    if (!code) return jsonResponse({ error: "Missing link code" }, 400);
    await env.DB.prepare(`DELETE FROM tracking_links WHERE code = ?1 AND user_email = ?2`).bind(code, user.email).run();
    return jsonResponse({ ok: true, code });
  } catch {
    return jsonResponse({ error: "Unable to delete link." }, 400);
  }
}

/**
 * 边缘追踪短链跳转（/r/:code）：复刻 Dub 架构，毫秒级 302 跳转 + 写入 D1 点击明细与 UTM 归因
 */
async function handleShortLinkRedirect(code: string, request: Request, env: Env): Promise<Response> {
  if (!env.DB) return new Response("Not Found", { status: 404 });
  const cleanCode = code.toLowerCase().replace(/[^a-z0-9-_]/g, "").slice(0, 32);
  if (!cleanCode) return new Response("Not Found", { status: 404 });

  const link = await env.DB.prepare(
    `SELECT code, campaign_id, user_email, channel, destination_url FROM tracking_links WHERE code = ?1 LIMIT 1`
  )
    .bind(cleanCode)
    .first<{
      code: string;
      campaign_id: number;
      user_email: string;
      channel: string;
      destination_url: string;
    }>();

  if (!link) return new Response("Tracking link not found", { status: 404 });

  const ua = request.headers.get("user-agent") || "";
  const device = /mobile|android|iphone|ipad/i.test(ua) ? "mobile" : "desktop";
  const reqRefParam = (new URL(request.url).searchParams.get("ref") || "").replace(/[^a-zA-Z0-9-_]/g, "").slice(0, 48);
  // Store the referring origin only, never a source path or query string.
  let referer = reqRefParam ? `dir:${reqRefParam}` : "";
  try {
    const source = new URL(request.headers.get("referer") || "");
    if (source.protocol === "https:" || source.protocol === "http:") referer = source.origin.slice(0, 200);
  } catch { /* no usable referrer */ }
  const cfCountry = ((request as Request & { cf?: { country?: string } }).cf?.country || "UN").slice(0, 8);

  const dest = channelUrl(link.destination_url, link.channel, reqRefParam, link.code);
  if (!dest) return new Response("Invalid destination", { status: 404 });

  // 仅对真实 GET 访问计入点击，避免 HEAD 探测虚增点击数
  if (request.method === "GET") {
    try {
      await Promise.all([
        env.DB.prepare(`UPDATE tracking_links SET clicks_count = clicks_count + 1 WHERE code = ?1`)
          .bind(link.code)
          .run(),
        env.DB.prepare(
          `INSERT INTO link_clicks (code, campaign_id, user_email, channel, country, referer, device)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
        )
          .bind(link.code, link.campaign_id, link.user_email, link.channel, cfCountry, referer, device)
          .run(),
      ]);
    } catch {
      // ignore
    }
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: dest,
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
    },
  });
}

/**
 * 客户网站 1 行转化追踪脚本（/api/pixel.js）与转化回传（POST /api/pixel）
 */
function handlePixelScript(): Response {
  const js = `(function(){try{var p=new URLSearchParams(location.search);var r=p.get("lp_ref");if(r)localStorage.setItem("lp_ref",JSON.stringify({c:r,t:Date.now()}));window.lpConvert=function(ev,val){try{var raw=localStorage.getItem("lp_ref")||"";var c=raw;var ts=Date.now();if(raw.charAt(0)==="{"){var j=JSON.parse(raw);c=j.c||"";ts=j.t||0;}if(!c||Date.now()-ts>2592e6)return;var lockKey="lp_conv_lock_"+c+"_"+(ev||"signup");if(sessionStorage.getItem(lockKey))return;sessionStorage.setItem(lockKey,"1");if(ev==="purchase")localStorage.removeItem("lp_ref");fetch("https://pulse.statementflow.win/api/pixel",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:c,event:ev||"signup",valueUsd:Number(val||0)}),keepalive:true}).catch(function(){});}catch(e){}};}catch(e){}})();`;
  return new Response(js, {
    status: 200,
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

const pixelDedupWindow = new Map<string, number>();

async function handlePixelConversion(request: Request, env: Env): Promise<Response> {
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (!checkRateLimit(request, 20)) {
    return new Response(JSON.stringify({ ok: false, error: "Too many pixel events" }), {
      status: 429,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false }), { status: 500, headers: corsHeaders });
  try {
    const body = (await request.json()) as { code?: string; event?: string; valueUsd?: number; test?: boolean };
    const code = (body.code || "").toLowerCase().replace(/[^a-z0-9-_]/g, "").slice(0, 32);
    if (!code) {
      return new Response(JSON.stringify({ ok: false, error: "Missing tracking code" }), {
        status: 400,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }
    const link = await env.DB.prepare(
      `SELECT code, campaign_id, user_email, destination_url FROM tracking_links WHERE code = ?1 LIMIT 1`
    )
      .bind(code)
      .first<{ code: string; campaign_id: number; user_email: string; destination_url: string }>();
    if (!link) {
      return new Response(JSON.stringify({ ok: false, error: "Unknown code" }), {
        status: 404,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }

    // 域名同源校验：仅允许来自该短链绑定目标站（含子域名）或 LaunchPulse 控制台的调用，彻底封堵外部脚本伪造百万美元战报
    const callerHeader = request.headers.get("origin") || request.headers.get("referer") || "";
    let callerHost = "";
    let expectedRootHost = "";
    try {
      if (callerHeader) callerHost = new URL(callerHeader).hostname.replace(/^www\./i, "").toLowerCase();
      if (link.destination_url) expectedRootHost = new URL(link.destination_url).hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      // ignore
    }
    const isSelfConsole = callerHost === "pulse.statementflow.win" || callerHost === "localhost";
    const isAuthorizedTarget =
      Boolean(callerHost && expectedRootHost) &&
      (callerHost === expectedRootHost || callerHost.endsWith(`.${expectedRootHost}`));
    if (!isAuthorizedTarget && !isSelfConsole) {
      return new Response(JSON.stringify({ ok: false, error: "Origin mismatch for tracking link target domain" }), {
        status: 403,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }

    // A console ping validates the code and origin only. Never write or deduplicate a real event.
    if (body.test === true) {
      return new Response(JSON.stringify({ ok: true, test: true }), {
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }
    const ev = body.event === "purchase" ? "purchase" : "signup";
    // 控制台自测按钮不计入美元收入，真实目标站单笔回传上限 $5,000 防异常溢出
    const val = isSelfConsole && !isAuthorizedTarget
      ? 0
      : Math.max(0, Math.min(5000, Number(body.valueUsd || 0)));

    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const dedupKey = `${ip}:${code}:${ev}`;
    const prevTs = pixelDedupWindow.get(dedupKey) || 0;
    if (Date.now() - prevTs < 5 * 60_000) {
      return new Response(JSON.stringify({ ok: true, deduplicated: true, code: link.code, event: ev }), {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }
    pixelDedupWindow.set(dedupKey, Date.now());

    await Promise.all([
      env.DB.prepare(`UPDATE tracking_links SET conversions_count = conversions_count + 1 WHERE code = ?1`)
        .bind(link.code)
        .run(),
      env.DB.prepare(
        `INSERT INTO conversions (campaign_id, user_email, code, event_type, value_usd) VALUES (?1, ?2, ?3, ?4, ?5)`
      )
        .bind(link.campaign_id, link.user_email, link.code, ev, val)
        .run(),
    ]);
    return new Response(JSON.stringify({ ok: true, code: link.code, event: ev }), {
      status: 200,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  } catch {
    return new Response(JSON.stringify({ ok: false }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }
}

/**
 * V3 服务端 HttpOnly Admin 会话鉴权（兼容 CLI 的 x-admin-key 与网页端的 HttpOnly lp_admin Cookie）
 */
async function signAdminCookieValue(secret: string, expMs: number): Promise<string> {
  const payload = `admin:${expMs}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${expMs}.${bytesToHex(sig)}`;
}

async function isAdminAuthorized(request: Request, env: Env): Promise<boolean> {
  const adminKey = env.ADMIN_API_KEY?.trim();
  if (!adminKey) return false;
  // 1. CLI / 自动化脚本头鉴权（SHA-256 恒定时间比对，彻底消除密钥长度时序侧信道）
  const headerKey = (request.headers.get("x-admin-key") || "").trim();
  if (headerKey && (await timingSafeEqualSecret(headerKey, adminKey))) return true;
  // 2. 网页端 HttpOnly 签名 Cookie 鉴权（绝不将密钥明文存前端 storage）
  const cookies = parseCookies(request);
  const raw = cookies.lp_admin || "";
  const dot = raw.indexOf(".");
  if (dot <= 0) return false;
  const expMs = Number(raw.slice(0, dot));
  const sigHex = raw.slice(dot + 1);
  if (!Number.isFinite(expMs) || expMs < Date.now()) return false;
  const expected = await signAdminCookieValue(adminKey, expMs);
  return timingSafeEqualHex(`${expMs}.${sigHex}`, expected);
}

async function handleAdminLogin(request: Request, env: Env): Promise<Response> {
  const adminKey = env.ADMIN_API_KEY?.trim();
  if (!adminKey) return jsonResponse({ error: "Admin auth unavailable" }, 503);
  try {
    const body = (await request.json()) as { key?: string };
    const provided = (body.key || "").trim();
    if (!provided || !(await timingSafeEqualSecret(provided, adminKey))) {
      return jsonResponse({ error: "Invalid administrator key." }, 401);
    }
    const expMs = Date.now() + 7 * 86400 * 1000;
    const cookieVal = await signAdminCookieValue(adminKey, expMs);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": `lp_admin=${encodeURIComponent(cookieVal)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${7 * 86400}`,
        ...SECURITY_HEADERS,
      },
    });
  } catch {
    return jsonResponse({ error: "Invalid login payload" }, 400);
  }
}

function handleAdminLogout(): Response {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": "lp_admin=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
      ...SECURITY_HEADERS,
    },
  });
}

/**
 * V3 免密 Magic Token 无缝换取标准 /dashboard 会话（彻底消灭 /portal 与 /dashboard 双轨割裂）
 */
async function handleMagicExchange(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  try {
    const body = (await request.json()) as { token?: string };
    const token = (body.token || "").trim();
    if (!token) return jsonResponse({ error: "Missing Magic Token" }, 400);

    const order = await env.DB.prepare(
      `SELECT order_id, customer_email, slug, target_url, plan, token_expires_at
       FROM customers_orders WHERE magic_token = ?1 AND status = 'active' LIMIT 1`
    )
      .bind(token)
      .first<{
        order_id: string;
        customer_email: string;
        slug: string;
        target_url: string;
        plan: string;
        token_expires_at?: string;
      }>();

    const isExpired =
      Boolean(order?.token_expires_at) && new Date(order!.token_expires_at!).getTime() < Date.now();
    if (!order || isExpired) {
      return jsonResponse(
        { error: "Invalid or expired Magic Link. Enter your checkout email to request a new one." },
        401
      );
    }

    const email = order.customer_email.toLowerCase().trim();
    let user = await env.DB.prepare(`SELECT id, email, name, role FROM users WHERE email = ?1 LIMIT 1`)
      .bind(email)
      .first<{ id: number; email: string; name: string; role: string }>();

    if (!user) {
      const randPass = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
      const { hash, salt } = await hashPassword(randPass);
      const displayName = email.split("@")[0];
      await env.DB.prepare(
        `INSERT OR IGNORE INTO users (email, name, password_hash, password_salt, role) VALUES (?1, ?2, ?3, ?4, 'customer')`
      )
        .bind(email, displayName, hash, salt)
        .run();
      user = await env.DB.prepare(`SELECT id, email, name, role FROM users WHERE email = ?1 LIMIT 1`)
        .bind(email)
        .first<{ id: number; email: string; name: string; role: string }>();
    }
    if (!user) return jsonResponse({ error: "Unable to initialize workspace account." }, 500);

    // 若订单自带 target_url / slug 且用户尚未建项目，自动建档并生成 3 条追踪短链
    if (order.target_url) {
      const parsed = parseSafePublicHttpsUrl(order.target_url);
      if (parsed) {
        const slug =
          (order.slug || parsed.hostname.replace(/^www\./, "").split(".")[0])
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, "") || "project";
        const productName = parsed.hostname.replace(/^www\./, "");
        await env.DB.prepare(
          `INSERT OR IGNORE INTO campaigns (user_email, slug, product_name, target_url, status)
           VALUES (?1, ?2, ?3, ?4, 'active')`
        )
          .bind(email, slug, productName, parsed.origin)
          .run();
        const camp = await env.DB.prepare(
          `SELECT id, target_url FROM campaigns WHERE user_email = ?1 AND slug = ?2 LIMIT 1`
        )
          .bind(email, slug)
          .first<{ id: number; target_url: string }>();
        if (camp) {
          const cntRow = await env.DB.prepare(
            `SELECT COUNT(*) as cnt FROM tracking_links WHERE campaign_id = ?1`
          )
            .bind(camp.id)
            .first<{ cnt: number }>();
          if (!cntRow || Number(cntRow.cnt) === 0) {
            for (const d of [
              { channel: "directory", label: "100+ Directory Distribution" },
              { channel: "community", label: "HN / Reddit Buyer Replies" },
              { channel: "seo", label: "Competitor /vs/ & /llms.txt" },
            ]) {
              const code = randomShortCode(`${slug.slice(0, 4)}${d.channel[0]}`);
              await env.DB.prepare(
                `INSERT OR IGNORE INTO tracking_links (code, campaign_id, user_email, channel, label, destination_url)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
              )
                .bind(code, camp.id, email, d.channel, d.label, camp.target_url)
                .run();
            }
          }
        }
      }
    }

    const sessionToken = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
    const expiresAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    await env.DB.prepare(
      `INSERT INTO sessions (token, user_id, email, expires_at) VALUES (?1, ?2, ?3, ?4)`
    )
      .bind(sessionToken, user.id, user.email, expiresAt)
      .run();

    return new Response(JSON.stringify({ ok: true, user, redirectTo: "/dashboard" }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": makeSessionCookie(sessionToken),
        ...SECURITY_HEADERS,
      },
    });
  } catch {
    return jsonResponse({ error: "Invalid magic link exchange" }, 400);
  }
}

/**
 * Creem 支付回跳直通核验（/api/checkout/claim）：
 * 凭回跳 URL 中的 checkout_id 直接向 Creem API 服务端验真，幂等入账 D1 并下发 HttpOnly 登录会话，
 * 彻底消除「Webhook 延迟」或「Resend 邮件未送达」导致付费客户无法进入工作台的单点故障。
 */
async function handleCheckoutClaim(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  const creemApiKey = env.CREEM_API_KEY?.trim();
  if (!creemApiKey) return jsonResponse({ error: "Checkout verification unavailable" }, 503);

  try {
    const body = (await request.json()) as { checkoutId?: string };
    const checkoutId = (body.checkoutId || "").trim();
    if (!checkoutId || checkoutId.length < 4 || checkoutId.length > 96) {
      return jsonResponse({ ok: false, error: "Invalid checkout_id" }, 400);
    }

    type CreemCheckoutShape = {
      id?: string;
      status?: string;
      product?: { id?: string } | string;
      customer?: { email?: string };
      order?: { id?: string; amount?: number };
      metadata?: { plan?: string; slug?: string; targetUrl?: string };
    };

    const fetchCreemCheckout = async (): Promise<CreemCheckoutShape | null> => {
      const r = await fetch(
        `https://api.creem.io/v1/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`,
        { headers: { "x-api-key": creemApiKey } }
      );
      if (!r.ok) return null;
      return (await r.json()) as CreemCheckoutShape;
    };

    let data = await fetchCreemCheckout();
    if (!data) {
      return jsonResponse({ ok: false, unlocked: false, error: "Checkout session not verified" }, 402);
    }
    if (data.status !== "completed") {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const retried = await fetchCreemCheckout();
      if (retried) data = retried;
    }

    if (data.status !== "completed") {
      return jsonResponse(
        { ok: false, unlocked: false, pending: true, status: data.status || "pending" },
        402
      );
    }

    const sessionUser = await getSessionUser(request, env);
    const email = (data.customer?.email || "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return jsonResponse({ ok: false, error: "Customer email missing on checkout" }, 400);
    }

    let rawPlan = (data.metadata?.plan || "").toLowerCase();
    const prodId = typeof data.product === "string" ? data.product : data.product?.id || "";
    if (!rawPlan && prodId) {
      const skuRow = await env.DB.prepare(
        `SELECT plan_key FROM creem_sku_overrides WHERE app_key = 'lp' AND product_id = ?1 LIMIT 1`
      )
        .bind(prodId)
        .first<{ plan_key: string }>()
        .catch(() => null);
      if (skuRow?.plan_key) rawPlan = skuRow.plan_key.toLowerCase();
    }
    if (!rawPlan && data.order?.amount) {
      if (data.order.amount >= 20000) rawPlan = "dfy";
      else if (data.order.amount >= 3500) rawPlan = "blitz";
      else rawPlan = "radar";
    }
    const plan = rawPlan === "dfy" ? "dfy" : rawPlan === "radar" ? "radar" : "blitz";
    const slug = (data.metadata?.slug || "").trim();
    const targetUrl = (data.metadata?.targetUrl || "").trim();
    const orderId = data.order?.id || data.id || checkoutId;
    const fallbackCents = plan === "dfy" ? 29900 : plan === "blitz" ? 3900 : 2900;
    const amountUsd = Math.round((data.order?.amount || fallbackCents) / 100);

    await ensureEmailOutboxTable(env);
    const existingOrder = await env.DB.prepare(
      `SELECT magic_token, claimed_at FROM customers_orders WHERE order_id = ?1 LIMIT 1`
    )
      .bind(orderId)
      .first<{ magic_token: string; claimed_at?: string }>();

    const isSameAuthenticatedOwner =
      Boolean(sessionUser?.email) && sessionUser!.email.toLowerCase() === email;

    // 一次性认领锁：若该订单已被认领过且当前请求并非同一已登录账号，拒绝重复签发 Session Cookie 与泄露 magicToken，彻底封堵 checkout_id 重放接管账号漏洞
    if (existingOrder?.claimed_at && !isSameAuthenticatedOwner) {
      return jsonResponse({
        ok: true,
        unlocked: false,
        alreadyClaimed: true,
        plan,
        redirectTo: "/portal",
        message:
          "This order has already been activated. Enter your checkout email on /portal to receive a fresh Magic Login Link.",
      });
    }

    const magicToken = existingOrder?.magic_token || crypto.randomUUID().replace(/-/g, "");
    const tokenExpiry = new Date(Date.now() + 30 * 86400 * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO customers_orders (order_id, customer_email, slug, target_url, plan, amount_usd, status, magic_token, token_expires_at, claimed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?8, datetime('now'))
       ON CONFLICT(order_id) DO UPDATE SET status = 'active', token_expires_at = ?8, claimed_at = datetime('now')`
    )
      .bind(orderId, email, slug === "public" ? "" : slug, targetUrl, plan, amountUsd, magicToken, tokenExpiry)
      .run();

    if (plan === "dfy") {
      await env.DB.prepare(
        `INSERT INTO dfy_fulfillment_jobs (order_id, customer_email, target_url, slug, status, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'queued_wave1', datetime('now'))
         ON CONFLICT(order_id) DO UPDATE SET updated_at = datetime('now')`
      )
        .bind(orderId, email, targetUrl, slug === "public" ? "" : slug)
        .run();
    }

    // 严格绑定至真实付款邮箱本人账号，严禁将他人 checkoutId 克隆至当前异名登录账号
    const accountEmail = email;
    let user = await env.DB.prepare(`SELECT id, email, name, role FROM users WHERE email = ?1 LIMIT 1`)
      .bind(accountEmail)
      .first<{ id: number; email: string; name: string; role: string }>();

    if (!user) {
      const randPass = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
      const { hash, salt } = await hashPassword(randPass);
      const displayName = accountEmail.split("@")[0];
      await env.DB.prepare(
        `INSERT OR IGNORE INTO users (email, name, password_hash, password_salt, role) VALUES (?1, ?2, ?3, ?4, 'customer')`
      )
        .bind(accountEmail, displayName, hash, salt)
        .run();
      user = await env.DB.prepare(`SELECT id, email, name, role FROM users WHERE email = ?1 LIMIT 1`)
        .bind(accountEmail)
        .first<{ id: number; email: string; name: string; role: string }>();
    }
    if (!user) return jsonResponse({ ok: false, error: "Account provisioning failed" }, 500);

    // 若结账附带有效 targetUrl，自动建档 campaigns + 3 条归因短链，避免 DFY/新购客户进入空白工作台
    if (targetUrl) {
      const parsed = parseSafePublicHttpsUrl(targetUrl);
      if (parsed) {
        const cleanSlug =
          ((slug && slug !== "public" ? slug : parsed.hostname.replace(/^www\./, "").split(".")[0])
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, "")) || "project";
        const productName = parsed.hostname.replace(/^www\./, "");
        await env.DB.prepare(
          `INSERT OR IGNORE INTO campaigns (user_email, slug, product_name, target_url, status)
           VALUES (?1, ?2, ?3, ?4, 'active')`
        )
          .bind(user.email, cleanSlug, productName, parsed.origin)
          .run();
        const camp = await env.DB.prepare(
          `SELECT id, target_url FROM campaigns WHERE user_email = ?1 AND slug = ?2 LIMIT 1`
        )
          .bind(user.email, cleanSlug)
          .first<{ id: number; target_url: string }>();
        if (camp) {
          const cntRow = await env.DB.prepare(
            `SELECT COUNT(*) as cnt FROM tracking_links WHERE campaign_id = ?1`
          )
            .bind(camp.id)
            .first<{ cnt: number }>();
          if (!cntRow || Number(cntRow.cnt) === 0) {
            for (const d of [
              { channel: "directory", label: "100+ Directory Distribution" },
              { channel: "community", label: "HN / Reddit Buyer Replies" },
              { channel: "seo", label: "Competitor /vs/ & /llms.txt" },
            ]) {
              const code = randomShortCode(`${cleanSlug.slice(0, 4)}${d.channel[0]}`);
              await env.DB.prepare(
                `INSERT OR IGNORE INTO tracking_links (code, campaign_id, user_email, channel, label, destination_url)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
              )
                .bind(code, camp.id, user.email, d.channel, d.label, camp.target_url)
                .run();
            }
          }
        }
      }
    }

    const sessionToken = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
    const sessionExpiry = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    await env.DB.prepare(
      `INSERT INTO sessions (token, user_id, email, expires_at) VALUES (?1, ?2, ?3, ?4)`
    )
      .bind(sessionToken, user.id, user.email, sessionExpiry)
      .run();

    return new Response(
      JSON.stringify({
        ok: true,
        unlocked: true,
        plan,
        amountUsd,
        magicToken,
        user,
        redirectTo: "/dashboard?unlocked=1",
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Set-Cookie": makeSessionCookie(sessionToken),
          ...SECURITY_HEADERS,
        },
      }
    );
  } catch {
    return jsonResponse({ ok: false, error: "Invalid checkout claim payload" }, 400);
  }
}

/**
 * 在线可视化管理台聚合接口（支持 HttpOnly Admin Cookie 或 x-admin-key）
 */
async function handleAdminDashboard(request: Request, env: Env): Promise<Response> {
  if (!(await isAdminAuthorized(request, env))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  await logAdminAudit(env, request, "admin_dashboard_read");

  const [
    usersRes,
    campaignsRes,
    ordersRes,
    linksRes,
    dirsRes,
    outreachRes,
    brandKitsRes,
    dirHealthRes,
    auditLogsRes,
    countsUsers,
    countsCampaigns,
    countsOrders,
    leadCountsRes,
  ] = await Promise.all([
    env.DB.prepare(`SELECT id, email, name, role, created_at FROM users ORDER BY id DESC LIMIT 200`).all(),
    env.DB.prepare(`SELECT * FROM campaigns ORDER BY updated_at DESC LIMIT 200`).all(),
    env.DB.prepare(`SELECT * FROM customers_orders ORDER BY created_at DESC LIMIT 200`).all<{
      order_id: string;
      customer_email: string;
      slug: string;
      plan: string;
      amount_usd: number;
      status: string;
      created_at: string;
    }>(),
    env.DB.prepare(`SELECT * FROM tracking_links ORDER BY clicks_count DESC LIMIT 200`).all<{
      clicks_count: number;
      conversions_count: number;
    }>(),
    env.DB.prepare(`SELECT * FROM directory_submissions ORDER BY updated_at DESC LIMIT 600`).all(),
    env.DB.prepare(`SELECT * FROM outreach_logs ORDER BY last_event_at DESC, id DESC LIMIT 100`).all(),
    env.DB.prepare(`SELECT * FROM brand_kits ORDER BY updated_at DESC LIMIT 200`).all(),
    env.DB.prepare(`SELECT * FROM directory_health_checks ORDER BY updated_at DESC LIMIT 600`).all(),
    env.DB.prepare(`SELECT id, action, target_slug, ip, created_at FROM admin_audit_logs ORDER BY id DESC LIMIT 30`).all(),
    env.DB.prepare(`SELECT COUNT(*) as cnt FROM users`).first<{ cnt: number }>(),
    env.DB.prepare(`SELECT COUNT(*) as cnt FROM campaigns`).first<{ cnt: number }>(),
    env.DB.prepare(`SELECT COUNT(*) as cnt FROM customers_orders`).first<{ cnt: number }>(),
    env.DB.prepare(`SELECT campaign_id, COUNT(*) as cnt FROM radar_leads WHERE status != 'dismissed' GROUP BY campaign_id`).all<{
      campaign_id: number;
      cnt: number;
    }>(),
  ]);

  const orders = ordersRes.results || [];
  const links = linksRes.results || [];
  const totalRevenueUsd = orders
    .filter((o) => o.status === "active")
    .reduce((s, o) => s + Number(o.amount_usd || 0), 0);
  const activeMrrUsd = orders
    .filter((o) => o.status === "active" && o.plan === "radar")
    .reduce((s, o) => s + Number(o.amount_usd || 29), 0);
  const totalClicks = links.reduce((s, l) => s + Number(l.clicks_count || 0), 0);
  const totalConversions = links.reduce((s, l) => s + Number(l.conversions_count || 0), 0);
  const overallCvr = totalClicks > 0 ? Number(((totalConversions / totalClicks) * 100).toFixed(2)) : 0;

  return jsonResponse({
    syncedAt: new Date().toISOString(),
    kpis: {
      totalUsers: Number(countsUsers?.cnt ?? (usersRes.results || []).length),
      totalCampaigns: Number(countsCampaigns?.cnt ?? (campaignsRes.results || []).length),
      totalOrders: Number(countsOrders?.cnt ?? orders.length),
      totalRevenueUsd,
      activeMrrUsd,
      totalClicks,
      totalConversions,
      overallCvr,
    },
    users: usersRes.results || [],
    campaigns: campaignsRes.results || [],
    orders,
    links,
    directories: dirsRes.results || [],
    outreach: outreachRes.results || [],
    brandKits: brandKitsRes.results || [],
    directoryHealth: dirHealthRes.results || [],
    auditLogs: auditLogsRes.results || [],
    leadCounts: leadCountsRes.results || [],
  });
}

/**
 * 管理员手工开通 / 变更 / 撤销客户套餐（线下打款、DFY 托管或客服补单）
 */
async function handleAdminGrantPlan(request: Request, env: Env): Promise<Response> {
  if (!(await isAdminAuthorized(request, env))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  try {
    const body = (await request.json()) as {
      orderId?: string;
      customerEmail?: string;
      plan?: "blitz" | "radar" | "dfy" | "fixpack";
      amountUsd?: number;
      status?: "active" | "canceled" | "refunded";
      slug?: string;
    };
    const status = ["active", "canceled", "refunded"].includes(body.status || "") ? String(body.status) : "active";

    // 若传了既有 orderId，直接更新该订单状态
    if (body.orderId && !body.customerEmail) {
      const oid = body.orderId.trim().slice(0, 80);
      await env.DB.prepare(`UPDATE customers_orders SET status = ?1 WHERE order_id = ?2`).bind(status, oid).run();
      await logAdminAudit(env, request, "order_status_update", `${oid}:${status}`);
      return jsonResponse({ ok: true, orderId: oid, status });
    }

    const email = (body.customerEmail || "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return jsonResponse({ error: "Please enter a valid customer email." }, 400);
    }
    const plan = ["blitz", "radar", "dfy", "fixpack"].includes(body.plan || "") ? String(body.plan) : "blitz";
    const defaultAmt = plan === "dfy" ? 299 : plan === "radar" ? 29 : 39;
    const amountUsd = Number.isFinite(Number(body.amountUsd)) && Number(body.amountUsd) >= 0 ? Number(body.amountUsd) : defaultAmt;
    const orderId = (body.orderId || "").trim().slice(0, 64) || `ord_ops_${Date.now().toString(36)}`;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const magicToken = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const grantExpiry = new Date(Date.now() + 30 * 86400 * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO customers_orders (order_id, customer_email, slug, target_url, plan, amount_usd, status, magic_token, token_expires_at, created_at)
       VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, ?7, ?8, datetime('now'))
       ON CONFLICT(order_id) DO UPDATE SET plan = ?4, amount_usd = ?5, status = ?6, token_expires_at = ?8`
    )
      .bind(orderId, email, (body.slug || "").trim().slice(0, 60), plan, amountUsd, status, magicToken, grantExpiry)
      .run();

    await logAdminAudit(env, request, "grant_plan", `${email}:${plan}:${status}`);
    return jsonResponse({ ok: true, orderId, email, plan, amountUsd, status });
  } catch {
    return jsonResponse({ error: "Invalid plan grant payload." }, 400);
  }
}

/**
 * 管理员向客户一键发送目录履约进展邮件（通过已接入的 Resend 服务）
 */
async function handleAdminNotifyCustomer(request: Request, env: Env): Promise<Response> {
  if (!(await isAdminAuthorized(request, env))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
  try {
    const body = (await request.json()) as {
      customerEmail?: string;
      productName?: string;
      liveCount?: number;
      submittedCount?: number;
      note?: string;
    };
    const email = (body.customerEmail || "").trim().toLowerCase();
    if (!email || !email.includes("@")) return jsonResponse({ error: "Missing valid customerEmail" }, 400);

    const origin = new URL(request.url).origin;
    const prod = (body.productName || "your SaaS").trim().slice(0, 80);
    const live = Number(body.liveCount || 0);
    const sub = Number(body.submittedCount || 0);
    const sent = await sendResendEmail(env, {
      to: email,
      subject: `LaunchPulse Progress Update for ${prod}: ${live} Live Backlinks Verified`,
      text: [
        `Hi there,`,
        ``,
        `Here is your latest LaunchPulse distribution update for ${prod}:`,
        `- Verified Live Backlinks: ${live}`,
        `- Submitted & Under Review: ${sub}`,
        body.note ? `- Operations Note: ${body.note.trim().slice(0, 300)}` : "",
        ``,
        `Inspect every live backlink URL, HTTP status, and attribution link in your console:`,
        `${origin}/dashboard`,
        ``,
        `— LaunchPulse Operations`,
      ]
        .filter((line) => line !== "")
        .join("\n"),
    });
    await logAdminAudit(env, request, "notify_customer", `${email}:${sent ? "sent" : "no_resend_key"}`);
    if (!sent) {
      return jsonResponse(
        { ok: false, error: "Resend API key is not configured or rejected the delivery. Audit logged." },
        503
      );
    }
    return jsonResponse({ ok: true, sent: true });
  } catch {
    return jsonResponse({ error: "Failed to send customer update." }, 400);
  }
}

/**
 * 内部指挥台同步接口（受 ADMIN_API_KEY 保护，供本地 PocketBase 拉取实时数据）
 */
async function handleAdminOverview(request: Request, env: Env): Promise<Response> {
  if (!checkRateLimit(request, 15)) return jsonResponse({ error: "Too many requests" }, 429);
  const adminKey = env.ADMIN_API_KEY?.trim();
  const provided = request.headers.get("x-admin-key") || "";
  if (!adminKey || !provided || !(await timingSafeEqualSecret(provided, adminKey))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  await logAdminAudit(env, request, "overview_read");
  if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);

  const [leads, outreach, orders] = await Promise.all([
    env.DB.prepare(`SELECT * FROM leads_targets ORDER BY updated_at DESC LIMIT 100`).all(),
    env.DB.prepare(`SELECT * FROM outreach_logs ORDER BY last_event_at DESC LIMIT 100`).all(),
    env.DB.prepare(`SELECT * FROM customers_orders ORDER BY created_at DESC LIMIT 100`).all(),
  ]);

  return jsonResponse({
    syncedAt: new Date().toISOString(),
    leads: leads.results || [],
    outreach: outreach.results || [],
    orders: orders.results || [],
  });
}

/**
 * 只读搜索收录检查（每晚 21:00 日报调用；也可经 ADMIN 鉴权的 GET /api/admin/indexing-check 手动查看）
 * 说明：没有 Search Console / Bing Webmaster 凭据时，无法确认“已被收录”。这里只报告可验证的信号：
 *  - robots.txt / sitemap.xml 可达性、sitemap URL 数与最新 lastmod、抽样页 HTTP 状态 / noindex / canonical
 *  - D1 d_funnel_events 中 7 天内自报爬虫 UA 访问（未做反向 DNS 验证）与来自搜索引擎 referrer 的浏览器访问
 */
type IndexingSiteReport = {
  site: string;
  robotsStatus: number;
  robotsHasSitemap: boolean;
  robotsBlocksAll: boolean;
  sitemapStatus: number;
  sitemapUrlCount: number;
  sitemapLatestLastmod: string;
  samples: Array<{ url: string; status: number; noindex: boolean; hasCanonical: boolean; hasJsonLd: boolean }>;
};

function analyzeRobots(text: string): { hasSitemap: boolean; blocksAll: boolean } {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  let inStar = false;
  let blocksAll = false;
  for (const l of lines) {
    const m = l.match(/^user-agent:\s*(.+)$/i);
    if (m) {
      inStar = m[1].trim() === "*";
      continue;
    }
    if (inStar && /^disallow:\s*\/\s*$/i.test(l)) blocksAll = true;
  }
  return { hasSitemap: /^sitemap:\s*https?:\/\//im.test(text), blocksAll };
}

function analyzeSitemap(xml: string): { locs: string[]; latest: string } {
  const locs = Array.from(xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)).map((m) => m[1]);
  const mods = Array.from(xml.matchAll(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/gi))
    .map((m) => m[1])
    .sort();
  return { locs, latest: mods.length ? mods[mods.length - 1] : "" };
}

async function checkSiteIndexability(
  site: string,
  get: (url: string) => Promise<{ ok: boolean; status: number; headers: Headers; text: string }>,
  samplePicker: (locs: string[]) => string[]
): Promise<IndexingSiteReport> {
  const [robotsRes, sitemapRes] = await Promise.all([get(`${site}/robots.txt`), get(`${site}/sitemap.xml`)]);
  const robots = analyzeRobots(robotsRes.text || "");
  const sm = sitemapRes.ok ? analyzeSitemap(sitemapRes.text || "") : { locs: [] as string[], latest: "" };
  const samples: IndexingSiteReport["samples"] = [];
  for (const u of samplePicker(sm.locs)) {
    const r = await get(u);
    const html = r.text || "";
    samples.push({
      url: u,
      status: r.status,
      noindex:
        /<meta[^>]+name=["']robots["'][^>]+noindex/i.test(html) || /noindex/i.test(r.headers.get("x-robots-tag") || ""),
      hasCanonical: /<link[^>]+rel=["']canonical["']/i.test(html),
      hasJsonLd: /application\/ld\+json/i.test(html),
    });
  }
  return {
    site,
    robotsStatus: robotsRes.status,
    robotsHasSitemap: robots.hasSitemap,
    robotsBlocksAll: robots.blocksAll,
    sitemapStatus: sitemapRes.status,
    sitemapUrlCount: sm.locs.length,
    sitemapLatestLastmod: sm.latest,
    samples,
  };
}

async function runIndexingCheck(env: Env): Promise<{ lines: string[]; data: Record<string, unknown> }> {
  const reliefOrigin = "https://relief.statementflow.win";
  const pulseOrigin = "https://pulse.statementflow.win";
  const reliefGet = (u: string) => safeGet(u, 7000);
  // LaunchPulse 自身走静态资源绑定读取，避免 Worker 回源请求自己的自定义域
  const pulseGet = async (u: string) => {
    try {
      const res = await env.ASSETS.fetch(new Request(u));
      return { ok: res.ok, status: res.status, headers: res.headers, text: res.ok ? await res.text() : "" };
    } catch {
      return { ok: false, status: 0, headers: new Headers(), text: "" };
    }
  };

  const [relief, pulse] = await Promise.all([
    checkSiteIndexability(reliefOrigin, reliefGet, (locs) => [
      ...locs.filter((l) => l.includes("/state/")).slice(0, 1),
      ...locs.filter((l) => l.includes("/guides/")).slice(0, 1),
    ]).catch(() => null),
    checkSiteIndexability(pulseOrigin, pulseGet, () => [
      `${pulseOrigin}/`,
      `${pulseOrigin}/tools/directory-finder`,
      `${pulseOrigin}/tools/channel-links`,
      `${pulseOrigin}/tools/aeo-checker`,
      `${pulseOrigin}/changelog`,
    ]).catch(() => null),
  ]);

  type Row = { k: string; cnt: number };
  const q = async (sql: string): Promise<Row[]> => {
    if (!env.DB) return [];
    try {
      const r = await env.DB.prepare(sql).all<Row>();
      return (r.results || []) as Row[];
    } catch {
      return [];
    }
  };
  const SEARCH_REF = `(referrer LIKE '%google.%' OR referrer LIKE '%bing.com%' OR referrer LIKE '%duckduckgo.com%' OR referrer LIKE '%search.yahoo.%' OR referrer LIKE '%ecosia.org%' OR referrer LIKE '%yandex.%' OR referrer LIKE '%search.brave.com%')`;
  const [uaRows, searchRefRows, refRows, utmRows, checkoutRows] = await Promise.all([
    q(`SELECT COALESCE(NULLIF(ua_class, ''), 'untracked') AS k, COUNT(*) AS cnt FROM d_funnel_events WHERE created_at >= datetime('now', '-7 days') AND event IN ('home_view','state_view','guide_view') GROUP BY k ORDER BY cnt DESC`),
    q(`SELECT 'search' AS k, COUNT(*) AS cnt FROM d_funnel_events WHERE created_at >= datetime('now', '-7 days') AND ua_class = 'browser' AND ${SEARCH_REF}`),
    q(`SELECT referrer AS k, COUNT(*) AS cnt FROM d_funnel_events WHERE created_at >= datetime('now', '-7 days') AND ua_class = 'browser' AND referrer NOT IN ('', '(internal)') GROUP BY referrer ORDER BY cnt DESC LIMIT 5`),
    q(`SELECT utm_source || '/' || utm_medium AS k, COUNT(*) AS cnt FROM d_funnel_events WHERE created_at >= datetime('now', '-7 days') AND utm_source <> '' GROUP BY k ORDER BY cnt DESC LIMIT 5`),
    q(`SELECT CASE WHEN utm_source <> '' THEN utm_source WHEN referrer NOT IN ('', '(internal)') THEN referrer ELSE '(direct/unknown)' END AS k, COUNT(*) AS cnt FROM d_funnel_events WHERE created_at >= datetime('now', '-7 days') AND event = 'diy_checkout_init' GROUP BY k ORDER BY cnt DESC LIMIT 5`),
  ]);

  const fmtRows = (rows: Row[]) => (rows.length ? rows.map((r) => `${r.k}: ${Number(r.cnt || 0)}`).join(" | ") : "none");
  const siteLines = (r: IndexingSiteReport | null, label: string): string[] => {
    if (!r) return [`   • ${label}: check failed (network error)`];
    const out = [
      `   • ${label}: robots.txt HTTP ${r.robotsStatus}${r.robotsHasSitemap ? " (Sitemap line ✓)" : " (no Sitemap line)"}${
        r.robotsBlocksAll ? " ⚠ Disallow: / for *" : ""
      } | sitemap.xml HTTP ${r.sitemapStatus}, ${r.sitemapUrlCount} URLs${r.sitemapLatestLastmod ? `, latest lastmod ${r.sitemapLatestLastmod}` : ", no lastmod"}`,
    ];
    for (const s of r.samples) {
      out.push(
        `     – sample ${s.url.replace(r.site, "")}: HTTP ${s.status}${s.noindex ? " ⚠ noindex" : ", indexable"}${s.hasCanonical ? ", canonical ✓" : ", no canonical"}${
          s.hasJsonLd ? ", JSON-LD ✓" : ""
        }`
      );
    }
    return out;
  };

  const lines = [
    ...siteLines(relief, "Relief (relief.statementflow.win)"),
    ...siteLines(pulse, "LaunchPulse (pulse.statementflow.win)"),
    `   • Relief page views 7d by UA class (self-reported UA, not verified): ${fmtRows(uaRows)}`,
    `   • Relief browser visits from search-engine referrers 7d: ${Number(searchRefRows[0]?.cnt || 0)} (proof a page was shown in search; 0 does not prove "not indexed")`,
    `   • Top external referrers 7d: ${fmtRows(refRows)}`,
    `   • UTM sources 7d: ${fmtRows(utmRows)}`,
    `   • $19 checkout inits 7d by channel: ${fmtRows(checkoutRows)}`,
    `   • Note: no Search Console / Bing Webmaster credentials are connected, so index coverage itself is NOT verified here. Attribution columns exist since 2026-12-10.`,
  ];
  return {
    lines,
    data: { relief, pulse, uaRows, searchReferred7d: Number(searchRefRows[0]?.cnt || 0), refRows, utmRows, checkoutRows },
  };
}

async function ensureCronRunsTable(env: Env): Promise<void> {
  if (!env.DB) return;
  await env.DB.prepare(CRON_RUNS_TABLE_SQL).run();
  await env.DB.prepare(CRON_RUNS_INDEX_SQL).run();
}

async function recordCronRun(
  env: Env,
  jobName: string,
  startedAt: string,
  status: "ok" | "error" | "skipped",
  summary: Record<string, unknown>,
  errorMessage = ""
): Promise<void> {
  if (!env.DB) return;
  try {
    await ensureCronRunsTable(env);
    await env.DB.prepare(
      `INSERT INTO cron_runs (job_name, started_at, finished_at, status, summary_json, error_message)
       VALUES (?1, ?2, datetime('now'), ?3, ?4, ?5)`
    )
      .bind(jobName, startedAt, status, JSON.stringify(summary), errorMessage.slice(0, 500))
      .run();
  } catch {
    // Observability must never break the nightly job.
  }
}

async function runCronStep<T>(
  env: Env,
  jobName: string,
  fallback: T,
  fn: () => Promise<T>
): Promise<{ value: T; record: CronRunRecord }> {
  const startedAt = new Date().toISOString();
  try {
    const value = await fn();
    const summary =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : { result: String(value) };
    const idle = jobName === 'buyer_radar' && !summary.fetchesUsed;
    const failed = jobName === 'buyer_radar' && Number(summary.failedScans) > 0;
    const status = failed ? 'error' : idle ? 'skipped' : 'ok';
    const radarErrors = failed && typeof summary.sourceErrors === 'string' && summary.sourceErrors ? ': ' + summary.sourceErrors : '';
    const detail = failed ? `${summary.failedScans} of ${summary.fetchesUsed} radar requests failed${radarErrors}` : '';
    await recordCronRun(env, jobName, startedAt, status, summary, detail);
    return {
      value,
      record: { job_name: jobName, status, summary_json: JSON.stringify(summary), error_message: detail },
    };
  } catch (error) {
    const errorMessage = sanitizeCronError(error);
    await recordCronRun(env, jobName, startedAt, "error", {}, errorMessage);
    return {
      value: fallback,
      record: { job_name: jobName, status: "error", summary_json: "{}", error_message: errorMessage },
    };
  }
}

async function persistCronRadarLead(
  env: Env,
  monitor: { campaign_id: number; user_email: string; slug: string },
  lead: CronRadarLead,
  signal: NonNullable<ReturnType<typeof qualifyRadarLead>>
): Promise<{ inserted: boolean; notify: boolean }> {
  if (!env.DB) throw new Error("DB not bound");
  const delivery = env.DB.prepare(
    `INSERT OR IGNORE INTO radar_deliveries (customer_email, slug, lead_id, source, community, title, excerpt, url, lead_status)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'new')`
  )
    .bind(
      monitor.user_email,
      monitor.slug,
      lead.externalId,
      lead.source,
      lead.community,
      lead.title.slice(0, 120),
      lead.excerpt,
      lead.url
    );
  const entry = env.DB.prepare(
    `INSERT OR IGNORE INTO radar_leads (
       campaign_id, user_email, external_id, source, community, author, title, excerpt, url,
       intent_type, intent_score, status, posted_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'new', ?12)`
  )
    .bind(
      monitor.campaign_id,
      monitor.user_email,
      lead.externalId,
      lead.source,
      lead.community,
      lead.author,
      lead.title,
      lead.excerpt,
      lead.url,
      signal.intentType,
      signal.intentScore,
      lead.postedAt.slice(0, 10)
    );
  const [saved, delivered] = await env.DB.batch([entry, delivery]);
  const inserted = Number(saved.meta?.changes) > 0;
  return { inserted, notify: inserted && Number(delivered.meta?.changes) > 0 };
}

async function runScheduledBuyerRadar(env: Env): Promise<{
  monitorsAvailable: number;
  monitorsScanned: number;
  leadsInserted: number;
  fetchesUsed: number;
  sourceHits: string;
  failedScans: number;
  sourceOk: string;
  sourceErrors: string;
}> {
  if (!env.DB) {
    return { monitorsAvailable: 0, monitorsScanned: 0, leadsInserted: 0, fetchesUsed: 0, failedScans: 0, sourceHits: "", sourceOk: "none", sourceErrors: "" };
  }

  const monitors = await env.DB.prepare(
    `SELECT m.campaign_id, m.user_email, m.keywords_json, m.competitors_json, m.exclude_words_json, m.sources_json, m.last_scanned_at, c.slug
     FROM radar_monitors m
     JOIN campaigns c ON c.id = m.campaign_id
     WHERE m.daily_digest_enabled = 1
       AND (
         LOWER(m.user_email) = 'founder@statementflow.win'
         OR EXISTS (
           SELECT 1 FROM customers_orders o
           WHERE o.customer_email = m.user_email AND o.status = 'active' AND o.plan IN ('radar', 'dfy')
         )
       )
     ORDER BY COALESCE(m.last_scanned_at, '') ASC`
  ).all<{
    campaign_id: number;
    user_email: string;
    keywords_json: string;
    competitors_json: string;
    exclude_words_json: string;
    sources_json: string;
    last_scanned_at?: string;
    slug: string;
  }>();

  const available = monitors.results || [];
  const rotated = rotatePaidMonitors(available, CRON_RADAR_MAX_MONITORS);
  let failedScans = 0;
  let fetchesUsed = 0;
  let leadsInserted = 0;
  let monitorsScanned = 0;
  const sourceHits = new Set<string>();
  // 逐源失败原因（来源|关键词|HTTP 状态或异常），写入 cron_runs 便于定位 Worker 内失败。
  const sourceErrors: string[] = [];
  const sourceOk: Record<string, number> = {};
  const cutoffSec = Math.floor(Date.now() / 1000) - 48 * 3600;

  for (const mon of rotated) {
    const remaining = CRON_RADAR_FETCH_BUDGET - fetchesUsed;
    if (remaining <= 0) break;
    const keywords = collectMonitorKeywords({
      keywordsJson: mon.keywords_json,
      competitorsJson: mon.competitors_json,
      slug: mon.slug,
    });
    if (keywords.length === 0) continue;
    // 按 UTC 日期轮换，单次仍只用一个词，保留原有子请求上限。
    const keyword = keywords[Math.floor(Date.now() / 86400000) % keywords.length];
    const excludeWords = parseRadarList(mon.exclude_words_json);
    let succeeded = false;
    const sources = planMonitorFetches(parseMonitorSources(mon.sources_json), remaining);
    const freshLines: string[] = [];

    for (const source of sources) {
      try {
        fetchesUsed += 1;
        const leads = await fetchCronRadarLeads(source, keyword, cutoffSec);
        for (const lead of leads) {
          const signal = qualifyRadarLead(lead, [keyword], excludeWords, cutoffSec);
          if (!signal) continue;
          const saved = await persistCronRadarLead(env, mon, lead, signal);
          if (saved.inserted) leadsInserted += 1;
          if (!saved.notify) continue;
          sourceHits.add(lead.source);
          freshLines.push(`• [${lead.source} / ${keyword}] ${lead.title}\n  ${lead.url}`);
        }
        sourceOk[source] = (sourceOk[source] || 0) + 1;
        succeeded = true;
      } catch (error) {
        failedScans += 1;
        const reason = error instanceof Error
          ? (error.name && error.name !== 'Error' ? error.name + ': ' : '') + error.message
          : String(error || 'unknown error');
        sourceErrors.push(
          ('c' + mon.campaign_id + ' ' + source + ' "' + keyword.slice(0, 40) + '": ' + reason).replace(/\s+/g, ' ').trim().slice(0, 140)
        );
      }
    }

    if (!succeeded) continue;
    await env.DB.prepare(`UPDATE radar_monitors SET last_scanned_at = datetime('now') WHERE campaign_id = ?1`)
      .bind(mon.campaign_id)
      .run();
    monitorsScanned += 1;

    if (freshLines.length > 0) {
      await sendResendEmail(env, {
        to: mon.user_email,
        subject: `LaunchPulse Daily Radar: ${freshLines.length} new discussions to review for ${mon.slug}`,
        text: [
          `Here are today's latest developer discussions matching your monitored keywords across Hacker News, GitHub, and DEV.to:`,
          "",
          ...freshLines.slice(0, 8),
          "",
          `Open your workspace: https://pulse.statementflow.win/dashboard`,
        ].join("\n"),
      });
    }
  }

  return {
    monitorsAvailable: available.length,
    monitorsScanned,
    leadsInserted,
    fetchesUsed,
    failedScans,
    sourceHits: Array.from(sourceHits).join(",") || "none",
    sourceOk: Object.entries(sourceOk).map(([k, v]) => k + ':' + v).join(',') || 'none',
    sourceErrors: sourceErrors.slice(0, 12).join(' ; ').slice(0, 900),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return jsonResponse({ ok: true, service: "launchpulse" });
    }

    // 只读搜索收录检查（受 ADMIN_API_KEY 保护，与每晚日报同一逻辑）
    if (url.pathname === "/api/admin/indexing-check" && request.method === "GET") {
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      const report = await runIndexingCheck(env);
      return jsonResponse({ ok: true, ...report });
    }

    // 内部共享发信队列刷新端点（仅消费 D1 已入库的 email_outbox 待发记录，外部无法伪造收件人与正文）
    if (url.pathname === "/api/internal/flush-outbox" && request.method === "POST") {
      if (!checkRateLimit(request, 6)) return jsonResponse({ ok: false }, 429);
      const sent = await flushSharedEmailOutbox(env, 6);
      return jsonResponse({ ok: true, sent });
    }

    // DFY 自动化代投队列拉取接口（受 ADMIN_API_KEY 保护，供 opencli 投递流水线自动消费）
    if (url.pathname === "/api/admin/dfy-queue" && request.method === "GET") {
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      if (!env.DB) return jsonResponse({ jobs: [] });
      await ensureEmailOutboxTable(env);
      const jobs = await env.DB.prepare(
        `SELECT j.*, b.logo_url, b.short_tagline, b.medium_pitch, b.long_description, b.categories_json
         FROM dfy_fulfillment_jobs j
         LEFT JOIN campaigns c ON c.user_email = j.customer_email
         LEFT JOIN brand_kits b ON b.campaign_id = c.id
         ORDER BY j.created_at DESC LIMIT 50`
      ).all();
      return jsonResponse({ ok: true, jobs: jobs.results || [] });
    }

    // Show HN 每日自动拓客池管理接口（受 ADMIN_API_KEY 保护，支持手动触发与拉取创始人邮箱线索）
    if (url.pathname === "/api/admin/show-hn-leads" && (request.method === "GET" || request.method === "POST")) {
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      if (!env.DB) return jsonResponse({ leads: [] });
      await ensureEmailOutboxTable(env);
      let harvestResult = { scanned: 0, withEmail: 0, items: [] as unknown[] };
      if (request.method === "POST") {
        harvestResult = await harvestDailyShowHnLaunches(env, 8);
      }
      const rows = await env.DB.prepare(
        `SELECT * FROM show_hn_prospects ORDER BY discovered_at DESC LIMIT 50`
      ).all();
      return jsonResponse({ ok: true, harvestResult, leads: rows.results || [] });
    }

    // 校准并同步线上 Creem 收银台商品目录（彻底消除旧版 50+ / GitHub PR 货不对板文案，写入 D1 creem_sku_overrides 立即生效）
    if (url.pathname === "/api/admin/sync-creem-skus" && request.method === "POST") {
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      const creemKey = env.CREEM_API_KEY?.trim();
      if (!creemKey || !env.DB) {
        return jsonResponse({ ok: false, error: "Missing CREEM_API_KEY or DB" }, 500);
      }
      await ensureEmailOutboxTable(env);
      const specs: Array<{
        appKey: "lp" | "sf";
        planKey: string;
        priceUsd: number;
        payload: Record<string, unknown>;
      }> = [
        {
          appKey: "lp",
          planKey: "blitz",
          priceUsd: 39,
          payload: {
            name: "LaunchPulse — 100+ SaaS Directory Starter Kit",
            description:
              "Instant unlock of all 100+ verified high-DR SaaS & AI direct submit URLs, 1-click English Brand Kit copy pack, Wave-1 pacer, automated HTTP 200 live backlink verifier & attribution shortlinks. (A StatementFlow AI Product)",
            price: 3900,
            currency: "USD",
            billing_type: "onetime",
          },
        },
        {
          appKey: "lp",
          planKey: "radar",
          priceUsd: 29,
          payload: {
            name: "LaunchPulse — Growth Command & Buyer Radar Pro",
            description:
              "All 100+ curated directories paced over 3 weekly waves, 24/7 Reddit, Hacker News & GitHub buyer intent inbox with daily alerts, zero-link safe reply studio, and dollar-reconciled revenue attribution. (A StatementFlow AI Product)",
            price: 2900,
            currency: "USD",
            billing_type: "recurring",
            billing_period: "every-month",
          },
        },
        {
          appKey: "lp",
          planKey: "dfy",
          priceUsd: 299,
          payload: {
            name: "LaunchPulse — 100+ Directory Done-For-You Concierge",
            description:
              "Zero founder form-filling: native English Brand Kit rewrite + human manual submission across 70+ free high-DR directories + ready-to-paste pack for 30+ gated directories, HTTP 200 receipts & 30-day replacement guarantee. (A StatementFlow AI Product)",
            price: 29900,
            currency: "USD",
            billing_type: "onetime",
          },
        },
        {
          appKey: "sf",
          planKey: "pro",
          priceUsd: 29,
          payload: {
            name: "StatementFlow AI Pro — Lifetime Unlimited",
            description:
              "One-time lifetime license (no recurring subscription): unlimited multi-month PDF batch merges, scanned Vision AI OCR, $0.00 cent-verified reconciliation, and native QuickBooks, Xero & multi-sheet Excel exports.",
            price: 2900,
            currency: "USD",
            billing_type: "onetime",
          },
        },
      ];

      const synced: Array<{ appKey: string; planKey: string; productId: string; status: number }> = [];
      for (const sp of specs) {
        const existing = await env.DB.prepare(
          `SELECT product_id FROM creem_sku_overrides WHERE app_key = ?1 AND plan_key = ?2 LIMIT 1`
        )
          .bind(sp.appKey, sp.planKey)
          .first<{ product_id: string }>();
        if (existing?.product_id) {
          synced.push({ appKey: sp.appKey, planKey: sp.planKey, productId: existing.product_id, status: 200 });
          continue;
        }
        const cRes = await fetch("https://api.creem.io/v1/products", {
          method: "POST",
          headers: {
            "x-api-key": creemKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(sp.payload),
        });
        const cJson = (await cRes.json().catch(() => ({}))) as { id?: string; error?: unknown };
        if (cRes.ok && cJson.id) {
          await env.DB.prepare(
            `INSERT INTO creem_sku_overrides (app_key, plan_key, product_id, price_usd, updated_at)
             VALUES (?1, ?2, ?3, ?4, datetime('now'))
             ON CONFLICT(app_key, plan_key) DO UPDATE SET product_id = ?3, price_usd = ?4, updated_at = datetime('now')`
          )
            .bind(sp.appKey, sp.planKey, cJson.id, sp.priceUsd)
            .run();
          synced.push({ appKey: sp.appKey, planKey: sp.planKey, productId: cJson.id, status: cRes.status });
        } else {
          synced.push({
            appKey: sp.appKey,
            planKey: sp.planKey,
            productId: JSON.stringify(cJson).slice(0, 180),
            status: cRes.status,
          });
        }
      }
      return jsonResponse({ ok: true, synced });
    }

    // 免费先投 2 个 DR 70+ 目录微交付钩子接口（先给真外链结果建立信任，再承接 $39 / $299 付费）
    if (url.pathname === "/api/free-directory-sample" && request.method === "POST") {
      if (!checkRateLimit(request, 8)) return jsonResponse({ ok: false, error: "Too many requests." }, 429);
      try {
        const body = (await request.json()) as {
          email?: string;
          targetUrl?: string;
        };
        const email = (body.email || "").trim().toLowerCase().slice(0, 120);
        const parsedTarget = parseSafePublicHttpsUrl(body.targetUrl || "");
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !parsedTarget) {
          return jsonResponse({ ok: false, error: "Please provide a valid work email and HTTPS URL." }, 400);
        }
        const country = ((request as Request & { cf?: { country?: string } }).cf?.country || "XX").slice(0, 8);
        if (env.DB) {
          await ensureEmailOutboxTable(env);
          await env.DB.prepare(
            `INSERT INTO checkout_intents (work_email, target_url, plan, country) VALUES (?1, ?2, 'free_2dir_sample', ?3)`
          )
            .bind(email, parsedTarget.origin, country)
            .run();
        }
        await sendResendEmail(env, {
          to: "hello@statementflow.win",
          fromLabel: "LaunchPulse Leads",
          subject: `🎯 [Free 2-Dir Proof Lead] ${parsedTarget.hostname} (${email})`,
          text: `Founder requested 2 free manual DR 70+ starter directory submissions:\n- Email: ${email}\n- URL: ${parsedTarget.origin}\n- Country: ${country}\n\nAction: Submit 2 quick starter listings & reply with live screenshot proof to close $299 DFY!`,
        });
        await sendResendEmail(env, {
          to: email,
          fromLabel: "Wang Guo · LaunchPulse",
          subject: `Queued: 2 Free DR 70+ Starter Submissions for ${parsedTarget.hostname}`,
          text: [
            `Hi there,`,
            ``,
            `We received your request for ${parsedTarget.hostname}!`,
            ``,
            `What happens next:`,
            `1. Our team will manually submit ${parsedTarget.hostname} to 2 verified public SaaS/AI directories from our Wave-1 list and email you the live receipt links within 24 hours (100% free, zero obligation).`,
            `2. Your live 12-point AEO & /llms.txt report remains bookmarked here: https://pulse.statementflow.win/audit/live?url=${encodeURIComponent(parsedTarget.origin)}`,
            ``,
            `Want to unlock all 100+ direct submit URLs immediately ($39 once) or have our team manually handle the entire campaign ($299)? Reply anytime to this email.`,
            ``,
            `— Wang Guo, LaunchPulse`,
          ].join("\n"),
        });
        return jsonResponse({
          ok: true,
          message: `Queued! We will email ${email} with 2 live starter directory submission receipts within 24 hours.`,
        });
      } catch {
        return jsonResponse({ ok: false, error: "Invalid request payload." }, 400);
      }
    }

    // 企业域名专业发信接口（基于 Resend DKIM/SPF 认证域 hello@mail.statementflow.win，彻底取代免费 Gmail 发 B2B 开发信）
    if (url.pathname === "/api/admin/send-outreach" && request.method === "POST") {
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      try {
        const body = (await request.json()) as {
          to?: string;
          subject?: string;
          text?: string;
          fromLabel?: string;
          slug?: string;
          channelTag?: string;
          showHnDomain?: string;
        };
        const to = (body.to || "").trim().toLowerCase();
        const subject = (body.subject || "").trim().slice(0, 180);
        const text = (body.text || "").trim().slice(0, 4000);
        const fromLabel = (body.fromLabel || "Wang Guo · LaunchPulse").trim().slice(0, 60);
        if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || !subject || !text) {
          return jsonResponse({ ok: false, error: "Missing valid to, subject, or text." }, 400);
        }
        const ok = await sendResendEmail(env, { to, subject, text, fromLabel });
        if (!ok) {
          return jsonResponse({ ok: false, error: "Resend delivery failed. Check RESEND_API_KEY." }, 502);
        }
        if (env.DB) {
          await ensureEmailOutboxTable(env);
          const slug = (body.slug || to.split("@")[1] || `lead-${Date.now()}`).toLowerCase().replace(/[^a-z0-9-_]/g, "-").slice(0, 64);
          await env.DB.prepare(
            `INSERT INTO outreach_logs (slug, recipient_email, channel, sent_at, last_event_at, last_event_type, follow_up_status)
             VALUES (?1, ?2, 'resend_domain', datetime('now'), datetime('now'), ?3, 'pending')
             ON CONFLICT(slug) DO UPDATE SET last_event_at = datetime('now'), last_event_type = ?3`
          )
            .bind(slug, to, (body.channelTag || "domain_outreach").slice(0, 40))
            .run();
          if (body.showHnDomain) {
            await env.DB.prepare(
              `UPDATE show_hn_prospects SET outreach_status = 'emailed' WHERE domain = ?1`
            )
              .bind(body.showHnDomain.trim().toLowerCase())
              .run();
          }
        }
        return jsonResponse({ ok: true, to, from: `${fromLabel} <hello@mail.statementflow.win>` });
      } catch {
        return jsonResponse({ ok: false, error: "Invalid outreach payload." }, 400);
      }
    }

    if ((url.pathname === "/directories" || url.pathname === "/directories/") && request.method === "GET") {
      return Response.redirect(`${url.origin}/tools/directory-finder`, 302);
    }

    // V2 边缘追踪短链跳转（/r/:code）与转化像素
    if (url.pathname.startsWith("/r/") && (request.method === "GET" || request.method === "HEAD")) {
      const code = url.pathname.slice(3).split("/")[0];
      return handleShortLinkRedirect(code, request, env);
    }
    if (url.pathname === "/api/pixel.js" && request.method === "GET") {
      return handlePixelScript();
    }
    if (url.pathname === "/api/pixel" && (request.method === "POST" || request.method === "OPTIONS")) {
      return handlePixelConversion(request, env);
    }

    // V2 注册登录认证接口（含 V3 Magic Link 无缝换取 Session + Admin HttpOnly 登录）
    if (url.pathname === "/api/auth/register" && request.method === "POST") {
      if (!checkRateLimit(request, 10)) return jsonResponse({ error: "Too many attempts." }, 429);
      return handleAuthRegister(request, env);
    }
    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      if (!checkRateLimit(request, 15)) return jsonResponse({ error: "Too many login attempts." }, 429);
      return handleAuthLogin(request, env);
    }
    if (url.pathname === "/api/auth/magic-exchange" && request.method === "POST") {
      if (!checkRateLimit(request, 15)) return jsonResponse({ error: "Too many attempts." }, 429);
      return handleMagicExchange(request, env);
    }
    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      return handleAuthLogout(request, env);
    }
    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      const user = await getSessionUser(request, env);
      return jsonResponse({ authenticated: Boolean(user), user });
    }
    if (url.pathname === "/api/admin/login" && request.method === "POST") {
      if (!checkRateLimit(request, 10)) return jsonResponse({ error: "Too many attempts." }, 429);
      return handleAdminLogin(request, env);
    }
    if (url.pathname === "/api/admin/logout" && request.method === "POST") {
      return handleAdminLogout();
    }

    // V4 客户控制台多项目聚合、Brand Kit、选站审批、买家雷达 Pro 与公开战报接口
    if (url.pathname === "/api/dashboard/overview" && request.method === "GET") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleV4DashboardOverview(request, env, user);
    }
    if (url.pathname === "/api/dashboard/campaign" && request.method === "POST") {
      return handleDashboardSaveCampaign(request, env);
    }
    if (url.pathname === "/api/dashboard/campaign" && request.method === "DELETE") {
      return handleDashboardDeleteCampaign(request, env);
    }
    if (url.pathname === "/api/dashboard/links" && request.method === "POST") {
      return handleDashboardCreateLink(request, env);
    }
    if (url.pathname === "/api/dashboard/links" && request.method === "DELETE") {
      return handleDashboardDeleteLink(request, env);
    }
    if (url.pathname === "/api/dashboard/directory-submit" && request.method === "POST") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleSelfSubmitDirectory(request, env, user);
    }
    if (url.pathname === "/api/dashboard/brand-kit" && request.method === "POST") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleSaveBrandKit(request, env, user);
    }
    if (url.pathname === "/api/dashboard/brand-kit/autofill" && request.method === "POST") {
      if (!checkRateLimit(request, 15)) return jsonResponse({ error: "Too many autofill requests. Wait 60s." }, 429);
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleAutofillBrandKit(request, env);
    }
    if (url.pathname === "/api/dashboard/directory-pref" && request.method === "POST") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleSaveDirectoryPref(request, env, user);
    }
    if (url.pathname === "/api/dashboard/radar/monitor" && request.method === "POST") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleSaveRadarMonitor(request, env, user);
    }
    if (url.pathname === "/api/dashboard/radar/scan" && request.method === "POST") {
      if (!checkRateLimit(request, 12)) return jsonResponse({ error: "Too many scans. Wait 60s." }, 429);
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleRunRadarScan(request, env, user);
    }
    if (url.pathname === "/api/dashboard/radar/generate-reply" && request.method === "POST") {
      if (!checkRateLimit(request, 20)) return jsonResponse({ error: "Too many AI reply requests. Wait 60s." }, 429);
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleGenerateRadarReply(request, env, user);
    }
    if (url.pathname === "/api/dashboard/radar/lead" && request.method === "POST") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleUpdateRadarLead(request, env, user);
    }
    if (url.pathname === "/api/dashboard/radar/test-webhook" && request.method === "POST") {
      if (!checkRateLimit(request, 8)) return jsonResponse({ error: "Too many test requests. Wait 60s." }, 429);
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleTestRadarWebhook(request);
    }
    if (url.pathname === "/api/dashboard/report-preview" && request.method === "GET") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleReportPreview(request, env, user);
    }
    if (url.pathname === "/api/dashboard/public-report" && request.method === "POST") {
      const user = await getSessionUser(request, env);
      if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
      return handleUpsertPublicReport(request, env, user);
    }
    if (url.pathname.startsWith("/api/public-report/") && request.method === "GET") {
      const shareId = url.pathname.replace("/api/public-report/", "").split("/")[0];
      return handleGetPublicReport(shareId, env);
    }

    // V4 管理员一键触发外链 HTTP/dofollow 验活巡检（支持单项目与全站模式）
    if (url.pathname === "/api/admin/verify-backlinks" && request.method === "POST") {
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      const body = (await request.json().catch(() => ({}))) as { scope?: "all" | "customer"; customerEmail?: string };
      const targetEmail = body.scope === "all" ? "" : (body.customerEmail || "").trim();
      const summary = await runBacklinkHealthCheck(env, targetEmail, 25);
      await logAdminAudit(env, request, "verify_backlinks", targetEmail || "all");
      return jsonResponse({ ok: true, scope: targetEmail ? "customer" : "all", ...summary });
    }

    // 管理员手工开通/变更客户套餐
    if (url.pathname === "/api/admin/grant-plan" && request.method === "POST") {
      return handleAdminGrantPlan(request, env);
    }

    // 管理员发送客户目录履约进展邮件
    if (url.pathname === "/api/admin/notify-customer" && request.method === "POST") {
      return handleAdminNotifyCustomer(request, env);
    }

    // V2 在线可视化管理台聚合接口（审计日志已移入鉴权通过后）
    if (url.pathname === "/api/admin/dashboard" && request.method === "GET") {
      return handleAdminDashboard(request, env);
    }

    if (url.pathname === "/api/scan" && request.method === "POST") {
      if (!checkRateLimit(request, 20)) return jsonResponse({ error: "Rate limit exceeded. Try again in 60s." }, 429);
      if (env.DB) {
        try {
          const cloned = (await request.clone().json()) as {
            url?: string;
            utmSource?: string;
            utmCampaign?: string;
          };
          const rawTarget = (cloned.url || "").trim();
          const hasOutreachSignal = Boolean(cloned.utmSource || cloned.utmCampaign);
          if (rawTarget && hasOutreachSignal) {
            const parsedHost = new URL(
              /^https?:\/\//i.test(rawTarget) ? rawTarget : `https://${rawTarget}`
            ).hostname
              .replace(/^www\./i, "")
              .toLowerCase();
            if (parsedHost) {
              const prevLead = await env.DB.prepare(
                `SELECT slug, recipient_email, page_views FROM outreach_logs
                 WHERE (LOWER(recipient_email) LIKE '%@' || ?1 OR LOWER(slug) LIKE '%' || ?2 || '%')
                   AND recipient_email != ''
                 ORDER BY id DESC LIMIT 1`
              )
                .bind(parsedHost, parsedHost.split(".")[0] || parsedHost)
                .first<{ slug: string; recipient_email: string; page_views: number }>();
              await env.DB.prepare(
                `UPDATE outreach_logs
                 SET page_views = page_views + 1,
                     last_event_at = datetime('now'),
                     last_event_type = 'lp:audit_live_view'
                 WHERE LOWER(recipient_email) LIKE '%@' || ?1
                    OR LOWER(slug) LIKE '%' || ?2 || '%'`
              )
                .bind(parsedHost, parsedHost.split(".")[0] || parsedHost)
                .run();
              if (prevLead && (prevLead.page_views === 0 || prevLead.page_views === 2)) {
                await sendResendEmail(env, {
                  to: "hello@statementflow.win",
                  subject: `🔥 [LaunchPulse Hot Lead Online] ${prevLead.recipient_email} opened audit (${prevLead.page_views + 1}x)`,
                  text: `Warm prospect is actively viewing their LaunchPulse audit right now:\n- Prospect: ${prevLead.recipient_email} (${prevLead.slug})\n- Domain: ${parsedHost}\n- Views: ${prevLead.page_views + 1}\n\nFollow up within 15 minutes while you are top of mind!`,
                });
              }
            }
          }
        } catch {
          // 归因统计失败不阻塞实时扫描主链路
        }
      }
      return handleDeepLiveScan(request, env);
    }
    if (url.pathname === "/api/track" && request.method === "POST") {
      if (!checkRateLimit(request, 60)) return jsonResponse({ ok: true, throttled: true }, 429);
      return handleTrack(request, env);
    }
    if (url.pathname === "/api/lead-intent" && request.method === "POST") {
      if (!checkoutRequestOriginAllowed(request, LP_CHECKOUT_ORIGINS)) {
        return jsonResponse({ ok: false, error: "Lead requests must come from pulse.statementflow.win." }, 403);
      }
      if (!checkRateLimit(request, 15)) return jsonResponse({ ok: true, throttled: true }, 429);
      const parsedLead = await readLeadJsonObject(request);
      if (!parsedLead.ok) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
      try {
        const body = parsedLead.body as {
          email?: unknown;
          targetUrl?: unknown;
          plan?: unknown;
        };
        const email = (typeof body.email === "string" ? body.email : "").trim().toLowerCase();
        const targetUrl = (typeof body.targetUrl === "string" ? body.targetUrl : "").trim().slice(0, 240);
        const plan = typeof body.plan === "string" && ["blitz", "radar", "dfy"].includes(body.plan) ? body.plan : "blitz";
        if (!email || !leadEmailFormatValid(email) || leadEmailDomainBlocked(email)) {
          return jsonResponse({ ok: false, error: "Invalid email" }, 400);
        }
        const leadIp = (request.headers.get("cf-connecting-ip") || "0.0.0.0").slice(0, 64);
        const guard = await checkDurableLeadLimits(env.DB as LeadGuardDb | undefined, "launchpulse", leadIp, email);
        if (guard === "limited") return jsonResponse({ ok: false, error: "Too many submissions." }, 429);
        if (guard === "unavailable") return jsonResponse({ ok: false, error: "Could not record intent right now." }, 503);
        const country = ((request as Request & { cf?: { country?: string } }).cf?.country || "XX").slice(0, 8);
        if (env.DB) {
          await ensureEmailOutboxTable(env);
          await env.DB.prepare(
            `INSERT INTO checkout_intents (work_email, target_url, plan, country) VALUES (?1, ?2, ?3, ?4)`
          )
            .bind(email, targetUrl, plan, country)
            .run();
        }
        if (plan === "dfy" && (await ownerLeadNotificationAllowed(env.DB as LeadGuardDb | undefined))) {
          await sendResendEmail(env, {
            to: "hello@statementflow.win",
            subject: `🔥 [LaunchPulse $299 DFY Intent] ${email} (${targetUrl || "no-url"})`,
            text: `Founder initiated $299 Done-For-You checkout:\n- Email: ${email}\n- Target URL: ${targetUrl}\n- Country: ${country}`,
          });
        }
        return jsonResponse({ ok: true });
      } catch {
        return jsonResponse({ ok: false }, 400);
      }
    }
    if (url.pathname === "/api/checkout" && request.method === "POST") {
      if (!checkoutRequestOriginAllowed(request, LP_CHECKOUT_ORIGINS)) {
        return jsonResponse({ error: "Checkout requests must come from pulse.statementflow.win." }, 403);
      }
      if (!checkRateLimit(request, CHECKOUT_RATE_PER_MINUTE)) return jsonResponse({ error: "Too many checkout attempts." }, 429);
      return handleCheckout(request, env);
    }
    if (url.pathname === "/api/d/checkout" && request.method === "POST") {
      // relief 通过服务端转发调用本接口，并带上 Origin: https://relief.statementflow.win
      if (!checkoutRequestOriginAllowed(request, D_CHECKOUT_ORIGINS)) {
        return jsonResponse({ ok: false, error: "Checkout requests must come from relief.statementflow.win." }, 403);
      }
      if (!checkRateLimit(request, CHECKOUT_RATE_PER_MINUTE)) return jsonResponse({ ok: false, error: "Too many checkout attempts." }, 429);
      const parsedBody = await readCheckoutJsonObject(request);
      if (!parsedBody.ok) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
      const creemApiKey = env.CREEM_API_KEY?.trim();
      if (!creemApiKey || !env.DB) {
        return jsonResponse({ ok: false, error: "Creem checkout unavailable." }, 503);
      }
      try {
        const body = parsedBody.body as { email?: string; stateCode?: string };
        const email = String(body.email || "").trim().toLowerCase().slice(0, 120);
        const stateCode = String(body.stateCode || "CA").trim().toUpperCase().slice(0, 2);
        await ensureEmailOutboxTable(env);

        let skuRow = await env.DB.prepare(
          `SELECT product_id FROM creem_sku_overrides WHERE app_key = 'd' AND plan_key = 'diy_kit' LIMIT 1`
        )
          .first<{ product_id: string }>()
          .catch(() => null);

        if (!skuRow?.product_id) {
          const prodRes = await fetch("https://api.creem.io/v1/products", {
            method: "POST",
            headers: {
              "x-api-key": creemApiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              name: "ClearSlate Relief — IRS §6651 Penalty Abatement & Fresh Start DIY Kit",
              description:
                "Instant access to pre-filled IRS Form 843 Penalty Abatement templates, First-Time Abate phone & letter scripts, Form 9465/433-A checklist, and 50-state SOL guide.",
              price: 1900,
              currency: "USD",
              billing_type: "onetime",
            }),
          });
          const prodJson = (await prodRes.json().catch(() => ({}))) as { id?: string };
          if (prodRes.ok && prodJson.id) {
            await env.DB.prepare(
              `INSERT INTO creem_sku_overrides (app_key, plan_key, product_id, price_usd, updated_at)
               VALUES ('d', 'diy_kit', ?1, 19, datetime('now'))
               ON CONFLICT(app_key, plan_key) DO UPDATE SET product_id = ?1, price_usd = 19, updated_at = datetime('now')`
            )
              .bind(prodJson.id)
              .run();
            skuRow = { product_id: prodJson.id };
          }
        }

        if (!skuRow?.product_id) {
          return jsonResponse({ ok: false, error: "Unable to initialize $19 Creem product." }, 502);
        }

        const creemPayload: Record<string, unknown> = {
          product_id: skuRow.product_id,
          success_url: "https://relief.statementflow.win/diy-kit",
          request_id: `d_diy_${Date.now()}`,
          metadata: {
            app: "clearslate",
            plan: "d_diy_kit",
            stateCode,
            email,
          },
        };
        if (email && email.includes("@")) {
          creemPayload.customer = { email };
        }

        const creemRes = await fetch("https://api.creem.io/v1/checkouts", {
          method: "POST",
          headers: {
            "x-api-key": creemApiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(creemPayload),
        });
        const creemJson = (await creemRes.json().catch(() => ({}))) as { checkout_url?: string };
        if (creemRes.ok && creemJson.checkout_url) {
          await logCheckoutSessionCreated(env, request, "relief", "diy_kit", Boolean(email && email.includes("@")), { stateCode });
          return jsonResponse({
            ok: true,
            mode: "live_redirect",
            checkoutUrl: creemJson.checkout_url,
            productId: skuRow.product_id,
            amountUsd: 19,
          });
        }
        return jsonResponse({
          ok: true,
          mode: "hosted_product_redirect",
          checkoutUrl: `https://www.creem.io/product/${skuRow.product_id}`,
          productId: skuRow.product_id,
          amountUsd: 19,
        });
      } catch {
        return jsonResponse({ ok: false, error: "Checkout creation error." }, 500);
      }
    }
    if (url.pathname === "/api/d/verify-checkout" && request.method === "POST") {
      if (!checkRateLimit(request, 20)) return jsonResponse({ ok: false, unlocked: false }, 429);
      const creemApiKey = env.CREEM_API_KEY?.trim();
      if (!creemApiKey || !env.DB) return jsonResponse({ ok: false, unlocked: false }, 503);
      try {
        const body = (await request.json().catch(() => ({}))) as { checkoutId?: string };
        const checkoutId = String(body.checkoutId || "").trim();
        if (!checkoutId || checkoutId.length < 4 || checkoutId.length > 96) {
          return jsonResponse({ ok: false, unlocked: false, error: "Invalid checkoutId" }, 400);
        }
        type CreemDShape = {
          id?: string;
          status?: string;
          customer?: { email?: string };
          order?: { id?: string; amount?: number };
          metadata?: { plan?: string; stateCode?: string };
        };
        const fetchSession = async (): Promise<CreemDShape | null> => {
          const r = await fetch(
            `https://api.creem.io/v1/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`,
            { headers: { "x-api-key": creemApiKey } }
          );
          if (!r.ok) return null;
          return (await r.json()) as CreemDShape;
        };
        let sessionData = await fetchSession();
        if (sessionData && sessionData.status !== "completed") {
          await new Promise((res) => setTimeout(res, 1200));
          const retried = await fetchSession();
          if (retried) sessionData = retried;
        }
        if (!sessionData || sessionData.status !== "completed") {
          return jsonResponse({ ok: false, unlocked: false, status: sessionData?.status || "pending" }, 402);
        }
        const orderId = sessionData.order?.id || sessionData.id || checkoutId;
        const email = (sessionData.customer?.email || "").trim().toLowerCase();
        const stateCode = (sessionData.metadata?.stateCode || "CA").slice(0, 2);
        const amountUsd = Math.round((sessionData.order?.amount || 1900) / 100);

        await env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS d_orders (
             order_id TEXT PRIMARY KEY,
             checkout_id TEXT NOT NULL,
             customer_email TEXT NOT NULL DEFAULT '',
             state_code TEXT NOT NULL DEFAULT 'CA',
             amount_usd INTEGER NOT NULL DEFAULT 19,
             status TEXT NOT NULL DEFAULT 'paid',
             created_at TEXT NOT NULL DEFAULT (datetime('now'))
           )`
        ).run();

        const existing = await env.DB.prepare(`SELECT order_id FROM d_orders WHERE order_id = ?1 LIMIT 1`)
          .bind(orderId)
          .first<{ order_id: string }>();

        if (!existing) {
          await env.DB.prepare(
            `INSERT INTO d_orders (order_id, checkout_id, customer_email, state_code, amount_usd, status)
             VALUES (?1, ?2, ?3, ?4, ?5, 'paid')`
          )
            .bind(orderId, checkoutId, email, stateCode, amountUsd)
            .run();

          await env.DB.prepare(
            `INSERT INTO email_outbox (from_label, to_email, subject, body_text, status)
             VALUES ('Plan D Creem Engine', 'hello@statementflow.win', ?1, ?2, 'pending')`
          )
            .bind(
              `💰 [Plan D Paid $${amountUsd}] ClearSlate DIY Kit (${stateCode})`,
              `Plan D Creem Live order confirmed!\nOrder ID: ${orderId}\nCheckout ID: ${checkoutId}\nCustomer Email: ${email || "(none)"}\nState: ${stateCode}\nAmount: $${amountUsd}`
            )
            .run()
            .catch(() => {});
        }
        return jsonResponse({ ok: true, unlocked: true, orderId, email, stateCode, amountUsd });
      } catch {
        return jsonResponse({ ok: false, unlocked: false }, 500);
      }
    }
    if (url.pathname === "/api/checkout/claim" && request.method === "POST") {
      if (!checkRateLimit(request, 15)) return jsonResponse({ error: "Too many verification attempts." }, 429);
      return handleCheckoutClaim(request, env);
    }
    if (url.pathname === "/api/webhook" && request.method === "POST") {
      return handleWebhook(request, env);
    }
    if (url.pathname === "/api/portal/lookup" && request.method === "POST") {
      if (!checkRateLimit(request, 15)) return jsonResponse({ error: "Too many lookup attempts." }, 429);
      return handlePortalLookup(request, env);
    }
    if (url.pathname === "/api/portal/verify-unlock" && request.method === "POST") {
      if (!checkRateLimit(request, 20)) return jsonResponse({ unlocked: false, error: "Too many attempts." }, 429);
      if (!env.DB) return jsonResponse({ unlocked: false });
      try {
        const body = (await request.json()) as { token?: string; slug?: string };
        const token = (body.token || "").trim();
        if (token) {
          const row = await env.DB.prepare(
            `SELECT plan, token_expires_at FROM customers_orders WHERE magic_token = ?1 AND status = 'active' LIMIT 1`
          )
            .bind(token)
            .first<{ plan: string; token_expires_at?: string }>();
          const expired = Boolean(row?.token_expires_at) && new Date(row!.token_expires_at!).getTime() < Date.now();
          if (!row || expired) return jsonResponse({ unlocked: false, plan: null });
          return jsonResponse({ unlocked: true, plan: row.plan });
        }
        // 严禁凭裸邮箱枚举订单：无 Magic Token 时仅允许已登录本人会话校验
        const sessionUser = await getSessionUser(request, env);
        if (!sessionUser) return jsonResponse({ unlocked: false, plan: null });
        const row = await env.DB.prepare(
          `SELECT plan FROM customers_orders WHERE customer_email = ?1 AND status = 'active' ORDER BY id DESC LIMIT 1`
        )
          .bind(sessionUser.email)
          .first<{ plan: string }>();
        return jsonResponse({ unlocked: Boolean(row), plan: row?.plan || null });
      } catch {
        return jsonResponse({ unlocked: false }, 400);
      }
    }
    if (url.pathname === "/api/portal/lead-status" && request.method === "POST") {
      if (!env.DB) return jsonResponse({ ok: true, persisted: false });
      try {
        const body = (await request.json()) as {
          token?: string;
          slug?: string;
          leadId?: string;
          status?: string;
          title?: string;
          url?: string;
          source?: string;
          community?: string;
        };
        const token = (body.token || "").trim();
        // 严禁匿名写 D1，必须持有有效付费 Magic Token 才能持久化到生产库
        if (!token) {
          return jsonResponse({ ok: true, persisted: false, reason: "demo_local_only" });
        }
        const owner = await env.DB.prepare(
          `SELECT customer_email, token_expires_at FROM customers_orders WHERE magic_token = ?1 AND status = 'active' LIMIT 1`
        )
          .bind(token)
          .first<{ customer_email: string; token_expires_at?: string }>();
        const isTokExpired =
          Boolean(owner?.token_expires_at) &&
          new Date(owner!.token_expires_at!).getTime() < Date.now();
        if (!owner || isTokExpired) {
          return jsonResponse({ error: "Unauthorized or expired token" }, 401);
        }
        const leadId = (body.leadId || "").slice(0, 80);
        const status = ["new", "replied", "won", "archived"].includes(body.status || "")
          ? body.status
          : "new";
        if (!leadId) return jsonResponse({ error: "Missing leadId" }, 400);
        await env.DB.prepare(
          `INSERT INTO radar_deliveries (customer_email, slug, lead_id, source, community, title, excerpt, url, lead_status)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?8)
           ON CONFLICT(customer_email, lead_id) DO UPDATE SET lead_status = ?8`
        )
          .bind(
            owner.customer_email,
            body.slug || "",
            leadId,
            body.source || "Community",
            body.community || "",
            (body.title || "").slice(0, 160),
            body.url || "",
            status
          )
          .run();
        return jsonResponse({ ok: true, persisted: true, status });
      } catch {
        return jsonResponse({ ok: false }, 400);
      }
    }
    if (url.pathname === "/api/admin/overview" && request.method === "GET") {
      return handleAdminOverview(request, env);
    }

    // 动态报告入库接口（受 ADMIN_API_KEY 保护，新增客户 1 秒写入 D1 立即上线无需重新 build）
    if (url.pathname === "/api/admin/ingest" && request.method === "POST") {
      if (!checkRateLimit(request, 15)) return jsonResponse({ error: "Too many requests" }, 429);
      const adminKey = env.ADMIN_API_KEY?.trim();
      const provided = request.headers.get("x-admin-key") || "";
      if (!adminKey || !provided || !(await timingSafeEqualSecret(provided, adminKey))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
      try {
        const rep = (await request.json()) as {
          slug?: string;
          productName?: string;
          targetUrl?: string;
          domain?: string;
          overallScore?: number;
          leaks?: unknown[];
          buyerLeads?: unknown[];
          videoUrl?: string;
          posterUrl?: string;
          founderContact?: string;
        };
        const slug = (rep.slug || "").toLowerCase().replace(/[^a-z0-9-_]/g, "");
        if (!slug || !rep.productName || !rep.targetUrl) {
          return jsonResponse({ error: "Missing required report fields" }, 400);
        }
        await logAdminAudit(env, request, "ingest_report", slug);
        await env.DB.prepare(
          `INSERT INTO audits_assets (slug, product_name, target_url, domain, overall_score, leaks_count, leads_count, video_url, poster_url, report_json, scanned_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, datetime('now'))
           ON CONFLICT(slug) DO UPDATE SET
             overall_score = ?5, leaks_count = ?6, leads_count = ?7, video_url = ?8, poster_url = ?9, report_json = ?10, scanned_at = datetime('now')`
        )
          .bind(
            slug,
            rep.productName,
            rep.targetUrl,
            rep.domain || "",
            Number(rep.overallScore || 60),
            Array.isArray(rep.leaks) ? rep.leaks.length : 0,
            Array.isArray(rep.buyerLeads) ? rep.buyerLeads.length : 0,
            rep.videoUrl || "",
            rep.posterUrl || "",
            JSON.stringify(rep)
          )
          .run();
        return jsonResponse({ ok: true, slug, liveUrl: `/audit/live?s=${slug}` });
      } catch {
        return jsonResponse({ error: "Invalid ingest payload" }, 400);
      }
    }

    // 管理员回填客户真实目录外链收录结果接口（支持单条与批量更新、截图凭证回填与 URL 校验）
    if (url.pathname === "/api/admin/directory-update" && request.method === "POST") {
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
      try {
        interface DirUpdateEntry {
          directoryId?: string;
          directoryName?: string;
          directoryUrl?: string;
          dr?: number;
          category?: string;
          status?: "queued" | "submitted" | "live";
          liveBacklinkUrl?: string;
          proofScreenshotUrl?: string;
          scheduledWave?: number;
        }
        const body = (await request.json()) as DirUpdateEntry & {
          customerEmail?: string;
          campaignId?: number;
          slug?: string;
          items?: DirUpdateEntry[];
        };
        const email = (body.customerEmail || "").trim().toLowerCase();
        if (!email) return jsonResponse({ error: "Missing customerEmail" }, 400);
        const campaignId = Number(body.campaignId || 0);
        const entries: DirUpdateEntry[] =
          Array.isArray(body.items) && body.items.length > 0 ? body.items.slice(0, 50) : [body];

        let updatedCount = 0;
        for (const item of entries) {
          const dirId = (item.directoryId || "").trim();
          if (!dirId) continue;
          const st = ["queued", "submitted", "live"].includes(item.status || "") ? item.status! : "submitted";
          const rawLive = (item.liveBacklinkUrl || "").trim();
          if (rawLive && !parseSafePublicHttpsUrl(rawLive)) {
            return jsonResponse({ error: `Invalid live backlink URL for ${dirId}` }, 400);
          }
          const rawProof = (item.proofScreenshotUrl || "").trim();
          if (rawProof && !parseSafePublicHttpsUrl(rawProof)) {
            return jsonResponse({ error: `Invalid proof screenshot URL for ${dirId}` }, 400);
          }
          await env.DB.prepare(
            `INSERT INTO directory_submissions (customer_email, slug, directory_id, directory_name, directory_url, dr, category, status, live_backlink_url, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, datetime('now'))
             ON CONFLICT(customer_email, directory_id) DO UPDATE SET
               slug = COALESCE(NULLIF(?2, ''), slug),
               status = ?8,
               live_backlink_url = CASE WHEN ?9 != '' OR ?8 = 'queued' THEN ?9 ELSE live_backlink_url END,
               updated_at = datetime('now')`
          )
            .bind(
              email,
              body.slug || "",
              dirId,
              item.directoryName || dirId,
              item.directoryUrl || "",
              Number(item.dr || 50),
              item.category || "SaaS Directory",
              st,
              rawLive
            )
            .run();

          if (rawProof || item.scheduledWave) {
            const wave = [1, 2, 3].includes(Number(item.scheduledWave)) ? Number(item.scheduledWave) : 1;
            await env.DB.prepare(
              `INSERT INTO directory_health_checks (customer_email, campaign_id, directory_id, scheduled_wave, proof_screenshot_url, updated_at)
               VALUES (?1, ?2, ?3, ?4, ?5, datetime('now'))
               ON CONFLICT(customer_email, campaign_id, directory_id) DO UPDATE SET
                 scheduled_wave = ?4, proof_screenshot_url = COALESCE(NULLIF(?5, ''), proof_screenshot_url), updated_at = datetime('now')`
            )
              .bind(email, campaignId, dirId, wave, rawProof.slice(0, 400))
              .run();
          }
          updatedCount += 1;
        }

        if (updatedCount === 0) return jsonResponse({ error: "Missing directoryId" }, 400);
        await logAdminAudit(
          env,
          request,
          entries.length > 1 ? "directory_batch_update" : "directory_update",
          `${body.slug || email}:${entries[0]?.directoryId || "batch"}:${updatedCount}`
        );
        return jsonResponse({ ok: true, updatedCount });
      } catch {
        return jsonResponse({ error: "Invalid directory update payload" }, 400);
      }
    }

    // 动态读取 D1 报告 JSON（供 /audit/live?s=<slug> 秒级渲染）
    if (url.pathname.startsWith("/api/audit/") && request.method === "GET") {
      if (!env.DB) return jsonResponse({ error: "DB not bound" }, 500);
      const slug = url.pathname.replace("/api/audit/", "").toLowerCase().replace(/[^a-z0-9-_]/g, "");
      if (!slug) return jsonResponse({ error: "Missing slug" }, 400);
      const row = await env.DB.prepare(`SELECT report_json FROM audits_assets WHERE slug = ?1 LIMIT 1`)
        .bind(slug)
        .first<{ report_json: string }>();
      if (!row) return jsonResponse({ error: "Report not found" }, 404);
      return new Response(row.report_json, {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
      });
    }

    // V4 公开战报洁净短路径（/report/:shareId -> 内部直读无后缀 /report，规避 Cloudflare Assets 307 去 .html 重定向丢参）
    if (/^\/report\/[a-zA-Z0-9-_]+$/.test(url.pathname) && request.method === "GET") {
      const rewritten = new Request(new URL("/report", url.origin).toString(), request);
      const rptResp = await env.ASSETS.fetch(rewritten);
      const rptHeaders = new Headers(rptResp.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        if (!rptHeaders.has(k)) rptHeaders.set(k, v);
      }
      return new Response(rptResp.body, {
        status: rptResp.status,
        statusText: rptResp.statusText,
        headers: rptHeaders,
      });
    }

    if (url.pathname.startsWith("/api/")) {
      return jsonResponse({ error: "API endpoint not found" }, 404);
    }

    const assetResp = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResp.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (!headers.has(k)) headers.set(k, v);
    }
    return new Response(assetResp.body, {
      status: assetResp.status,
      statusText: assetResp.statusText,
      headers,
    });
  },

  /**
   * 每日 UTC 13:00（北京时间 21:00）全自动闭环巡检（严格控制外部 fetch 总数 <= 36 次，彻底规避 Cloudflare Workers 50 次子请求熔断）：
   * 1. 优先消费共享 D1 email_outbox 待发队列（上限 5 次）
   * 2. 优先抓取最新 Show HN 首发项目（上限 3 个新站 <= 16 次）并立即执行黄金窗口自动外呼（上限 3 封 <= 6 次）
   * 3. 轮询活跃付费客户买家雷达（HN + GitHub + DEV.to，按 last_scanned_at 轮转）
   * 4. 轮询最久未检的 4 条外链健康度（<= 4 次）
   * 5. 发送三系统聚合 CEO 经营日报（1 次）
   * 每一步写入 cron_runs，失败不再静默吞掉。
   */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    if (!env.DB) return;
    await ensureCronRunsTable(env);
    const cronRecords: CronRunRecord[] = [];

    const outboxStep = await runCronStep(env, "email_outbox_flush", { sent: 0 }, async () => {
      const sent = await flushSharedEmailOutbox(env, 5);
      return { sent };
    });
    cronRecords.push(outboxStep.record);

    // 2. 自动抓取当日最新 Show HN 首发 SaaS 站点入池（严格控量 3 站，留足发信配额）
    const harvestFallback = {
      scanned: 0,
      withEmail: 0,
      items: [] as Array<{ domain: string; email: string; score: number; auditUrl: string }>,
    };
    const harvestStep = await runCronStep(env, "show_hn_harvest", harvestFallback, async () => {
      return harvestDailyShowHnLaunches(env, 3);
    });
    cronRecords.push(harvestStep.record);
    const hnHarvest = harvestStep.value;

    // 3. 黄金首发窗口改为“仅入池+日报人工精筛”，不再盲目全自动发通用模板冷邮件（避免群发感拉低打开率与域名信誉）
    // 注：高意向收银台弃单挽回（下方 3b）与每日人工精编入库队列（上方 1. flushSharedEmailOutbox）保持全自动发出
    const autoOutreachSent = 0;

    // 3b. 收银台弃单自动温和挽回（扫描过去 1h~48h 填了邮箱但未完成付款的 checkout_intents，每轮上限 2 封严控子请求配额）
    const abandonStep = await runCronStep(env, "abandoned_checkout_recovery", { recovered: 0 }, async () => {
      let recovered = 0;
      const abandoned = await env.DB!.prepare(
        `SELECT ci.work_email, ci.target_url, ci.plan
         FROM checkout_intents ci
         WHERE ci.created_at <= datetime('now', '-1 hour')
           AND ci.created_at >= datetime('now', '-48 hours')
           AND NOT EXISTS (
             SELECT 1 FROM customers_orders co
             WHERE LOWER(co.customer_email) = LOWER(ci.work_email) AND co.status = 'active'
           )
           AND NOT EXISTS (
             SELECT 1 FROM outreach_logs ol
             WHERE LOWER(ol.recipient_email) = LOWER(ci.work_email) AND ol.last_event_type = 'abandoned_checkout_recovery'
           )
         GROUP BY LOWER(ci.work_email)
         ORDER BY MAX(ci.id) DESC
         LIMIT 2`
      ).all<{ work_email: string; target_url: string; plan: string }>();

      for (const ab of abandoned.results || []) {
        const abEmail = (ab.work_email || "").trim().toLowerCase();
        if (!abEmail || !abEmail.includes("@")) continue;
        const abTarget = ab.target_url || "your product";
        const abAuditUrl = ab.target_url
          ? `https://pulse.statementflow.win/audit/live?url=${encodeURIComponent(ab.target_url)}&utm_source=abandon_recovery&utm_campaign=abandon_${encodeURIComponent(abEmail.split("@")[1] || "lead")}`
          : "https://pulse.statementflow.win";
        const recOk = await sendResendEmail(env, {
          to: abEmail,
          fromLabel: "Wang Guo · LaunchPulse",
          subject: `Quick check-in on your LaunchPulse setup (${abTarget})`,
          text: [
            `Hi there,`,
            ``,
            `Noticed you started unlocking LaunchPulse (${ab.plan === "dfy" ? "$299 Done-For-You Concierge" : "$39 100+ Directory Starter Kit"}) for ${abTarget} earlier — just checking if you hit any checkout snag or had a question.`,
            ``,
            `If you'd like to verify our manual submission quality before paying a cent: reply "sample" to this email and I will manually submit ${abTarget} to 2 curated directories free within 24 hours and send over the live screenshot proof.`,
            ``,
            `Or resume anytime here: ${abAuditUrl}`,
            ``,
            `Best,`,
            `Wang Guo`,
            `Founder, LaunchPulse`,
          ].join("\n"),
        });
        if (recOk) {
          recovered += 1;
          const recSlug = `abandon-${abEmail.replace(/[^a-z0-9]/gi, "-").slice(0, 48)}`;
          await env.DB!.prepare(
            `INSERT INTO outreach_logs (slug, recipient_email, channel, sent_at, last_event_at, last_event_type, follow_up_status)
             VALUES (?1, ?2, 'abandon_recovery', datetime('now'), datetime('now'), 'abandoned_checkout_recovery', 'sent')
             ON CONFLICT(slug) DO UPDATE SET last_event_at = datetime('now'), last_event_type = 'abandoned_checkout_recovery', follow_up_status = 'sent'`
          )
            .bind(recSlug, abEmail)
            .run();
        }
      }
      return { recovered };
    });
    cronRecords.push(abandonStep.record);

    const radarFallback = {
      monitorsAvailable: 0,
      monitorsScanned: 0,
      leadsInserted: 0,
      fetchesUsed: 0,
      failedScans: 0,
      sourceHits: "",
      sourceOk: "none",
      sourceErrors: "",
    };
    const radarStep = await runCronStep(env, "buyer_radar", radarFallback, () => runScheduledBuyerRadar(env));
    cronRecords.push(radarStep.record);

    // 5. 轮询最久未检的 4 条已收录外链（严格将外链验活放在发信之后，绝不挤占核心发信子请求配额）
    const backlinkFallback = { checked: 0, verifiedLive: 0, dofollowCount: 0 };
    const backlinkStep = await runCronStep(env, "backlink_health", backlinkFallback, () =>
      runBacklinkHealthCheck(env, "", 4)
    );
    cronRecords.push(backlinkStep.record);
    const backlinkSummary = backlinkStep.value;

    // 3b. 只读搜索收录检查（失败不影响日报发送）
    const indexingFallback = { lines: [`   • Indexing check failed to run this time.`], sampled: 0 };
    const indexingStep = await runCronStep(env, "indexing_check", indexingFallback, async () => {
      const result = await Promise.race([
        runIndexingCheck(env),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("indexing check timeout")), 25000)),
      ]);
      return { lines: result.lines, sampled: result.lines.length };
    });
    cronRecords.push(indexingStep.record);
    const indexingLines = indexingStep.value.lines;

    // 4. 每日四系统（A1+A2+B+D）统一全自动 CEO 经营日报（含当日自动捕获的 Show HN 新站与 Plan D $10k+ CPL 线索）
    try {
      const [lp24h, sf24h, hc24h, clicks24h, sfEvents24h, hcEvents24h, dLeads24h, dEvents24h] = await Promise.all([
        env.DB.prepare(
          `SELECT COUNT(*) as cnt, COALESCE(SUM(amount_usd), 0) as rev FROM customers_orders WHERE status = 'active' AND created_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number; rev: number }>()
          .catch(() => ({ cnt: 0, rev: 0 })),
        env.DB.prepare(
          `SELECT COUNT(*) as cnt, COALESCE(SUM(amount_usd), 0) as rev FROM sf_orders WHERE status = 'completed' AND created_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number; rev: number }>()
          .catch(() => ({ cnt: 0, rev: 0 })),
        env.DB.prepare(
          `SELECT COUNT(*) as cnt, COALESCE(SUM(amount_usd), 0) as rev FROM hc_orders WHERE status = 'completed' AND created_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number; rev: number }>()
          .catch(() => ({ cnt: 0, rev: 0 })),
        env.DB.prepare(
          `SELECT COUNT(*) as cnt FROM link_clicks WHERE clicked_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number }>()
          .catch(() => ({ cnt: 0 })),
        env.DB.prepare(
          `SELECT COUNT(*) as cnt FROM sf_funnel_events WHERE created_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number }>()
          .catch(() => ({ cnt: 0 })),
        env.DB.prepare(
          `SELECT COUNT(*) as cnt FROM hc_funnel_events WHERE created_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number }>()
          .catch(() => ({ cnt: 0 })),
        env.DB.prepare(
          `SELECT COUNT(*) as cnt, COALESCE(SUM(qualified_10k), 0) as qual FROM d_cpl_leads WHERE created_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number; qual: number }>()
          .catch(() => ({ cnt: 0, qual: 0 })),
        env.DB.prepare(
          `SELECT COUNT(*) as cnt FROM d_funnel_events WHERE created_at >= datetime('now', '-24 hours')`
        )
          .first<{ cnt: number }>()
          .catch(() => ({ cnt: 0 })),
      ]);

      const total24hOrders = Number(lp24h?.cnt || 0) + Number(sf24h?.cnt || 0) + Number(hc24h?.cnt || 0);
      const total24hRev = Number(lp24h?.rev || 0) + Number(sf24h?.rev || 0) + Number(hc24h?.rev || 0);
      const dQual24h = Number(dLeads24h?.qual || 0);
      const hnLeadLines = hnHarvest.items.map(
        (it) => `   • ${it.domain} (Score ${it.score}/100 | Email: ${it.email || "none"}) -> ${it.auditUrl}`
      );

      await sendResendEmail(env, {
        to: "hello@statementflow.win",
        fromLabel: "Overseas Growth OS",
        subject: `📊 Daily Auto-Digest: $${total24hRev} (24h) · ${total24hOrders} Orders · ${dQual24h} CPL Leads · ${Number(clicks24h?.cnt || 0)} Clicks`,
        text: [
          `Automated 24-Hour Operating Digest (${new Date().toISOString().slice(0, 10)}):`,
          ``,
          `1. Revenue, Orders & CPL Leads (Last 24h): $${total24hRev} USD (${total24hOrders} SaaS orders | ${dQual24h} $10k+ CPL leads)`,
          `   • Plan A1 (StatementFlow): ${Number(sf24h?.cnt || 0)} orders ($${Number(sf24h?.rev || 0)}) | ${Number(sfEvents24h?.cnt || 0)} funnel events`,
          `   • Plan A2 (HardCall B2B):  ${Number(hc24h?.cnt || 0)} orders ($${Number(hc24h?.rev || 0)}) | ${Number(hcEvents24h?.cnt || 0)} funnel events`,
          `   • Plan B  (LaunchPulse):   ${Number(lp24h?.cnt || 0)} orders ($${Number(lp24h?.rev || 0)}) | ${Number(clicks24h?.cnt || 0)} tracked clicks`,
          `   • Plan D  (Tax/Debt CPL):  ${Number(dLeads24h?.cnt || 0)} leads (${dQual24h} qualified >=$10k) | ${Number(dEvents24h?.cnt || 0)} state/calc views`,
          ``,
          `2. Backlink Health Patrol:`,
          `   • Checked: ${backlinkSummary.checked} | Live HTTP 200: ${backlinkSummary.verifiedLive} | Dofollow: ${backlinkSummary.dofollowCount}`,
          ``,
          `3. Search Indexing Check (read-only, credential-free signals):`,
          ...indexingLines,
          ``,
          `4. Auto-Harvested Show HN Founder Leads (Today: ${hnHarvest.scanned} scanned, ${hnHarvest.withEmail} with email, ${autoOutreachSent} auto-emailed via hello@mail.statementflow.win):`,
          ...(hnLeadLines.length > 0 ? hnLeadLines : [`   • No new un-scanned Show HN domains in this window.`]),
          ``,
          `5. Nightly cron_runs (failures are recorded instead of swallowed):`,
          ...formatCronDigestLines(cronRecords),
          ``,
          `Admin Console: https://pulse.statementflow.win/admin`,
        ].join("\n"),
      });
      cronRecords.push({
        job_name: "daily_digest",
        status: "ok",
        summary_json: JSON.stringify({ orders: total24hOrders, revenueUsd: total24hRev }),
        error_message: "",
      });
      await recordCronRun(env, "daily_digest", new Date().toISOString(), "ok", {
        orders: total24hOrders,
        revenueUsd: total24hRev,
      });
    } catch (error) {
      const errorMessage = sanitizeCronError(error);
      cronRecords.push({
        job_name: "daily_digest",
        status: "error",
        summary_json: "{}",
        error_message: errorMessage,
      });
      await recordCronRun(env, "daily_digest", new Date().toISOString(), "error", {}, errorMessage);
    }
  },
};
