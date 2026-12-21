import type { Metadata } from "next";

const title = "LaunchPulse Changelog — Shipped Product Milestones";
const description =
  "Public LaunchPulse changelog of shipped billing, SEO, radar, directory, and diagnostic updates. Sample dashboards remain labeled as sample data.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/changelog" },
  openGraph: {
    title,
    description,
    url: "/changelog",
    type: "website",
    images: [{ url: "/og-launchpulse-v8.png", width: 2880, height: 1840, alt: "LaunchPulse changelog" }],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["/og-launchpulse-v8.png"],
  },
};

export default function ChangelogLayout({ children }: { children: React.ReactNode }) {
  return children;
}
