// Node 22.18+: node --test scripts/safe-next.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loginHref, sanitizeNextPath } from "../src/lib/safe-next.ts";

test("accepts relative in-app paths including query strings", () => {
  assert.equal(sanitizeNextPath("/dashboard"), "/dashboard");
  assert.equal(
    sanitizeNextPath("/dashboard?newUrl=https%3A%2F%2Facme.example"),
    "/dashboard?newUrl=https%3A%2F%2Facme.example"
  );
  assert.equal(
    new URL(sanitizeNextPath("/dashboard?newUrl=https://acme.example"), "https://pulse.statementflow.win").searchParams.get("newUrl"),
    "https://acme.example"
  );
  assert.equal(sanitizeNextPath("/tools/channel-links?save=1"), "/tools/channel-links?save=1");
});

test("rejects protocol-relative, external, and backslash redirects", () => {
  for (const bad of [
    "//evil.example",
    "https://evil.example",
    "http://evil.example/dashboard",
    "/\\evil.example",
    "\\/dashboard",
    "dashboard",
    "",
    null,
  ]) {
    assert.equal(sanitizeNextPath(bad), "/dashboard");
  }
});

test("loginHref keeps a safe next path and product URL", () => {
  const href = loginHref({ next: "/dashboard?newUrl=https%3A%2F%2Facme.example", url: "https://acme.example" });
  const parsed = new URL(href, "https://pulse.statementflow.win");
  assert.equal(parsed.pathname, "/login");
  assert.equal(
    new URL(parsed.searchParams.get("next") || "", "https://pulse.statementflow.win").searchParams.get("newUrl"),
    "https://acme.example"
  );
  assert.equal(parsed.searchParams.get("url"), "https://acme.example");
  assert.equal(loginHref({ next: "//evil.example" }), "/login");
});
