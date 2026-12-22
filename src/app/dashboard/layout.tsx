import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Growth workspace | LaunchPulse",
  description:
    "LaunchPulse workspace for directory pacing, buyer radar, and channel attribution. The sample=1 sandbox uses illustrative metrics, not live customer results.",
  alternates: { canonical: "/dashboard" },
  robots: { index: false, follow: false },
  openGraph: {
    title: "Growth workspace | LaunchPulse",
    description: "Private LaunchPulse console for signed-in founders.",
    url: "/dashboard",
  },
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return children;
}
