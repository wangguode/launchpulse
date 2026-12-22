import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Channel Attribution Report | LaunchPulse",
  description:
    "Public LaunchPulse channel report for shortlink clicks, conversions, and attributed revenue. The AcmeFlow demo uses clearly labeled sample data, not customer results.",
  alternates: { canonical: "/report" },
  openGraph: {
    title: "Channel Attribution Report | LaunchPulse",
    description:
      "Inspect a LaunchPulse channel report. Sample figures on the demo report are illustrative only.",
    url: "/report",
  },
};

export default function ReportLayout({ children }: { children: React.ReactNode }) {
  return children;
}
