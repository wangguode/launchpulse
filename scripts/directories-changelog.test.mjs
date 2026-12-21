import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DIRECTORY_CATALOG_VERIFIED_AT,
  DIRECTORY_CATALOG_VERIFIED_NOTE,
  DISTRIBUTION_DIRECTORIES,
} from "../src/data/directories.ts";
import { CHANGELOG_ENTRIES } from "../src/data/changelog.ts";

test("every directory entry carries the honest curated baseline date", () => {
  assert.equal(DIRECTORY_CATALOG_VERIFIED_AT, "2026-11-25");
  assert.match(DIRECTORY_CATALOG_VERIFIED_NOTE, /not a live scrape timestamp/);
  assert.equal(DISTRIBUTION_DIRECTORIES.length, 100);
  for (const directory of DISTRIBUTION_DIRECTORIES) {
    assert.equal(directory.lastVerified, DIRECTORY_CATALOG_VERIFIED_AT);
  }
});

test("changelog lists real P0 and P1 milestones and sitemap includes /changelog", () => {
  const titles = CHANGELOG_ENTRIES.map((entry) => entry.title).join("\n");
  assert.match(titles, /P0:/);
  assert.match(titles, /P1:/);
  const sitemap = readFileSync(new URL("../src/app/sitemap.ts", import.meta.url), "utf8");
  assert.match(sitemap, /\/changelog/);
});

test("schema and migrations declare runtime tables including cron_runs", () => {
  const schema = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
  for (const table of [
    "email_outbox",
    "dfy_fulfillment_jobs",
    "show_hn_prospects",
    "checkout_intents",
    "creem_sku_overrides",
    "d_orders",
    "cron_runs",
  ]) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
  }
  const cronMigration = readFileSync(new URL("../db/migrations/0003_cron_runs.sql", import.meta.url), "utf8");
  assert.match(cronMigration, /CREATE TABLE IF NOT EXISTS cron_runs/);
});
