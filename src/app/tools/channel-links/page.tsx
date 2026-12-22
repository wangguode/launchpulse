"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  IconArrowLeft, IconArrowRight, IconChartBar, IconCheck, IconCircles,
  IconExternalLink, IconGridDots, IconLink, IconMessages, IconSearch, IconShare,
} from "@tabler/icons-react";
import { useI18n } from "@/components/I18nProvider";
import PublicChannelPage from "@/components/PublicChannelPage";
import ChannelLinkCopy from "@/components/ChannelLinkCopy";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CHANNELS, channelDraftHash, parseChannelDraft, channelUrl, validPlacement, parseLandingPage, campaignSlug } from "@/lib/channel-links";
import { type DirectoryShareFilters, directorySharePath, directoryShareSearch, parseDirectoryShareSearch } from "@/lib/diagnostic-share";
import { loginHref } from "@/lib/safe-next";
import { getSiteOrigin } from "@/lib/console-ledger";

const pendingDraftKey = "launchpulse:pending-channel-link";
const preset = "https://statementflow.win/";
const options = {
  directory: { icon: IconGridDots, en: "Directory", zh: "目录", sites: ["producthunt", "betalist", "alternativeto"] },
  community: { icon: IconMessages, en: "Community", zh: "社区", sites: ["github", "reddit", "hackernews"] },
  seo: { icon: IconSearch, en: "SEO", zh: "搜索", sites: ["comparison", "alternatives", "guide"] },
  social: { icon: IconShare, en: "Social", zh: "社交", sites: ["linkedin", "x-bio", "youtube"] },
  custom: { icon: IconCircles, en: "Custom", zh: "自定义", sites: ["newsletter", "partner", "footer"] },
};

export default function ChannelLinksPage() {
  const isZh = useI18n().locale === "zh";
  const destinationField = useRef<HTMLInputElement>(null);
  const [destination, setDestination] = useState(preset);
  const [medium, setMedium] = useState<typeof CHANNELS[number]>("directory");
  const [placement, setPlacement] = useState("");
  const [finder, setFinder] = useState<DirectoryShareFilters | null>(null);
  const [tracked, setTracked] = useState<{ direct: string; short: string }>();
  const pendingSave = useRef("");
  const [trackError, setTrackError] = useState("");
  const [tracking, setTracking] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const hash = window.location.hash;
    let draft = parseChannelDraft(hash);
    // A public URL is never sufficient to save. Consume the same-tab draft once.
    if (query.get("save") === "1") {
      let pending = "";
      try {
        pending = sessionStorage.getItem(pendingDraftKey) || "";
        sessionStorage.removeItem(pendingDraftKey);
      } catch {
        pending = ""; // Storage blocked: leave the builder usable without auto-saving.
      }
      const restored = parseChannelDraft(pending);
      if (restored) {
        draft = restored;
        pendingSave.current = channelUrl(restored.destination, restored.medium, restored.placement);
      }
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${restored ? pending : hash}`);
    }
    if (draft) {
      setDestination(draft.destination);
      setMedium(draft.medium);
      setPlacement(draft.placement);
      if (draft.finder !== null) setFinder(parseDirectoryShareSearch(draft.finder));
    } else {
      // Legacy dashboard handoff accepts only the project origin.
      const site = parseLandingPage(new URLSearchParams(hash.slice(1)).get("site") ?? "")
        || parseLandingPage(query.get("url") ?? "");
      if (site) setDestination(`${site.origin}/`);
    }
    void fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d: { authenticated?: boolean }) => setSignedIn(Boolean(d.authenticated)))
      .catch(() => {});
  }, []);
  const invalidPlacement = !validPlacement(placement.trim());
  const invalidDestination = !parseLandingPage(destination);
  const url = channelUrl(destination, medium, placement.trim());
  const params = url ? new URL(url).searchParams : null;

  const saveTrackedShortlink = async () => {
    const landing = parseLandingPage(destination);
    if (!landing || invalidPlacement) {
      setTrackError(isZh ? "请先修正落地页和版位。" : "Correct the landing page and placement first.");
      return;
    }
    const signIn = () => {
      const draft = channelDraftHash(destination, medium, placement.trim(), finder && directoryShareSearch(finder));
      try {
        sessionStorage.setItem(pendingDraftKey, draft);
      } catch {
        setTrackError(isZh ? "请允许浏览器使用会话存储后重试，或先复制 UTM 直链。" : "Allow session storage to continue, or copy the direct UTM link first.");
        return;
      }
      window.location.href = loginHref({ next: "/tools/channel-links?save=1", url: landing.origin });
    };
    setTrackError("");
    setTracking(true);
    try {
      const me = (await fetch("/api/auth/me").then((r) => r.json()).catch(() => ({}))) as { authenticated?: boolean };
      if (!me.authenticated) return signIn();
      const overviewRes = await fetch("/api/dashboard/overview");
      if (overviewRes.status === 401) return signIn();
      const overview = (await overviewRes.json()) as {
        campaigns?: Array<{ id: number; target_url: string }>;
      };
      let campaign = (overview.campaigns || []).find((c) => {
        try {
          return new URL(c.target_url).origin === landing.origin;
        } catch {
          return false;
        }
      });
      if (!campaign) {
        const created = await fetch("/api/dashboard/campaign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productName: campaignSlug(landing),
            targetUrl: landing.origin,
          }),
        });
        const createdJson = (await created.json().catch(() => ({}))) as {
          campaign?: { id: number; target_url: string };
          error?: string;
        };
        if (!created.ok || !createdJson.campaign) {
          throw new Error(createdJson.error || (isZh ? "无法创建项目" : "Unable to create project"));
        }
        campaign = createdJson.campaign;
      }
      const linkRes = await fetch("/api/dashboard/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: campaign.id,
          channel: medium,
          label: placement.trim() || `${medium} channel link`,
          destinationUrl: url,
        }),
      });
      const linkJson = (await linkRes.json().catch(() => ({}))) as { code?: string; error?: string };
      if (!linkRes.ok || !linkJson.code) {
        throw new Error(linkJson.error || (isZh ? "无法创建追踪短链" : "Unable to create tracked shortlink"));
      }
      setTracked({ direct: url, short: `${getSiteOrigin()}/r/${linkJson.code}` });
    } catch (err) {
      setTrackError(err instanceof Error ? err.message : isZh ? "保存失败，请重试" : "Unable to save. Please retry.");
    } finally {
      setTracking(false);
    }
  };

  useEffect(() => {
    if (!signedIn || !pendingSave.current) return;
    const expected = pendingSave.current;
    pendingSave.current = "";
    if (expected === url) void saveTrackedShortlink();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn]);

  const fields = [
    ["utm_source", isZh ? "来源" : "Source"],
    ["utm_medium", isZh ? "渠道" : "Channel"],
    ["utm_campaign", isZh ? "活动" : "Campaign"],
    ["utm_content", isZh ? "版位" : "Placement"],
  ];

  return (
    <PublicChannelPage action={
      <Link className="inline-flex items-center gap-2 rounded-md hover:underline" href="/report?id=demo-acmeflow">
        <IconChartBar className="size-4" />{isZh ? "查看示例报表" : "Sample report"}
      </Link>
    }>
      {finder !== null && (
        <Link className="mb-3 inline-flex items-center gap-2 text-sm hover:underline" href={directorySharePath(finder)}>
          <IconArrowLeft className="size-4" />{isZh ? "返回筛选后的目录" : "Back to filtered directories"}
        </Link>
      )}
      <h1 className="lp-display text-[28px] leading-tight sm:text-[34px]">{isZh ? "创建渠道链接" : "Channel link builder"}</h1>
      <p className="mt-2 mb-6 text-[15px] leading-relaxed text-muted-foreground">
        {isZh ? "为落地页添加 UTM 参数，在浏览器中生成直链，无需登录。" : "Add UTM tags to a landing page in your browser. No sign-in required."}
      </p>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="min-w-0 sm:[--card-spacing:--spacing(6)]">
          <CardHeader>
            <h2 className="flex items-center gap-2 text-lg font-semibold"><IconLink className="size-5" />{isZh ? "投放设置" : "Link settings"}</h2>
          </CardHeader>
          <CardContent className="space-y-5 sm:space-y-6">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <Label htmlFor="destination">{isZh ? "落地页网址" : "Landing page URL"}</Label>
                {destination === preset && !placement ? (
                  <span className="text-[13px] text-muted-foreground">{isZh ? "示例：StatementFlow" : "Example: StatementFlow"}</span>
                ) : (
                  <Button size="xs" variant="ghost" className="-my-1 -mr-2 text-[13px] text-muted-foreground underline decoration-dotted underline-offset-4"
                    onClick={() => {
                      setDestination(preset);
                      setPlacement("");
                      destinationField.current?.focus();
                    }}>
                    {isZh ? "使用示例" : "Use example"}
                  </Button>
                )}
              </div>
              <Input ref={destinationField} id="destination" className="h-11 border-muted-foreground/50 placeholder:text-muted-foreground" type="url" autoComplete="off" spellCheck={false} value={destination} onFocus={e => { if (destination === preset) e.target.select(); }} onChange={e => setDestination(e.target.value)} placeholder="https://example.com/pricing" aria-invalid={invalidDestination} aria-describedby={invalidDestination ? "destination-error" : undefined} />
              {invalidDestination && <p id="destination-error" role="alert" className="text-[13px] text-red-700 dark:text-red-300">{isZh ? "请输入不含账号密码的公开 HTTPS 网址。" : "Use a public HTTPS URL without credentials."}</p>}
            </div>
            <fieldset className="min-w-0">
              <legend className="mb-2 text-sm font-medium">{isZh ? "投放渠道" : "Channel"}</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {CHANNELS.map(channel => {
                  const { icon: Icon, en, zh } = options[channel];
                  return (
                    <label key={channel} className="relative flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-input text-[13px] font-medium text-muted-foreground hover:bg-accent has-checked:border-foreground has-checked:bg-accent has-checked:text-foreground has-checked:shadow-xs has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring max-sm:last:col-span-2 sm:h-[76px] sm:flex-col">
                      <input type="radio" className="sr-only" name="channel" value={channel} checked={medium === channel} onChange={() => setMedium(channel)} />
                      <Icon className="size-[19px]" stroke={1.7} />{isZh ? zh : en}
                      {medium === channel && <IconCheck className="absolute top-1.5 right-1.5 size-3.5" stroke={2.4} />}
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <div className="space-y-2">
              <Label htmlFor="placement">{isZh ? "站点或版位" : "Site or placement"}<span className="text-[13px] font-normal text-muted-foreground">{isZh ? "可选" : "Optional"}</span></Label>
              <Input id="placement" className="h-11 border-muted-foreground/50 placeholder:text-muted-foreground" autoComplete="off" spellCheck={false} aria-invalid={invalidPlacement} aria-describedby={invalidPlacement ? "placement-error" : undefined} value={placement} maxLength={48} onChange={e => setPlacement(e.target.value)} placeholder={isZh ? "输入标识或选择下方示例" : "Enter a label or choose one below"} />
              {invalidPlacement && <p id="placement-error" role="alert" className="text-[13px] text-red-700 dark:text-red-300">{isZh ? "只用文字、数字、空格、点、下划线或短横线。" : "Use letters, digits, spaces, periods, underscores or hyphens, not a URL or email."}</p>}
              <div className="flex flex-wrap gap-2 pt-1">
                {options[medium].sites.map(site => (
                  <Button key={site} size="sm" variant="outline" className="rounded-full aria-pressed:border-foreground!" aria-pressed={placement === site} onClick={() => setPlacement(placement === site ? "" : site)}>
                    {placement === site && <IconCheck />}{site}
                  </Button>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="min-w-0 sm:[--card-spacing:--spacing(6)]">
          <CardHeader>
            <h2 className="flex items-center gap-2 text-lg font-semibold"><IconExternalLink className="size-5" />{isZh ? "UTM 直链" : "Tagged URL"}</h2>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-5">
            {url ? <ChannelLinkCopy key={url} url={url} isZh={isZh} /> : (
              <p className="lp-frost-well rounded-xl p-5 text-muted-foreground">{isZh ? "修正输入后即可复制链接。" : "Correct the highlighted fields to generate a link."}</p>
            )}
            <dl className="divide-y">
              {fields.map(([key, label]) => (
                <div key={key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 last:pb-0">
                  <dt className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground"><span className="min-w-20">{label}</span><span className="text-[13px]">{key}</span></dt>
                  <dd className="max-w-full font-semibold [overflow-wrap:anywhere]">{params?.get(key) || (params ? <span className="font-normal text-muted-foreground">{isZh ? "未设置" : "Not set"}</span> : "—")}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>
      <Card className="mt-5">
        <CardHeader>
          <h2 className="text-lg font-semibold">{isZh ? "保存为 LaunchPulse 追踪短链" : "Save as a LaunchPulse tracked shortlink"}</h2>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm leading-relaxed text-muted-foreground">
            {isZh
              ? "上方 UTM 直链会直接打开落地页，不会在 LaunchPulse 里记录点击。保存为 /r/<code> 短链后，跳转点击才会写入归因报表。"
              : "The tagged URL above opens the landing page directly and does not record clicks in LaunchPulse. A /r/<code> shortlink does, so the visit can appear in your report."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void saveTrackedShortlink()} disabled={tracking || !url}>
              {tracking
                ? isZh ? "保存中…" : "Saving…"
                : signedIn
                  ? isZh ? "转为追踪短链" : "Convert to tracked shortlink"
                  : isZh ? "登录并保存追踪短链" : "Sign in to save a tracked shortlink"}
            </Button>
            <Link className={buttonVariants({ variant: "outline" })} href="/dashboard?view=analytics">{isZh ? "前往归因分析" : "Open analytics"}<IconArrowRight /></Link>
          </div>
          {tracked?.direct === url && <ChannelLinkCopy key={tracked.short} url={tracked.short} isZh={isZh} short />}
          {trackError && <p role="alert" className="text-[13px] text-red-700 dark:text-red-300">{trackError}</p>}
        </CardContent>
      </Card>
    </PublicChannelPage>
  );
}
