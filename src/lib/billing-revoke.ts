/**
 * Creem cancel/refund matching for LaunchPulse orders.
 * A revoke event must update only the exact order (or its `_acct` companion),
 * never every row that shares the same customer email.
 */

export type RevokeStatus = "refunded" | "canceled";

export interface RevocableOrder {
  order_id: string;
  customer_email: string;
  status: string;
}

export const REVOKE_ORDERS_SQL =
  `UPDATE customers_orders SET status = ?1 WHERE (order_id = ?2 OR order_id = (?2 || '_acct')) AND status != ?1`;

export function revokeStatusForEvent(eventType: string): RevokeStatus {
  return /refund|dispute/i.test(eventType) ? "refunded" : "canceled";
}

export function orderMatchesRevokeEvent(orderId: string, eventOrderId: string): boolean {
  const eventId = eventOrderId.trim();
  if (!eventId) return false;
  return orderId === eventId || orderId === `${eventId}_acct`;
}

export function applyRevokeToOrders(
  orders: RevocableOrder[],
  eventOrderId: string,
  eventType: string
): RevocableOrder[] {
  const nextStatus = revokeStatusForEvent(eventType);
  return orders.map((order) => {
    if (!orderMatchesRevokeEvent(order.order_id, eventOrderId)) return order;
    if (order.status === nextStatus) return order;
    return { ...order, status: nextStatus };
  });
}
