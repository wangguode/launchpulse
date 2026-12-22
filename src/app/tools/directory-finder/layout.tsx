import type { Metadata } from "next";

const title = "SaaS & AI Directory Finder — Filter High-DR Launch Sites | LaunchPulse";
const description =
  "Browse and filter high-DR SaaS, AI, and developer directories by Domain Rating, dofollow status, and category. Catalog dates are a curated baseline, not a live scrape.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/tools/directory-finder" },
  openGraph: {
    title: "SaaS Directory Finder | LaunchPulse",
    description,
    url: "/tools/directory-finder",
    type: "website",
    images: [{ url: "/og-launchpulse-v8.png", width: 2880, height: 1840, alt: "LaunchPulse directory finder" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "SaaS Directory Finder | LaunchPulse",
    description,
    images: ["/og-launchpulse-v8.png"],
  },
};

export default function DirectoryFinderLayout({ children }: { children: React.ReactNode }) {
  return children;
}
