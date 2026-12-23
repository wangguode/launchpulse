// 只读本地的公开项目或搜索快照，按由旧到新传入；不要把数据放进仓库。
// node scripts/brief-review.mjs --tracked=123,456 search.json project.json
import { readFileSync } from 'node:fs';

export function reviewBriefs(snapshots, tracked, now = Date.now()) {
  const byId = new Map();
  let total = 0;
  for (const snapshot of snapshots) {
    const data = snapshot?.result ?? snapshot;
    const rows = Array.isArray(data) ? data : data?.projects ?? [data];
    if (!Array.isArray(rows)) throw Error('Invalid project list');
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.id) || row.id <= 0 || !row.title || !row.status) throw Error('Invalid project snapshot');
      total++;
      byId.set(row.id, row);
    }
  }
  const missingTracked = [...tracked].filter(id => !byId.has(id));
  const report = { total, unique: byId.size, review: [], hold: [], followUp: [], missingTracked, skipped: 0 };
  for (const row of byId.values()) {
    const { id, title, status, seo_url, budget, submitdate, bidperiod } = row;
    if (tracked.has(id)) {
      report.followUp.push({ id, title, status, next: 'Check private inbox and award status; never rebid' });
      continue;
    }
    const text = `${title} ${row.description || row.preview_description || ''}`.replace(/\s+/g, ' ');
    const product = /\b(saas|software|app|ai (?:agent|tool)|online platform|digital product)s?\b/i.exec(text);
    const channel = /\b(partnerships?|referrals?|customer acquisition|first (?:users|customers)|directories|promotional placements|community marketing|distribution channels?)\b/i.exec(text);
    if (status !== 'active' || !product || !channel || row.deleted || row.nonpublic) { report.skipped++; continue; }
    const deadline = Number.isSafeInteger(submitdate) && submitdate > 0 && Number.isSafeInteger(bidperiod) && bidperiod > 0
      ? (submitdate + bidperiod * 86400) * 1000 : null;
    const risks = [];
    if (!deadline || deadline <= now || submitdate * 1000 > now) risks.push('check dates');
    if (row.local) risks.push('local eligibility');
    if (!Number.isFinite(budget?.maximum) || budget.maximum <= 0 || row.type !== 'fixed') risks.push('verify payment terms');
    if (/\b(trading|crypto(?:currency)?|investing|forex|stock market)\b/i.test(text)) risks.push('financial promotion');
    if (/\b(commission[- ‐‑–](?:only|based)|pay per sale|guaranteed sales|performance[- ]only|no up[- ]?front payments?)\b/i.test(text)) risks.push('verify fixed compensation');
    if (/\b(verifiable (?:customer acquisition|campaign) results|previous (?:campaign|customer acquisition) results)\b/i.test(text)) risks.push('prior results required');
    const url = /^[a-z0-9-]+\/[a-z0-9-]+$/i.test(seo_url || '') ? `https://www.freelancer.com/projects/${seo_url}` : null;
    if (!url) risks.push('check source');
    report[risks.length ? 'hold' : 'review'].push({ id, title, url, evidence: [product[0],channel[0]], risks,
      currency: row.currency?.code || row.unit || null, minimum: budget?.minimum, maximum: budget?.maximum,
      estimatedClose: deadline ? new Date(deadline).toISOString() : null, next: 'Verify original brief, currency, eligibility and prior bids before approval' });
  }
  return report;
}

if (import.meta.main) {
  const [flag, ...files] = process.argv.slice(2);
  if (!/^--tracked=(?:[1-9]\d*(?:,[1-9]\d*)*)?$/.test(flag) || !files.length) throw Error('Expected --tracked=ID,ID and JSON snapshot paths');
  const tracked = new Set(flag.slice(10).split(',').filter(Boolean).map(Number));
  console.log(JSON.stringify(reviewBriefs(files.map(f => JSON.parse(readFileSync(f, 'utf8'))), tracked), null, 2));
}
