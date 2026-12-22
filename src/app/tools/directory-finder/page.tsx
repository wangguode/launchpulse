"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  IconArrowRight,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconLock,
  IconSearch,
  IconShieldCheck,
} from "@tabler/icons-react";
import {
  DIRECTORY_CATALOG_VERIFIED_AT,
  DIRECTORY_CATALOG_VERIFIED_NOTE,
  DISTRIBUTION_DIRECTORIES,
} from "@/data/directories";
import { useI18n } from "@/components/I18nProvider";
import BrandMark from "@/components/BrandMark";
import LangSwitcher from "@/components/LangSwitcher";
import ShareDiagnosticCard from "@/components/ShareDiagnosticCard";
import DomainFavicon from "@/components/frosted/DomainFavicon";
import { ThemeModeToggle } from "@/components/themes/theme-mode-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { channelDraftHash, channelUrl, parseLandingPage } from "@/lib/channel-links";
import { formatCategoryLabel, formatSlaLabel } from "@/lib/console-ledger";
import {
  directorySharePath,
  directoryShareSearch,
  directoryShareUrl,
  parseDirectoryShareSearch,
  summarizeDirectoryShare,
} from "@/lib/diagnostic-share";

const FREE_PREVIEW_LIMIT = 18;

function maskDirectoryDomain(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\./, "");
    const parts = host.split(".");
    const tld = parts.length > 1 ? parts[parts.length - 1] : "com";
    return `${host.slice(0, 2)}••••••.${tld}`;
  } catch {
    return "••••••.com";
  }
}

/**
 * 100+ 海外高权重软件目录检索库（/tools/directory-finder）
 * 开放前 18 个高权目录直达验证真货质量；第 19–100 个直达提交入口与三波次排期器由 $39 Launch Starter / $299 DFY 解锁
 */
export default function DirectoryFinderToolPage() {
  const { locale } = useI18n();
  const isZh = locale === "zh";

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [onlyDofollow, setOnlyDofollow] = useState(false);
  const [minDr, setMinDr] = useState(0);
  const [isUnlocked, setIsUnlocked] = useState(false);

  const [checkoutPlanDialog, setCheckoutPlanDialog] = useState<"blitz" | "dfy" | null>(null);
  const [targetUrl, setTargetUrl] = useState("");
  const [workEmail, setWorkEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [quickUnlocking, setQuickUnlocking] = useState(false);
  const [preparedDirectoryId, setPreparedDirectoryId] = useState(DISTRIBUTION_DIRECTORIES[0]?.id || "");
  const [copiedUrl, setCopiedUrl] = useState("");
  const [copiedShare, setCopiedShare] = useState(false);
  const [filtersHydrated, setFiltersHydrated] = useState(false);

  const handleDirectBlitzUnlock = async () => {
    setQuickUnlocking(true);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "blitz", slug: "directory-finder" }),
      });
      const data = (await res.json()) as { checkoutUrl?: string };
      if (res.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
      setCheckoutPlanDialog("blitz");
    } catch {
      setCheckoutPlanDialog("blitz");
    } finally {
      setQuickUnlocking(false);
    }
  };

  useEffect(() => {
    const shared = parseDirectoryShareSearch(window.location.search);
    setQuery(shared.query);
    setCategory(shared.category);
    setOnlyDofollow(shared.dofollow);
    setMinDr(shared.minDr);
    setFiltersHydrated(true);
  }, []);

  useEffect(() => {
    if (!filtersHydrated) return;
    const nextPath = directorySharePath({
      query,
      category: category as "all" | "SaaS Directory" | "AI Aggregator" | "Launchpad" | "Dev & Indie",
      dofollow: onlyDofollow,
      minDr,
    });
    const token = new URLSearchParams(window.location.search).get("token");
    const withToken = token ? `${nextPath}${nextPath.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}` : nextPath;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== withToken) {
      window.history.replaceState({}, "", withToken);
    }
  }, [filtersHydrated, query, category, onlyDofollow, minDr]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const token = (params.get("token") || "").trim();
        if (token) {
          const vRes = await fetch("/api/portal/verify-unlock", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
          });
          const vData = (await vRes.json()) as { unlocked?: boolean };
          if (!cancelled && vData.unlocked) {
            setIsUnlocked(true);
            return;
          }
        }
        const meRes = await fetch("/api/auth/me");
        const meData = (await meRes.json()) as { authenticated?: boolean };
        if (!meData.authenticated || cancelled) return;
        const unlockRes = await fetch("/api/portal/verify-unlock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const unlockData = (await unlockRes.json()) as { unlocked?: boolean };
        if (!cancelled && unlockData.unlocked) {
          setIsUnlocked(true);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return DISTRIBUTION_DIRECTORIES.filter((d) => {
      if (category !== "all" && d.category !== category) return false;
      if (onlyDofollow && d.linkType !== "dofollow") return false;
      if (d.dr < minDr) return false;
      if (!q) return true;
      return `${d.name} ${d.url} ${d.category}`.toLowerCase().includes(q);
    });
  }, [query, category, onlyDofollow, minDr]);

  const preparedDirectory = useMemo(
    () => {
      const visible = isUnlocked ? filtered : filtered.slice(0, FREE_PREVIEW_LIMIT);
      return visible.find((directory) => directory.id === preparedDirectoryId) ?? visible[0] ?? null;
    },
    [filtered, preparedDirectoryId, isUnlocked]
  );
  const preparedDirectUrl = preparedDirectory ? channelUrl(targetUrl, "directory", preparedDirectory.id) : "";
  const copiedPreparedLink = Boolean(copiedUrl) && copiedUrl === preparedDirectUrl;
  const preparedUrlIsValid = Boolean(parseLandingPage(targetUrl));

  const handleCopyPreparedLink = async () => {
    if (!preparedDirectUrl) {
      toast.error(
        isZh
          ? "先填写以 https:// 开头的官网地址，才能生成目录 UTM 直链"
          : "Enter an HTTPS landing page first to generate a tagged directory URL"
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(preparedDirectUrl);
      setCopiedUrl(preparedDirectUrl);
      window.setTimeout(() => setCopiedUrl((url) => url === preparedDirectUrl ? "" : url), 1600);
      toast.success(isZh ? "目录 UTM 直链已复制" : "Directory UTM URL copied");
    } catch {
      toast.error(isZh ? "复制失败，请手动选择链接" : "Copy failed — select the URL manually");
    }
  };

  const dofollowTotal = DISTRIBUTION_DIRECTORIES.filter((d) => d.linkType === "dofollow").length;
  const matchingDofollow = filtered.filter((d) => d.linkType === "dofollow").length;
  const shareFilters = {
    query,
    category: category as "all" | "SaaS Directory" | "AI Aggregator" | "Launchpad" | "Dev & Indie",
    dofollow: onlyDofollow,
    minDr,
  };
  const builderHash = preparedDirectory && preparedDirectUrl
    ? channelDraftHash(targetUrl, "directory", preparedDirectory.id, directoryShareSearch(shareFilters))
    : "";
  const shareUrl = directoryShareUrl(shareFilters);
  const shareSummary = summarizeDirectoryShare({
    total: DISTRIBUTION_DIRECTORIES.length,
    matching: filtered.length,
    dofollow: matchingDofollow,
    lastVerified: DIRECTORY_CATALOG_VERIFIED_AT,
  });

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 1600);
      toast.success(isZh ? "目录诊断链接已复制" : "Directory diagnostic link copied");
    } catch {
      toast.error(isZh ? "复制失败，请手动选择链接" : "Copy failed — select the URL manually");
    }
  };

  const handleConfirmUnlockCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutPlanDialog) return;
    const cleanEmail = workEmail.trim().toLowerCase();
    let cleanUrl = targetUrl.trim();
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
      cleanUrl = `https://${cleanUrl}`;
    }
    setSubmitting(true);
    try {
      fetch("/api/lead-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanEmail,
          targetUrl: cleanUrl,
          plan: checkoutPlanDialog,
        }),
        keepalive: true,
      }).catch(() => {});

      let derivedSlug = "launch-workspace";
      try {
        if (cleanUrl) {
          derivedSlug = new URL(cleanUrl).hostname.replace(/^www\./, "").toLowerCase();
        }
      } catch {
        // ignore
      }

      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: checkoutPlanDialog,
          email: cleanEmail,
          slug: derivedSlug,
          targetUrl: cleanUrl,
        }),
      });
      const data = (await res.json()) as { checkoutUrl?: string; error?: string };
      if (res.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
      toast.error(
        data.error ||
          (isZh
            ? "无法启动结账会话，请重试或发信至 hello@statementflow.win"
            : "Could not start checkout right now. Please retry or email hello@statementflow.win.")
      );
    } catch {
      toast.error(isZh ? "网络异常，请重试" : "Network error while starting checkout.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-transparent text-foreground flex flex-col">
      <div className="sticky top-3 z-40 px-4 sm:px-6">
        <header className="lp-frosted-topbar mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 rounded-2xl px-4 sm:px-5">
          <div className="flex items-center gap-2.5 text-sm min-w-0">
            <Link href="/" className="flex items-center gap-2.5 font-semibold text-[15px] tracking-tight shrink-0">
              <div className="lp-btn-bevel flex size-8 items-center justify-center rounded-[10px]">
                <BrandMark className="size-4" tone="light" />
              </div>
              <span className="hidden sm:inline">LaunchPulse</span>
            </Link>
            <span className="hidden text-muted-foreground opacity-50 sm:inline">/</span>
            <span className="hidden text-muted-foreground truncate sm:inline">{isZh ? "100+ 目录检索库" : "Directory Finder"}</span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <LangSwitcher />
            <ThemeModeToggle />
            {isUnlocked ? (
              <Button size="sm" className="px-2 sm:px-3" render={<Link href="/dashboard" />}>
                {isZh ? "指挥台" : "Console"}
              </Button>
            ) : (
              <Button size="sm" className="px-2 sm:px-3" disabled={quickUnlocking} onClick={() => void handleDirectBlitzUnlock()}>
                {quickUnlocking
                  ? isZh ? "跳转中..." : "Opening..."
                  : isZh ? "解锁 · $39" : "Unlock · $39"}
              </Button>
            )}
          </div>
        </header>
      </div>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 space-y-5">
        {!isUnlocked && (
          <Card className="border-primary/35 bg-primary/[0.04]">
            <CardContent className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-primary">
                  <IconShieldCheck className="size-4" />
                  <span>
                    {isZh
                      ? `免费预览前 ${FREE_PREVIEW_LIMIT} 个权威站点直达链接 · 剩余 ${DISTRIBUTION_DIRECTORIES.length - FREE_PREVIEW_LIMIT} 个高转化垂直站已就绪`
                      : `${FREE_PREVIEW_LIMIT} Tier-1 Submit URLs Unlocked Free · ${DISTRIBUTION_DIRECTORIES.length - FREE_PREVIEW_LIMIT} Verified Niche & Dofollow Directories Ready`}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-muted-foreground">
                  {isZh
                    ? "解锁 $39 自助加速包：全部 100+ 直达 Submit URL、英文物料包与自动 HTTP 200 验活。人工代投仅包含在 $299 全托管方案中。"
                    : "Unlock Launch Starter ($39 once): all 100+ direct Submit URLs, Brand Copy Pack, and automated HTTP 200 verification. Manual Done-For-You submissions stay on the $299 Concierge plan."}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button size="sm" variant="secondary" disabled={quickUnlocking} onClick={() => void handleDirectBlitzUnlock()}>
                  {quickUnlocking
                    ? isZh ? "跳转中..." : "Opening..."
                    : isZh ? "解锁 100+ 自助包 · $39" : "Unlock 100+ Kit · $39"}
                </Button>
                <Button size="sm" onClick={() => setCheckoutPlanDialog("dfy")}>
                  {isZh ? "全人工代投 · $299" : "Book Concierge · $299"}
                  <IconArrowRight className="size-3.5" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        <ShareDiagnosticCard
          title={isZh ? "可分享的目录筛选诊断卡" : "Shareable directory diagnostic card"}
          description={
            isZh
              ? `${shareSummary}。${DIRECTORY_CATALOG_VERIFIED_NOTE}`
              : `${shareSummary}. ${DIRECTORY_CATALOG_VERIFIED_NOTE}`
          }
          shareUrl={shareUrl}
          copied={copiedShare}
          copyLabel={isZh ? "复制筛选链接" : "Copy diagnostic link"}
          copiedLabel={isZh ? "已复制" : "Copied"}
          onCopy={() => void handleCopyShare()}
        />

        <Card>
          <CardHeader className="space-y-4">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
              <div>
                <CardTitle className="text-2xl">
                  {isZh ? "100+ 海外高权重软件目录透明检索库" : "100+ Curated High-DR SaaS & AI Directories"}
                </CardTitle>
                <CardDescription className="mt-1 tabular-nums">
                  {isZh
                    ? `共收录 ${DISTRIBUTION_DIRECTORIES.length} 个经人工清洗的可公开提交站点（含 ${dofollowTotal} 个传递权重外链）。目录核对日期为 ${DIRECTORY_CATALOG_VERIFIED_AT} 的人工整理基线，不是实时抓取时间戳。`
                    : `${DISTRIBUTION_DIRECTORIES.length} curated public directories (${dofollowTotal} dofollow). lastVerified ${DIRECTORY_CATALOG_VERIFIED_AT} is the curated catalog baseline, not a live scrape timestamp.`}
                </CardDescription>
              </div>
              <Badge variant="secondary" className="font-mono tabular-nums self-start md:self-auto">
                {isUnlocked
                  ? isZh
                    ? `全部 ${filtered.length} 站已解锁`
                    : `All ${filtered.length} unlocked`
                  : isZh
                  ? `免费预览 ${Math.min(FREE_PREVIEW_LIMIT, filtered.length)} / ${filtered.length} 站`
                  : `${Math.min(FREE_PREVIEW_LIMIT, filtered.length)} of ${filtered.length} unlocked free`}
              </Badge>
            </div>

            <div className="flex flex-col lg:flex-row lg:items-center gap-3">
              <div className="relative flex-1">
                <IconSearch className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={isZh ? "搜索目录名或分类，如 SourceForge、AI Aggregator..." : "Search SourceForge, AlternativeTo, AI Aggregator..."}
                  className="pl-9"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <Select value={category} onValueChange={(v) => v && setCategory(String(v))}>
                  <SelectTrigger className="w-[152px] h-9" aria-label={isZh ? "目录分类" : "Category"}>
                    <SelectValue>
                      {category === "all"
                        ? isZh ? "全部分类" : "All Categories"
                        : formatCategoryLabel(category as (typeof DISTRIBUTION_DIRECTORIES)[number]["category"], isZh)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{isZh ? "全部分类" : "All Categories"}</SelectItem>
                    <SelectItem value="SaaS Directory">{isZh ? "SaaS 综合目录" : "SaaS Directory"}</SelectItem>
                    <SelectItem value="AI Aggregator">{isZh ? "AI 工具导航" : "AI Aggregator"}</SelectItem>
                    <SelectItem value="Launchpad">{isZh ? "新品首发台" : "Launchpad"}</SelectItem>
                    <SelectItem value="Dev & Indie">{isZh ? "开发者社区" : "Dev & Indie"}</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={String(minDr)} onValueChange={(v) => v !== null && setMinDr(Number(v))}>
                  <SelectTrigger className="w-[140px] h-9" aria-label={isZh ? "最低 DR" : "Min DR"}>
                    <SelectValue>
                      {minDr === 0 ? (isZh ? "不限域名权重" : "Any DR") : `DR ${minDr}+`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">{isZh ? "不限域名权重" : "Any DR"}</SelectItem>
                    <SelectItem value="70">DR 70+</SelectItem>
                    <SelectItem value="50">DR 50+</SelectItem>
                  </SelectContent>
                </Select>

                <div className="flex items-center gap-2 rounded-md border px-3 h-9">
                  <Switch id="dofollow-only" checked={onlyDofollow} onCheckedChange={(v) => setOnlyDofollow(Boolean(v))} />
                  <Label htmlFor="dofollow-only" className="text-xs cursor-pointer">
                    {isZh ? "仅看传递权重" : "Dofollow only"}
                  </Label>
                </div>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            <div className="mx-4 mb-4 rounded-xl border border-primary/25 bg-primary/[0.04] p-4 sm:mx-5 sm:p-5">
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="info">{isZh ? "目录直链" : "Directory UTM links"}</Badge>
                  <span className="text-xs text-muted-foreground">
                    {isZh ? "从下表选择目录" : "Choose a directory below"}
                  </span>
                </div>
                <p className="text-sm font-semibold">
                  {isZh ? "填一次官网，复制当前目录专属直链，再打开提交页" : "Enter your site once, copy the directory URL, then open its submit page"}
                </p>
              </div>

              <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] lg:items-end">
                <div className="space-y-1.5">
                  <Label htmlFor="directory-action-url">{isZh ? "你的落地页地址" : "Your landing page"}</Label>
                  <Input
                    id="directory-action-url"
                    type="url"
                    value={targetUrl}
                    onChange={(event) => setTargetUrl(event.target.value)}
                    placeholder="https://your-saas.com"
                    className="font-mono text-xs"
                    aria-invalid={Boolean(targetUrl) && !preparedUrlIsValid}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {isZh ? "UTM 直链不计入 LaunchPulse 点击。需要统计点击？请在渠道链接工具中保存短链。" : "Direct UTM links don’t count clicks in LaunchPulse. Save a shortlink in Channel Links to track clicks."}
                  </p>
                </div>

                <div className="min-w-0 rounded-lg border bg-background/45 px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">{isZh ? "所选目录" : "Selected directory"}</p>
                  <div className="mt-1.5 flex min-w-0 items-center gap-2">
                    {preparedDirectory && <DomainFavicon name={preparedDirectory.name} url={preparedDirectory.url} size="sm" />}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{preparedDirectory?.name || (isZh ? "先筛选一个目录" : "Choose a directory")}</p>
                      {preparedDirectory && <p className="truncate text-[11px] text-muted-foreground">DR {preparedDirectory.dr} · {preparedDirectory.monthlyTraffic}</p>}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 lg:justify-end">
                  <Button type="button" variant="secondary" onClick={() => void handleCopyPreparedLink()} disabled={!preparedDirectory}>
                    {copiedPreparedLink ? <IconCheck /> : <IconCopy />}
                    {copiedPreparedLink ? (isZh ? "已复制" : "Copied") : isZh ? "复制 UTM 直链" : "Copy UTM URL"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!preparedDirectory}
                    onClick={() => preparedDirectory && window.open(preparedDirectory.submitUrl, "_blank", "noopener,noreferrer")}
                  >
                    {isZh ? "打开提交页" : "Open submit page"}
                    <IconExternalLink />
                  </Button>
                </div>
              </div>
              {builderHash && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-[1_1_18rem] truncate rounded-md bg-background/55 px-2.5 py-2 font-mono text-[11px] text-muted-foreground" title={preparedDirectUrl}>
                    {preparedDirectUrl}
                  </p>
                  <Button size="sm" variant="outline" render={<Link href={`/tools/channel-links${builderHash}`} prefetch={false} />}>
                    {isZh ? "在渠道链接工具中编辑" : "Edit in Channel Links"} <IconArrowRight />
                  </Button>
                </div>
              )}
            </div>

            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{isZh ? "平台名称" : "Directory"}</TableHead>
                  <TableHead>{isZh ? "域名权重" : "DR"}</TableHead>
                  <TableHead className="hidden sm:table-cell">{isZh ? "所属分类" : "Category"}</TableHead>
                  <TableHead className="hidden md:table-cell">{isZh ? "月访问估算" : "Est. Traffic"}</TableHead>
                  <TableHead className="hidden md:table-cell">{isZh ? "预计审核" : "Review"}</TableHead>
                  <TableHead className="hidden lg:table-cell">{isZh ? "核对日期" : "Verified"}</TableHead>
                  <TableHead>{isZh ? "外链属性" : "Link"}</TableHead>
                  <TableHead className="text-right">{isZh ? "提交入口" : "Submit"}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="tabular-nums">
                {filtered.map((d, idx) => {
                  const rowUnlocked = isUnlocked || idx < FREE_PREVIEW_LIMIT;
                  return (
                    <TableRow key={d.id} className={rowUnlocked ? "" : "opacity-85"}>
                      <TableCell>
                        {rowUnlocked ? (
                          <div className="flex items-center gap-3">
                            <DomainFavicon name={d.name} url={d.url} />
                            <div>
                              <div className="font-medium">{d.name}</div>
                              <div className="text-xs font-mono text-muted-foreground">{d.url.replace("https://", "")}</div>
                              <div className="text-[11px] text-muted-foreground lg:hidden">
                                {isZh ? `基线 ${d.lastVerified}` : `Baseline ${d.lastVerified}`}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-3">
                            <div className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-muted/60 text-muted-foreground">
                              <IconLock className="size-3.5" />
                            </div>
                            <div>
                              <div className="font-medium text-foreground/90">
                                {`${d.name.slice(0, 3)}•••••`}{" "}
                                <span className="text-xs font-normal text-muted-foreground">
                                  ({isZh ? "已验证直达页" : "Verified Submit Page"})
                                </span>
                              </div>
                              <div className="text-xs font-mono text-muted-foreground">
                                {maskDirectoryDomain(d.url)}
                              </div>
                            </div>
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="font-mono">
                          DR {d.dr}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell text-xs text-muted-foreground">
                        {formatCategoryLabel(d.category, isZh)}
                      </TableCell>
                      <TableCell className="hidden md:table-cell font-mono text-xs text-muted-foreground">
                        {d.monthlyTraffic}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-xs text-muted-foreground">
                        {formatSlaLabel(d.approvalSla, isZh)}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell font-mono text-xs text-muted-foreground">
                        {d.lastVerified}
                      </TableCell>
                      <TableCell>
                        <Badge variant={d.linkType === "dofollow" ? "default" : "secondary"} className="text-xs">
                          {d.linkType === "dofollow" ? (isZh ? "传递权重" : "Dofollow") : "Nofollow"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        {rowUnlocked ? (
                          <div className="flex flex-col items-end gap-1">
                            <Button
                              variant={preparedDirectory?.id === d.id ? "secondary" : "ghost"}
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => setPreparedDirectoryId(d.id)}
                            >
                              {preparedDirectory?.id === d.id ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
                              {preparedDirectory?.id === d.id ? (isZh ? "已准备" : "Ready") : isZh ? "准备链接" : "Prepare"}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              render={<a href={d.submitUrl} target="_blank" rel="noopener noreferrer" />}
                            >
                              {isZh ? "提交页" : "Submit"}
                              <IconExternalLink className="size-3.5" />
                            </Button>
                          </div>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            disabled={quickUnlocking}
                            onClick={() => void handleDirectBlitzUnlock()}
                          >
                            <IconLock className="size-3" />
                            {isZh ? "解锁 · $39" : "Unlock · $39"}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </main>

      <Dialog
        open={Boolean(checkoutPlanDialog)}
        onOpenChange={(open) => {
          if (!open) setCheckoutPlanDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">
              {checkoutPlanDialog === "dfy"
                ? isZh
                  ? "预约全人工代投 ($299)"
                  : "Book Done-For-You Concierge ($299)"
                : isZh
                ? "解锁 100+ 目录自助加速包 ($39)"
                : "Unlock the 100+ Directory Starter Kit ($39)"}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleConfirmUnlockCheckout} className="space-y-4 pt-1">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                {isZh ? "需要推广的产品官网 URL" : "Your SaaS / Product URL"}
              </label>
              <Input
                type="text"
                required
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="https://your-saas.com"
                className="h-11 text-base sm:text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                {isZh ? "接收免密控制台激活信的工作邮箱" : "Work Email (Instant Magic-Link Unlock & VAT Receipt)"}
              </label>
              <Input
                type="email"
                required
                value={workEmail}
                onChange={(e) => setWorkEmail(e.target.value)}
                placeholder="founder@your-saas.com"
                className="h-11 text-base sm:text-sm"
              />
            </div>
            <div className="rounded-xl border bg-muted/40 p-3 text-xs space-y-1 text-muted-foreground">
              <p className="font-semibold text-foreground">
                {checkoutPlanDialog === "dfy"
                  ? isZh
                    ? "您将获得（零手工填表）："
                    : "Included with Human Concierge ($299):"
                  : isZh
                  ? "付款后 60 秒自动解锁："
                  : "Unlocked instantly within 60 seconds:"}
              </p>
              <p>
                {checkoutPlanDialog === "dfy"
                  ? isZh
                    ? "• 英文三档目录简介精修 + 70+ 免费公开高权目录人工代提交 + 30+ 严审/付费站即贴包 + 30 天死链补投"
                    : "• Native English Brand Kit rewrite + manual human submission across 70+ free high-DR directories + ready pack for 30+ gated sites + 30-day replacement guarantee"
                  : isZh
                  ? "• 全部 100+ 验证直达 Submit URL + 一键复制文案包 + 自动 HTTP 200 外链存活巡检 + 归因短链"
                  : "• All 100+ direct Submit URLs + 1-click Brand Copy Pack + automated HTTP 200 live backlink verifier + attribution shortlinks"}
              </p>
            </div>
            <Button type="submit" className="w-full min-h-11" disabled={submitting}>
              {submitting
                ? isZh
                  ? "正在连接安全收银台..."
                  : "Connecting to Creem Checkout..."
                : checkoutPlanDialog === "dfy"
                ? isZh
                  ? "前往安全结账 · $299"
                  : "Continue to Checkout · $299"
                : isZh
                ? "前往安全结账 · $39"
                : "Continue to Checkout · $39"}
              <IconArrowRight className="size-4" />
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
