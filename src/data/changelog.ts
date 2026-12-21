export interface ChangelogEntry {
  date: string;
  title: string;
  items: string[];
}

/**
 * Public product changelog. Dates come from shipped git history.
 * Sample dashboards and demo reports remain labeled as sample data.
 */
export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  {
    date: "2026-12-21",
    title: "P1: shareable diagnostics, multi-source radar, and engineering foundation",
    items: [
      "AEO checker and directory finder now publish Open Graph / Twitter Card metadata and copyable diagnostic links, including /tools/aeo-checker?domain= and filtered directory-finder URLs.",
      "Nightly buyer radar rotates across paid monitors and scans Hacker News, GitHub, and DEV.to within the Worker subrequest budget.",
      "Each scheduled job writes a cron_runs row so failures are visible in D1 and the nightly digest.",
      "Directory finder shows the curated catalog baseline date (lastVerified) instead of implying a live scrape.",
      "Public /changelog page, GitHub Actions CI, and idempotent D1 migrations for runtime-created tables.",
    ],
  },
  {
    date: "2026-12-21",
    title: "P0: billing correctness, SEO hygiene, and sandbox activation",
    items: [
      "Creem cancel/refund events now update only the matching order (and its _acct companion), not every order on the same email.",
      "$39 Launch Starter is defined as a self-serve unlock of 100+ Submit URLs, Brand Copy Pack, and HTTP 200 checks. Manual DFY stays on the $299 Concierge plan.",
      "Public routes received unique titles, descriptions, and canonicals. Login, portal, dashboard, and admin are noindex.",
      "Sandbox visitors can replace the sample project with their own URL and continue through a safe next login redirect.",
      "Channel-links keeps the browser UTM builder and can save tracked /r/ shortlinks after sign-in.",
    ],
  },
  {
    date: "2026-12-21",
    title: "Nightly search indexing check",
    items: [
      "The operating digest now reads robots.txt and sitemap.xml and reports that Search Console coverage itself is unverified.",
    ],
  },
  {
    date: "2026-12-19",
    title: "Channel links and public reports",
    items: [
      "Founders can build tagged landing-page URLs and open a public channel report.",
      "Direct UTM links do not create LaunchPulse click records; /r/ shortlinks do.",
    ],
  },
  {
    date: "2026-12-16",
    title: "Labeled sample report",
    items: [
      "The AcmeFlow demo report is explicitly marked as simulated figures, not customer results.",
    ],
  },
  {
    date: "2026-11-30",
    title: "Show HN outreach tightened",
    items: [
      "Uncurated automated Show HN blasts were disabled. Abandoned-checkout recovery and the daily digest remain.",
    ],
  },
  {
    date: "2026-11-27",
    title: "Honest report revenue and directory gating",
    items: [
      "Fake report revenue was removed. Free directory preview stays limited, with paid unlocks for the full catalog.",
    ],
  },
  {
    date: "2026-11-25",
    title: "Growth OS, 100-directory catalog, and free AEO tools",
    items: [
      "LaunchPulse shipped the 100-directory catalog, buyer radar workspace, AEO checker, llms.txt generator, and directory finder.",
      "Directory lastVerified dates use this curated catalog baseline. They are not live scrape timestamps.",
    ],
  },
];
