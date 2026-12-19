"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  IconArrowLeft, IconArrowRight, IconCalendar, IconChartBar, IconChartLine, IconExternalLink,
  IconLock, IconPrinter, IconWorld, IconTable, IconFileAnalytics,
} from "@tabler/icons-react";
import { useI18n } from "@/components/I18nProvider";
import PublicChannelPage from "@/components/PublicChannelPage";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { formatChannelLabel } from "@/lib/console-ledger";
import { sampleReport } from "@/lib/report-sample";
import styles from "./report.module.css";

type Counts = { clicks: number; conversions: number; revenueUsd: number };
interface Report {
  shareId: string | null;
  sample?: boolean;
  campaignId?: number;
  config?: { showRevenue?: boolean };
  title: string;
  productName: string;
  targetUrl: string;
  showRevenue: boolean;
  stats: {
    totalClicks: number;
    totalConversions: number;
    conversionRate: number | null;
    attributedRevenueUsd: number;
    directoriesLive: number;
    funnel: { signups: number; purchases: number };
    dailySeries: Array<Counts & { date: string }>;
    channelBreakdown: Array<Counts & { channel: string }>;
    topDirectories: Array<{ name: string; dr: number }>;
  };
}

async function loadReport(signal: AbortSignal): Promise<Report> {
  const params = new URLSearchParams(window.location.search);
  const path = window.location.pathname.replace(/^\/report\/?/, "");
  const preview = !path && params.has("preview");
  const id = path || (params.get("id") ?? "demo-acmeflow");
  if (!preview && id === "demo-acmeflow") return sampleReport();
  if (!preview && !/^[a-z0-9_-]{1,32}$/i.test(id)) throw new Error("Invalid report ID");
  const url = preview
    ? `/api/dashboard/report-preview?campaignId=${encodeURIComponent(params.get("preview") ?? "")}`
    : `/api/public-report/${id}`;
  const res = await fetch(url, { signal, cache: "no-store" });
  if (!res.ok) throw new Error("Report unavailable");
  return res.json();
}

export default function PublicGrowthReportPage() {
  const isZh = useI18n().locale === "zh";
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    loadReport(controller.signal).then(setData).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, []);

  return (
    <PublicChannelPage action={data?.sample && (
      <Link className="inline-flex items-center gap-2 rounded-md hover:underline" href="/tools/channel-links">
        {isZh ? "创建渠道链接" : "Build a channel link"}<IconArrowRight className="size-4" />
      </Link>
    )}>
      {error ? (
        <Card className="items-center px-4 py-12 text-center">
          <div role="alert" className="space-y-2">
            <h1 className="text-xl font-semibold">{isZh ? "无法打开报表" : "Report unavailable"}</h1>
            <p className="text-muted-foreground">{isZh ? "请核对报表链接。私密预览需登录项目所有者账号。" : "Check the link. For private previews, sign in as the project owner."}</p>
          </div>
          <a className={buttonVariants({ variant: "outline" })} href="/dashboard?view=analytics">{isZh ? "前往工作台" : "Open dashboard"}</a>
          <a href="/report?id=demo-acmeflow" className="text-sm underline underline-offset-4">{isZh ? "查看示例报表" : "View sample report"}</a>
        </Card>
      ) : !data ? (
        <Card role="status" className="py-16 text-center text-sm text-muted-foreground">{isZh ? "正在加载报表…" : "Loading report…"}</Card>
      ) : <ReportView data={data} isZh={isZh} />}
    </PublicChannelPage>
  );
}

function ReportView({ data, isZh }: { data: Report; isZh: boolean }) {
  const [metric, setMetric] = useState<keyof Counts>("clicks");
  const [tableView, setTableView] = useState(false);
  const { stats, sample } = data;
  const showRevenue = data.showRevenue && data.config?.showRevenue !== false;
  const preview = data.shareId === null;
  const series = stats.dailySeries;
  const labels = {
    clicks: isZh ? "点击" : "Clicks", conversions: isZh ? "转化" : "Conversions", revenueUsd: isZh ? "营收" : "Revenue",
  };
  const modes: (keyof Counts)[] = showRevenue ? ["clicks", "conversions", "revenueUsd"] : ["clicks", "conversions"];
  const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const format = (value: number) => metric === "revenueUsd" ? money(value) : value.toLocaleString();
  const kpis = [
    [isZh ? "短链点击" : "Shortlink clicks", stats.totalClicks.toLocaleString()],
    [isZh ? "转化事件" : "Conversion events", stats.totalConversions.toLocaleString()],
    [isZh ? "事件 / 点击" : "Events per click", stats.conversionRate == null ? "—" : `${stats.conversionRate}%`],
    ...(showRevenue ? [[isZh ? "归因营收" : "Attributed revenue", money(stats.attributedRevenueUsd)]] : []),
  ];
  const channels = [...stats.channelBreakdown].sort((a, b) => b[metric] - a[metric]);
  const channelTotal = channels.reduce((sum, ch) => sum + ch[metric], 0);
  const hasData = series.some(row => row[metric] > 0);
  const empty = metric === "clicks" ? (isZh ? "尚无短链跳转。直链不计入点击。" : "No redirects yet. Direct URLs don’t count as shortlink clicks.")
    : (isZh ? "此期间暂无对应回传事件。" : "No matching events received in this period.");
  const dailyTitle = isZh ? `每日${labels[metric]}` : `Daily ${labels[metric].toLowerCase()}`;
  const channelTitle = isZh ? `渠道${labels[metric]}` : `${labels[metric]} by channel`;
  const viewLabel = tableView ? (isZh ? "查看趋势图" : "Show chart") : (isZh ? "查看每日数据表" : "Show daily table");
  return (
    <div className={`${styles.report} space-y-[var(--report-gap,20px)] print:space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-2.5">
          <h1 className="lp-display text-[26px] leading-tight [overflow-wrap:anywhere] sm:text-[34px]">
            {sample && isZh ? "AcmeFlow · 渠道报表" : data.title || `${data.productName} · ${isZh ? "渠道报表" : "Channel report"}`}
          </h1>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              {sample ? <IconFileAnalytics className="size-4 shrink-0" /> : preview ? <IconLock className="size-4" /> : <IconWorld className="size-4" />}
              {sample ? (isZh ? "示例报表 · 模拟数据，非客户业绩" : "Sample report · Illustrative data, not customer results")
                : preview ? (isZh ? "私密预览 · 仅限项目所有者" : "Private preview · Owner only") : (isZh ? "公开只读报表" : "Public report · Read only")}
            </span>
            {series.length > 0 && <span className="inline-flex items-center gap-1.5"><IconCalendar className="size-4" />{series[0].date} – {series.at(-1)?.date} UTC</span>}
            {!sample && /^https:\/\//i.test(data.targetUrl) && (
              <a href={data.targetUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all hover:underline">
                {data.targetUrl.split("/")[2]}<IconExternalLink className="size-3.5 shrink-0" />
              </a>
            )}
          </div>
        </div>
        <div className="print:hidden">
          {preview ? <a className={buttonVariants({ variant: "outline" })} href={`/dashboard?view=analytics&campaignId=${data.campaignId}`}><IconArrowLeft />{isZh ? "返回归因分析" : "Back to analytics"}</a>
            : <Button onClick={() => window.print()}><IconPrinter />{isZh ? "导出 PDF" : "Export PDF"}</Button>}
        </div>
      </div>
      <Card className="py-0">
        <dl className={`grid ${showRevenue ? "grid-cols-2 sm:grid-cols-4 max-sm:[&>div:nth-child(n+3)]:border-t max-sm:[&>div:nth-child(3)]:border-l-0" : "grid-cols-3"}`}>
          {kpis.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-col justify-between gap-1 border-l px-3 py-4 first:border-l-0 sm:px-5 lg:px-6">
              <dt className="text-[13px] font-medium text-muted-foreground [overflow-wrap:anywhere] sm:text-sm">{label}</dt>
              <dd className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere] md:text-[26px] lg:text-[30px]">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card className="gap-0 py-0">
        <div className="grid min-w-0 lg:grid-cols-[1.35fr_1fr] print:grid-cols-1">
          <div className="min-w-0 p-4 sm:px-6 sm:py-[var(--panel-padding,24px)] print:p-3">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:mb-1">
              <h2 className="flex items-center gap-2 text-[17px] font-semibold">
                <IconChartLine className="size-5" />
                <span className="print:hidden">{tableView && hasData ? (isZh ? "每日明细" : "Daily values") : (isZh ? "每日趋势" : "Daily trend")}</span>
                <span className="hidden print:inline">{dailyTitle}</span>
              </h2>
              <div className="flex flex-wrap items-center gap-2 print:hidden">
                <div role="group" aria-label={isZh ? "趋势与渠道指标" : "Trend and channel metric"} className="lp-frost-well inline-flex rounded-xl p-1">
                  {modes.map(key => (
                    <Button key={key} size="sm" aria-pressed={key === metric} variant={key === metric ? "outline" : "ghost"}
                      className="px-2 text-muted-foreground aria-pressed:border-muted-foreground/50! aria-pressed:font-semibold aria-pressed:text-foreground sm:px-3" onClick={() => setMetric(key)}>
                      {labels[key]}
                    </Button>
                  ))}
                </div>
                <Button variant="outline" size="icon" aria-label={viewLabel} title={viewLabel} disabled={!hasData} onClick={() => setTableView(!tableView)}>
                  {tableView ? <IconChartLine /> : <IconTable />}
                </Button>
              </div>
            </div>
            {!hasData ? <p role="status" className="lp-frost-well flex h-[var(--plot-height,212px)] items-center justify-center rounded-xl p-5 text-center text-sm text-muted-foreground">{empty}</p> : (
              <div className="grid">
                {tableView && (
                  <div role="region" aria-label={dailyTitle} tabIndex={0} className="col-start-1 row-start-1 h-[var(--plot-height,212px)] overflow-auto rounded-lg border print:hidden">
                    <table className="w-full text-right">
                      <thead className="sticky top-0 bg-background text-muted-foreground"><tr>
                        <th scope="col" className="px-4 py-2 text-left font-medium">{isZh ? "日期" : "Date"} (UTC)</th>
                        <th scope="col" className="px-4 py-2 font-medium">{labels[metric]}</th>
                      </tr></thead>
                      <tbody className="divide-y">
                        {series.map(day => <tr key={day.date}>
                          <th scope="row" className="px-4 py-2 text-left font-normal">{day.date}</th>
                          <td className="px-4 py-2 font-medium">{format(day[metric])}</td>
                        </tr>)}
                      </tbody>
                    </table>
                  </div>
                )}
                <ChartContainer config={{ [metric]: { label: labels[metric], color: "var(--chart-1)" } }} className={`${tableView ? "invisible print:visible" : ""} col-start-1 row-start-1 min-w-0 aspect-auto h-[var(--plot-height,212px)] w-full`}>
                  <AreaChart aria-label={dailyTitle} data={series} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                    <defs><linearGradient id="trend" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.22} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.015} />
                    </linearGradient></defs>
                    <CartesianGrid vertical={false} strokeDasharray="3 4" />
                    <XAxis dataKey="date" tickFormatter={date => date.slice(5)} interval="preserveStartEnd" tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} />
                    <YAxis width="auto" tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} allowDecimals={metric === "revenueUsd"} tickFormatter={v => metric === "revenueUsd" ? `$${v}` : `${v}`} />
                    <ChartTooltip content={<ChartTooltipContent formatter={(value) => `${labels[metric]}: ${format(Number(value))}`} />} />
                    <Area dataKey={metric} type="linear" fill="url(#trend)" stroke="var(--chart-1)" strokeWidth={2.3} isAnimationActive={false} />
                  </AreaChart>
                </ChartContainer>
              </div>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-3 border-t p-4 sm:px-6 sm:py-[var(--panel-padding,24px)] lg:border-t-0 lg:border-l print:border-t print:border-l-0 print:p-3">
            <h2 aria-live="polite" className="flex min-h-10 items-center gap-2 text-[17px] font-semibold print:min-h-0"><IconChartBar className="size-5" />{channelTitle}</h2>
            {hasData && channels.length ? (
              <table aria-label={channelTitle} className="w-full text-right print:[&_td]:py-1 print:[&_th]:py-1">
                <thead className="text-[13px] text-muted-foreground"><tr>
                  <th scope="col" className="text-left font-medium">{isZh ? "渠道" : "Channel"}</th>
                  <th scope="col" className="px-2 font-medium sm:pr-6">{isZh ? "占比" : "Share"}</th>
                  <th scope="col" className="font-medium">{labels[metric]}</th>
                </tr></thead>
                <tbody>
                  {channels.map(ch => {
                    const share = channelTotal ? Number((ch[metric] / channelTotal * 100).toFixed(1)) : 0;
                    return (
                      <tr key={ch.channel}>
                        <th scope="row" className="w-full py-2.5 pr-2 text-left font-medium [overflow-wrap:anywhere]">
                          {ch.channel === "unknown" ? (isZh ? "未归类" : "Unassigned") : formatChannelLabel(ch.channel, isZh)}
                          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-border"><div className="h-full rounded-full bg-muted-foreground/65" style={{ width: `${share}%` }} /></div>
                        </th>
                        <td className="px-2 py-2.5 align-top text-muted-foreground sm:pr-6">{share}%</td>
                        <td className="py-2.5 pl-2 align-top font-semibold">{format(ch[metric])}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : <p className="text-muted-foreground">{isZh ? "暂无渠道明细。" : "No channel breakdown available."}</p>}
            <div className="mt-auto flex flex-wrap justify-between gap-2 border-t pt-3 text-muted-foreground">
              <span>{isZh ? "注册事件" : "Signups"} <strong className="ml-1 text-foreground">{stats.funnel.signups.toLocaleString()}</strong></span>
              {showRevenue && <span>{isZh ? "购买事件" : "Purchases"} <strong className="ml-1 text-foreground">{stats.funnel.purchases.toLocaleString()}</strong></span>}
            </div>
          </div>
        </div>
      </Card>
      {stats.topDirectories.length > 0 && (
        <Card className="gap-3 py-[var(--panel-padding,20px)]">
          <CardHeader className="flex flex-wrap items-baseline justify-between gap-2 sm:px-6">
            <h2 className="text-[17px] font-semibold">{isZh ? "已上线目录" : "Live listings"} · {stats.directoriesLive}</h2>
            <span className="text-[13px] text-muted-foreground">{isZh ? `按 DR 排序，显示 ${stats.topDirectories.length} 项` : `Showing ${stats.topDirectories.length} by domain rating (DR)`}</span>
          </CardHeader>
          <CardContent className="sm:px-6">
            <ul className="grid gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-3 print:grid-cols-2">
              {stats.topDirectories.map(d => (
                <li key={d.name} className="flex items-baseline justify-between gap-2 border-t pt-2 pb-1">
                  <span className="font-medium [overflow-wrap:anywhere]">{d.name}</span><span className="shrink-0 text-[13px] text-muted-foreground">DR {d.dr}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      {!sample && <p className="text-[13px] leading-relaxed text-muted-foreground">{isZh ? "近 30 个 UTC 自然日，含今天。点击按短链跳转次数计，不代表独立访客。转化仅统计产品回传的事件。" : "Last 30 UTC days including today. Clicks count redirects, not unique visitors. Conversions count events reported by the product."}</p>}
    </div>
  );
}
