import assert from "node:assert/strict";
import test from "node:test";
import {
  aeoSharePath,
  aeoShareUrl,
  directorySharePath,
  normalizeShareDomain,
  parseAeoShareSearch,
  parseDirectoryShareSearch,
  summarizeDirectoryShare,
} from "../src/lib/diagnostic-share.ts";

test("normalizes public https domains and rejects unsafe hosts", () => {
  assert.equal(normalizeShareDomain("https://www.Linear.app/docs"), "linear.app");
  assert.equal(normalizeShareDomain("statementflow.win"), "statementflow.win");
  assert.equal(normalizeShareDomain("https://localhost"), "");
  assert.equal(normalizeShareDomain("http://example.com"), "");
});

test("builds shareable AEO diagnostic links from domain query params", () => {
  assert.equal(parseAeoShareSearch("?domain=linear.app"), "linear.app");
  assert.equal(parseAeoShareSearch("url=https://www.statementflow.win"), "statementflow.win");
  assert.equal(aeoSharePath("https://linear.app"), "/tools/aeo-checker?domain=linear.app");
  assert.equal(aeoShareUrl("linear.app"), "https://pulse.statementflow.win/tools/aeo-checker?domain=linear.app");
});

test("round-trips directory finder share filters", () => {
  const path = directorySharePath({
    query: "ai",
    category: "AI Aggregator",
    dofollow: true,
    minDr: 70,
  });
  assert.equal(path, "/tools/directory-finder?q=ai&category=AI+Aggregator&dofollow=1&minDr=70");
  assert.deepEqual(parseDirectoryShareSearch(path.split("?")[1]), {
    query: "ai",
    category: "AI Aggregator",
    dofollow: true,
    minDr: 70,
  });
  assert.equal(parseDirectoryShareSearch("category=Nope&minDr=12").category, "all");
  assert.equal(parseDirectoryShareSearch("minDr=12").minDr, 0);
});

test("summarizes a directory diagnostic without implying a live scrape", () => {
  const summary = summarizeDirectoryShare({
    total: 100,
    matching: 18,
    dofollow: 12,
    lastVerified: "2026-11-25",
  });
  assert.match(summary, /18 of 100/);
  assert.match(summary, /catalog baseline 2026-11-25/);
});
