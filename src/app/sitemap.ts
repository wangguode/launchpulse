import type { MetadataRoute } from "next";
import { getAllAudits } from "@/data/audits";

export const dynamic = "force-static";

const STATIC_LAST_MODIFIED = {
  home: "2026-12-21",
  directoryFinder: "2026-12-16",
  llmsTxt: "2026-11-27",
  aeoChecker: "2026-11-27",
  channelLinks: "2026-12-21",
  reportDemo: "2026-12-16",
  privacy: "2026-11-27",
  terms: "2026-12-21",
  changelog: "2026-12-21",
} as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://pulse.statementflow.win";

  const auditEntries: MetadataRoute.Sitemap = getAllAudits().map((audit) => ({
    url: `${base}/audit/${audit.slug}`,
    lastModified: new Date(audit.scannedAt),
    changeFrequency: "weekly",
    priority: 0.9,
  }));

  return [
    {
      url: base,
      lastModified: STATIC_LAST_MODIFIED.home,
      changeFrequency: "daily",
      priority: 1,
    },
    ...auditEntries,
    {
      url: `${base}/tools/directory-finder`,
      lastModified: "2026-12-21",
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${base}/tools/llms-txt-generator`,
      lastModified: STATIC_LAST_MODIFIED.llmsTxt,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${base}/tools/aeo-checker`,
      lastModified: "2026-12-21",
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${base}/tools/channel-links`,
      lastModified: STATIC_LAST_MODIFIED.channelLinks,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${base}/report/demo-acmeflow`,
      lastModified: STATIC_LAST_MODIFIED.reportDemo,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${base}/changelog`,
      lastModified: STATIC_LAST_MODIFIED.changelog,
      changeFrequency: "weekly",
      priority: 0.6,
    },
    {
      url: `${base}/privacy`,
      lastModified: STATIC_LAST_MODIFIED.privacy,
      changeFrequency: "monthly",
      priority: 0.4,
    },
    {
      url: `${base}/terms`,
      lastModified: STATIC_LAST_MODIFIED.terms,
      changeFrequency: "monthly",
      priority: 0.4,
    },
  ];
}
