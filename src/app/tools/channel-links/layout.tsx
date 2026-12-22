import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Channel Link Builder — Tagged URLs & Tracked Shortlinks | LaunchPulse",
  description:
    "Build UTM-tagged landing page URLs in your browser, then optionally save LaunchPulse /r/ shortlinks so directory, community, SEO, and social clicks can be attributed.",
  alternates: { canonical: "/tools/channel-links" },
  openGraph: {
    title: "Channel Link Builder | LaunchPulse",
    description:
      "Create tagged channel URLs, then convert them into LaunchPulse-tracked shortlinks when you want click reporting.",
    url: "/tools/channel-links",
  },
};

export default function ChannelLinksLayout({ children }: { children: React.ReactNode }) {
  return children;
}
