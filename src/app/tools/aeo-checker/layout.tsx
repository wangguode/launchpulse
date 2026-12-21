import type { Metadata } from "next";

const title = "Free 12-Point AEO & AI Search Readiness Checker | LaunchPulse";
const description =
  "Audit a SaaS website for ChatGPT Search, Perplexity, and Claude citations: /llms.txt, JSON-LD, sitemap.xml, and security headers. Share results with /tools/aeo-checker?domain=";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/tools/aeo-checker" },
  openGraph: {
    title: "AEO & AI Search Readiness Checker | LaunchPulse",
    description,
    url: "/tools/aeo-checker",
    type: "website",
    images: [{ url: "/og-launchpulse-v8.png", width: 2880, height: 1840, alt: "LaunchPulse AEO checker" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "AEO & AI Search Readiness Checker | LaunchPulse",
    description,
    images: ["/og-launchpulse-v8.png"],
  },
};

export default function AeoCheckerLayout({ children }: { children: React.ReactNode }) {
  return children;
}
