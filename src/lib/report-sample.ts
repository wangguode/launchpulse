// The existing AcmeFlow illustration is never used as a fallback for project data.
export function sampleReport() {
  const channelBreakdown = [
    { channel: "directory", clicks: 788, conversions: 30, revenueUsd: 1102, cvr: 3.8 },
    { channel: "community", clicks: 408, conversions: 16, revenueUsd: 725, cvr: 3.9 },
    { channel: "seo", clicks: 212, conversions: 8, revenueUsd: 261, cvr: 3.8 },
  ];
  const total = (key: "clicks" | "conversions" | "revenueUsd") => channelBreakdown.reduce((sum, ch) => sum + ch[key], 0);
  // Distribute the demo totals across its illustrative trend, rounding cumulative counts only.
  const weights = Array.from({ length: 30 }, (_, i) => 28 + i * 1.3 + Math.sin(i * 0.55) * 4);
  const sum = weights.reduce((a, b) => a + b, 0);
  let cumulative = 0;
  const now = Date.now();
  const dailySeries = weights.map((weight, i) => {
    const previous = cumulative;
    cumulative += weight;
    const part = (n: number) => Math.round(n * cumulative / sum) - Math.round(n * previous / sum);
    return {
      date: new Date(now - (29 - i) * 86400000).toISOString().slice(0, 10),
      clicks: part(total("clicks")), conversions: part(total("conversions")), revenueUsd: part(total("revenueUsd")),
    };
  });
  return {
    shareId: "demo-acmeflow", sample: true,
    title: "AcmeFlow · Channel report", productName: "AcmeFlow", targetUrl: "https://acmeflow.example",
    showRevenue: true, generatedAt: new Date(now).toISOString(),
    stats: {
      totalClicks: total("clicks"), totalConversions: total("conversions"), conversionRate: 3.8,
      attributedRevenueUsd: total("revenueUsd"), directoriesLive: 26, directoriesTotal: 100,
      funnel: { clicks: total("clicks"), signups: 54, purchases: 18 },
      dailySeries, channelBreakdown,
      topDirectories: [
        { name: "SourceForge Software", dr: 91, linkType: "dofollow", url: "https://sourceforge.net" },
        { name: "DEV.to #showdev", dr: 85, linkType: "nofollow", url: "https://dev.to" },
        { name: "AlternativeTo", dr: 82, linkType: "nofollow", url: "https://alternativeto.net" },
        { name: "There's An AI For That", dr: 78, linkType: "dofollow", url: "https://theresanaiforthat.com" },
        { name: "BetaList", dr: 76, linkType: "dofollow", url: "https://betalist.com" },
        { name: "SaaSHub", dr: 74, linkType: "dofollow", url: "https://www.saashub.com" },
      ],
    },
  };
}
