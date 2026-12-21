import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Live Growth Audit — SEO, AEO & Directory Readiness | LaunchPulse",
  description:
    "Run a live LaunchPulse growth audit for a public SaaS URL: traffic-readiness score, SEO/AEO leaks, and the next directory or attribution step.",
  alternates: { canonical: "/audit/live" },
  openGraph: {
    title: "Live Growth Audit | LaunchPulse",
    description: "Scan a public product URL for launch-readiness gaps before directory distribution.",
    url: "/audit/live",
  },
};

export default function AuditLiveLayout({ children }: { children: React.ReactNode }) {
  return children;
}
