// Node 22.18+: node --test scripts/webhook.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  REVOKE_ORDERS_SQL,
  applyRevokeToOrders,
  orderMatchesRevokeEvent,
  revokeStatusForEvent,
} from "../src/lib/billing-revoke.ts";

const EMAIL = "founder@acmeflow.dev";

const orders = [
  { order_id: "ord_starter", customer_email: EMAIL, status: "active" },
  { order_id: "ord_starter_acct", customer_email: EMAIL, status: "active" },
  { order_id: "ord_radar", customer_email: EMAIL, status: "active" },
  { order_id: "ord_dfy", customer_email: EMAIL, status: "active" },
  { order_id: "ord_other", customer_email: "other@example.com", status: "active" },
];

test("refund SQL matches only the event order id and its _acct companion", () => {
  assert.match(REVOKE_ORDERS_SQL, /order_id = \?2/);
  assert.match(REVOKE_ORDERS_SQL, /_acct/);
  assert.doesNotMatch(REVOKE_ORDERS_SQL, /customer_email/);
});

test("worker webhook revoke path uses the order-scoped SQL helper", () => {
  const worker = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
  assert.match(worker, /REVOKE_ORDERS_SQL/);
  assert.doesNotMatch(
    worker,
    /UPDATE customers_orders SET status = \?1 WHERE order_id = \?2 OR order_id = \(\?2 \|\| '_acct'\) OR customer_email = \?3/
  );
});

test("canceling one order does not cancel another order under the same customer_email", () => {
  const next = applyRevokeToOrders(orders, "ord_starter", "subscription.canceled");
  const byId = Object.fromEntries(next.map((row) => [row.order_id, row.status]));
  assert.equal(byId.ord_starter, "canceled");
  assert.equal(byId.ord_starter_acct, "canceled");
  assert.equal(byId.ord_radar, "active");
  assert.equal(byId.ord_dfy, "active");
  assert.equal(byId.ord_other, "active");
});

test("refunding one order does not refund sibling orders on the same email", () => {
  const next = applyRevokeToOrders(orders, "ord_radar", "refund.created");
  const byId = Object.fromEntries(next.map((row) => [row.order_id, row.status]));
  assert.equal(byId.ord_radar, "refunded");
  assert.equal(byId.ord_starter, "active");
  assert.equal(byId.ord_dfy, "active");
});

test("revoke matching is idempotent for a repeated cancel event", () => {
  const once = applyRevokeToOrders(orders, "ord_dfy", "checkout.canceled");
  const twice = applyRevokeToOrders(once, "ord_dfy", "checkout.canceled");
  assert.deepEqual(twice, once);
  assert.equal(revokeStatusForEvent("payment.refunded"), "refunded");
  assert.equal(orderMatchesRevokeEvent("ord_radar", "ord_starter"), false);
});
