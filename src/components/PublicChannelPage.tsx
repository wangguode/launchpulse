import type { ReactNode } from "react";
import Link from "next/link";
import BrandMark from "@/components/BrandMark";
import LangSwitcher from "@/components/LangSwitcher";
import { ThemeModeToggle } from "@/components/themes/theme-mode-toggle";

export default function PublicChannelPage({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="min-h-screen bg-white/30 px-4 pt-4 pb-10 tabular-nums sm:px-6 dark:bg-transparent print:p-0 [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-ring">
      <header className="lp-frosted-topbar mx-auto flex min-h-14 max-w-[1104px] flex-wrap items-center justify-between gap-x-3 rounded-2xl px-3 py-2 sm:px-5">
        <Link href="/" className="flex items-center gap-2 rounded-lg text-[15px] font-semibold tracking-tight">
          <span className="lp-btn-bevel flex size-8 items-center justify-center rounded-[10px]"><BrandMark className="size-4" tone="light" /></span>
          LaunchPulse
        </Link>
        {action && <div className="order-last mt-2 flex w-full border-t pt-2 text-sm font-medium sm:order-none sm:mt-0 sm:mr-1 sm:ml-auto sm:w-auto sm:border-t-0 sm:border-r sm:pt-0 sm:pr-5">{action}</div>}
        <div className="flex items-center gap-1.5 [&_button]:min-h-6 [&_button]:text-xs"><LangSwitcher /><ThemeModeToggle /></div>
      </header>
      <main className="mx-auto max-w-[1104px] pt-6 sm:pt-8 print:pt-0">{children}</main>
    </div>
  );
}
