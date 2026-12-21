"use client";

import Link from "next/link";
import { CHANGELOG_ENTRIES } from "@/data/changelog";
import { useI18n } from "@/components/I18nProvider";
import BrandMark from "@/components/BrandMark";
import LangSwitcher from "@/components/LangSwitcher";
import { ThemeModeToggle } from "@/components/themes/theme-mode-toggle";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function ChangelogPage() {
  const { locale } = useI18n();
  const isZh = locale === "zh";

  return (
    <div className="min-h-screen bg-transparent text-foreground">
      <div className="sticky top-3 z-40 px-4 pt-0 sm:px-6">
        <header className="lp-frosted-topbar mx-auto flex h-14 max-w-4xl items-center justify-between rounded-2xl px-4 sm:px-5">
          <Link href="/" className="flex items-center gap-2.5 font-semibold text-[15px] tracking-tight">
            <div className="lp-btn-bevel flex size-8 items-center justify-center rounded-[10px]">
              <BrandMark className="size-4" tone="light" />
            </div>
            <span>LaunchPulse</span>
          </Link>
          <div className="flex items-center gap-1.5">
            <LangSwitcher />
            <ThemeModeToggle />
          </div>
        </header>
      </div>
      <main className="mx-auto max-w-4xl px-4 sm:px-6 py-10 space-y-6">
        <Link href="/" className="text-xs text-primary hover:underline">
          {isZh ? "返回首页" : "Back to home"}
        </Link>
        <div className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight">{isZh ? "产品更新日志" : "Changelog"}</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            {isZh
              ? "以下条目对应已合并或已提交的真实产品里程碑。沙盒与演示报表中的数字仍标注为示例数据。"
              : "These entries follow shipped product milestones from git history. Sandbox and demo report figures stay labeled as sample data."}
          </p>
        </div>
        <div className="space-y-4">
          {CHANGELOG_ENTRIES.map((entry) => (
            <Card key={`${entry.date}-${entry.title}`}>
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="font-mono tabular-nums">
                    {entry.date}
                  </Badge>
                </div>
                <CardTitle className="text-lg">{entry.title}</CardTitle>
                <CardDescription>
                  {isZh ? "已发布更新" : "Shipped update"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
                  {entry.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      </main>
    </div>
  );
}
