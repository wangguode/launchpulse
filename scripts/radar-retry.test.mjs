import assert from "node:assert/strict";
import test from "node:test";
import { fetchCronRadarLeads, fetchRadarWithTimeoutRetry } from "../src/lib/radar-cron.ts";

const realFetch = globalThis.fetch;
function timeoutError() { return new DOMException("The operation was aborted due to timeout", "TimeoutError"); }
function hnBody() { return JSON.stringify({ hits: [{ objectID: "1", author: "a", title: "Looking for a tool", created_at: new Date().toISOString() }] }); }

test("retries once after a timeout and returns the second response", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; if (calls === 1) throw timeoutError(); return new Response(hnBody(), { status: 200 }); };
  try {
    const leads = await fetchCronRadarLeads("hn", "xero bank statement", 0);
    assert.equal(calls, 2);
    assert.equal(leads.length, 1);
  } finally { globalThis.fetch = realFetch; }
});

test("gives up after the second timeout and surfaces TimeoutError", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw timeoutError(); };
  try {
    await assert.rejects(fetchCronRadarLeads("hn", "8khz rtp voice", 0), (e) => e.name === "TimeoutError");
    assert.equal(calls, 2);
  } finally { globalThis.fetch = realFetch; }
});

test("does not retry HTTP errors such as 403 or 500", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("no", { status: 403 }); };
  try {
    await assert.rejects(fetchCronRadarLeads("devto", "saas", 0), /Radar HTTP 403/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = realFetch; }
});

test("does not retry non-network errors", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new RangeError("bad"); };
  try {
    await assert.rejects(fetchRadarWithTimeoutRetry("https://example.com", { headers: {} }), RangeError);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = realFetch; }
});

test("a real hanging endpoint times out, retries once, then fails within the bound", async () => {
  let calls = 0;
  globalThis.fetch = (url, init) => { calls++; return new Promise((_, reject) => { init.signal.addEventListener("abort", () => reject(init.signal.reason)); }); };
  const started = Date.now();
  try {
    await assert.rejects(fetchRadarWithTimeoutRetry("https://example.com", { headers: {} }, [50, 80]));
    assert.equal(calls, 2);
    assert.ok(Date.now() - started < 2000);
  } finally { globalThis.fetch = realFetch; }
});

test("successful first attempt makes exactly one request and keeps the User-Agent", async () => {
  let calls = 0; let ua = "";
  globalThis.fetch = async (url, init) => { calls++; ua = init.headers["User-Agent"]; return new Response(hnBody(), { status: 200 }); };
  try {
    await fetchCronRadarLeads("hn", "backlinks", 0);
    assert.equal(calls, 1);
    assert.match(ua, /LaunchPulseRadarV4/);
  } finally { globalThis.fetch = realFetch; }
});
