// 只读试跑：只查询公开讨论，输出到标准输出，不写客户库、不调用外联。
import { hnCronSearchUrl, parseHnCronHits, qualifyRadarLead } from '../src/lib/radar-cron.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const terms = [...new Set(process.argv.slice(2).map(s => s.trim()).filter(Boolean))];
if (!terms.length || terms.length > 10) throw new Error('请提供 1–10 个公开检索词');
const now = Date.now();
const cutoff = Math.floor(now / 1000) - 14 * 86400;
const results = new Map();
const searches = [];
// 单独检查主帖，避免同一热门主题的回复挤掉真正的提问。
for (const term of terms) for (const tags of ['story', 'comment']) {
  try {
    const url = new URL(hnCronSearchUrl(term, cutoff));
    url.searchParams.set('tags', tags);
    const { stdout } = await run('curl', ['-q', '-fsS', '--max-time', '15', url.href], {maxBuffer: 4194304});
    const { hits } = JSON.parse(stdout);
    if (!Array.isArray(hits)) throw new Error('invalid response');
    searches.push({term, tags, hits: hits.length});
    for (const lead of parseHnCronHits(hits)) {
      const signal = qualifyRadarLead(lead, [term], [], cutoff, now);
      if (!signal || results.has(lead.externalId)) continue;
      const { title, postedAt, url, excerpt } = lead;
      results.set(lead.externalId, { title, postedAt, url, excerpt, ...signal });
    }
  } catch (error) {
    searches.push({term, tags, error: `source unavailable (${error.code || 'parse'})`});
    process.exitCode = 1;
  }
}
console.log(JSON.stringify({checkedAt:new Date(now), searches, reviewOnly:[...results.values()].sort((a,b)=>b.intentScore-a.intentScore)}, null, 2));
