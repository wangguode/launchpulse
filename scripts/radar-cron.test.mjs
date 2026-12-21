import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  collectMonitorKeywords,
  parseDevtoCronArticles,
  parseGithubCronIssues,
  parseHnCronHits,
  parseMonitorSources,
  planMonitorFetches,
  rotatePaidMonitors,
} from "../src/lib/radar-cron.ts";
import { formatCronDigestLines, sanitizeCronError } from "../src/lib/cron-runs.ts";

test("rotates paid monitors by oldest last_scanned_at instead of a hard LIMIT 2", () => {
  const rotated = rotatePaidMonitors(
    [
      { id: 3, last_scanned_at: "2026-12-20 13:00:00" },
      { id: 1, last_scanned_at: "" },
      { id: 2, last_scanned_at: "2026-12-19 13:00:00" },
      { id: 4, last_scanned_at: "2026-12-21 13:00:00" },
      { id: 5, last_scanned_at: "2026-12-18 13:00:00" },
    ],
    4
  );
  assert.deepEqual(
    rotated.map((row) => row.id),
    [1, 5, 2, 3]
  );
});

test("defaults cron sources to HN, GitHub, and DEV.to and respects remaining fetch budget", () => {
  assert.deepEqual(parseMonitorSources(""), ["hn", "github", "devto"]);
  assert.deepEqual(parseMonitorSources('["reddit","github"]'), ["github"]);
  assert.deepEqual(planMonitorFetches(["hn", "github", "devto"], 2), ["hn", "github"]);
  assert.deepEqual(planMonitorFetches(["hn", "github", "devto"], 0), []);
});

test("parses multi-source cron payloads and skips hiring noise", () => {
  const hn = parseHnCronHits([
    { objectID: "1", story_title: "Who is hiring?", comment_text: "jobs" },
    { objectID: "2", author: "pg", story_title: "Ask HN: alternative to Intercom", comment_text: "Need a cheaper inbox" },
  ]);
  assert.equal(hn.length, 1);
  assert.equal(hn[0].externalId, "hn-2");

  const github = parseGithubCronIssues([
    { id: 9, html_url: "https://github.com/acme/app/issues/9", title: "Looking for a billing tool", body: "Need usage invoices" },
  ]);
  assert.equal(github[0].source, "GitHub");

  const devto = parseDevtoCronArticles(
    [{ id: 4, title: "Best changelog tools", description: "What do you use?", url: "https://dev.to/a/b" }],
    "saas"
  );
  assert.equal(devto[0].community, "#saas");
});

test("collects monitor keywords with a slug fallback", () => {
  assert.deepEqual(
    collectMonitorKeywords({ keywordsJson: '["aeo"]', competitorsJson: '["profound"]', slug: "acmeflow" }),
    ["aeo", "profound"]
  );
  assert.deepEqual(collectMonitorKeywords({ keywordsJson: "[]", competitorsJson: "[]", slug: "acme-flow" }), ["acme"]);
});

test("cron digest lines surface failures instead of hiding them", () => {
  const lines = formatCronDigestLines([
    { job_name: "buyer_radar", status: "ok", summary_json: '{"monitorsScanned":3}' },
    { job_name: "indexing_check", status: "error", error_message: "indexing check timeout" },
  ]);
  assert.match(lines[0], /buyer_radar: ok/);
  assert.match(lines[1], /indexing_check: error — indexing check timeout/);
  assert.equal(sanitizeCronError(new Error("  boom  ")), "boom");
});

test("scheduled worker no longer hard-caps radar monitors at LIMIT 2", () => {
  const worker = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
  assert.match(worker, /runScheduledBuyerRadar/);
  assert.match(worker, /cron_runs/);
  assert.doesNotMatch(
    worker,
    /FROM radar_monitors m[\s\S]{0,400}LIMIT 2/
  );
});
