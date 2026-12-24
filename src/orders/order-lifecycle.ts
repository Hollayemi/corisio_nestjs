import { randomInt } from "crypto";
import { Prisma } from "../generated/prisma/client.js";
import { advanceTimeline, closeTimeline, markPaymentConfirmed, readTimeline } from "./order-timeline.js";
import type { LedgerService } from "../finance/ledger.service.js";

/**
 * Every change that must not happen twice (payment, cancellation, delivery) goes through here.
 * Each one locks the order row first, then re-reads it, so a webhook, the browser redirect,
 * the expiry sweep and a cancel button can't act on the same stale state.
 */
type Tx = Prisma.TransactionClient;

export const HOLD_MINUTES = 30;
export const holdExpiry = (from = new Date()) => new Date(from.getTime() + HOLD_MINUTES * 60_000);

export const newDeliveryCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

/** What an order added to each promotion's counters. */
export type PromoUsage = { promotionId: string; discount: string; sales: string }[];

export async function lockOrder(tx: Tx, orderId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
  return tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true, payments: true } });
}

export type LockedOrder = Awaited<ReturnType<typeof lockOrder>>;

export const isPaid = (o: { paidAt: Date | null; payments?: { status: string }[] }) =>
  !!o.paidAt || !!o.payments?.some((p) => p.status === "SUCCESS");

/** Queue money to be sent back. Safe to call twice: one refund per payment. */
export async function requestRefund(tx: Tx, orderId: string, payment: { id: string; amount: Prisma.Decimal }, reason: string) {
  await tx.refund.upsert({
    where: { paymentId: payment.id },
    update: {},
    create: { orderId, paymentId: payment.id, amount: payment.amount, reason },
  });
}

/** Records the first successful payment on a locked order, or queues a refund if it can't be used. */
export async function applyPayment(
  tx: Tx,
  order: LockedOrder,
  payment: { id: string; amount: Prisma.Decimal },
  paidAt: Date,
): Promise<"paid" | "refund_due"> {
  if (order.status === "CANCELLED") {
    await requestRefund(tx, order.id, payment, "Payment arrived after the order was cancelled or expired");
    return "refund_due";
  }
  if (order.paidAt) {
    await requestRefund(tx, order.id, payment, "Order was paid more than once");
    return "refund_due";
  }

  const needsCode = order.deliveryType === "DELIVERY" && order.status !== "DELIVERED";
  await tx.order.update({
    where: { id: order.id },
    data: {
      paidAt,
      expiresAt: null,
      deliveryCode: needsCode ? (order.deliveryCode ?? newDeliveryCode()) : order.deliveryCode,
      timeline: markPaymentConfirmed(readTimeline(order.timeline), paidAt.toISOString()) as unknown as Prisma.InputJsonValue,
    },
  });

  // The cart is emptied only now, and only by what was actually bought.
  const cart = await tx.cart.findUnique({
    where: { userId_storeId: { userId: order.userId, storeId: order.storeId } },
    include: { items: true },
  });
  // An order can list the same item twice, so add the quantities up first.
  const bought = new Map<string, { productId: string; variantId: string | null; quantity: number }>();
  for (const i of order.items) {
    const key = `${i.productId}:${i.variantId}`;
    const sum = bought.get(key) ?? { productId: i.productId, variantId: i.variantId, quantity: 0 };
    sum.quantity += i.quantity;
    bought.set(key, sum);
  }
  for (const item of bought.values()) {
    const line = cart?.items.find((c) => c.productId === item.productId && c.variantId === item.variantId);
    if (!line) continue;
    if (line.quantity <= item.quantity) await tx.cartItem.delete({ where: { id: line.id } });
    else await tx.cartItem.update({ where: { id: line.id }, data: { quantity: { decrement: item.quantity } } });
  }

  await tx.notification.create({
    data: {
      userId: order.userId,
      orderId: order.id,
      channel: "EMAIL",
      status: "PENDING",
      subject: `Payment confirmed for order ${order.orderNumber}`,
      body: "We received your payment. Your order is being prepared.",
    },
  });
  return "paid";
}

/**
 * Cancels a locked order: returns stock, then either queues a refund (paid) or
 * undoes promo usage and closes the open payment attempts (unpaid).
 * The caller has already checked the order may be cancelled.
 */
export async function cancelLockedOrder(tx: Tx, order: LockedOrder, reason: string, movementReason = "order_cancelled") {
  // Same order as checkout takes stock in, so the two can't deadlock.
  const items = [...order.items].sort((a, b) =>
    `${a.productId}:${a.variantId}`.localeCompare(`${b.productId}:${b.variantId}`),
  );
  for (const item of items) {
    const data = { stock: { increment: item.quantity } };
    // Editing a product recreates its variants, which unlinks old order lines: find by label.
    const variantId =
      item.variantId ??
      (item.variantLabel
        ? (await tx.productVariant.findFirst({ where: { productId: item.productId, label: item.variantLabel } }))?.id
        : undefined);
    if (variantId) await tx.productVariant.update({ where: { id: variantId }, data });
    // A variant that no longer exists must not be added to the parent's stock.
    else if (!item.variantLabel) await tx.product.update({ where: { id: item.productId }, data });
    else continue;
    await tx.stockMovement.create({
      data: { storeId: order.storeId, productId: item.productId, delta: item.quantity, reason: movementReason, reference: order.id },
    });
  }

  const successful = order.payments.filter((p) => p.status === "SUCCESS");
  if (successful.length) {
    for (const p of successful) await requestRefund(tx, order.id, p, `Order cancelled: ${reason}`);
  } else {
    await tx.payment.updateMany({
      where: { orderId: order.id, status: "PENDING" },
      data: { status: "FAILED", failureReason: reason },
    });
    for (const u of (order.promoUsage ?? []) as PromoUsage) {
      await tx.promotion.updateMany({
        where: { id: u.promotionId },
        data: {
          usedCount: { decrement: 1 },
          totalOrdersAffected: { decrement: 1 },
          totalDiscountGiven: { decrement: new Prisma.Decimal(u.discount) },
          totalSalesMade: { decrement: new Prisma.Decimal(u.sales) },
        },
      });
    }
  }

  await tx.order.update({
    where: { id: order.id },
    data: {
      status: "CANCELLED",
      cancelledAt: new Date(),
      cancelReason: reason,
      expiresAt: null,
      riderId: null,
      assignedAt: null,
      deliveryCode: null,
      timeline: closeTimeline(readTimeline(order.timeline), `Order cancelled: ${reason}`) as unknown as Prisma.InputJsonValue,
    },
  });
}

/** Marks a locked order delivered (or collected) and books the store's earnings. */
export async function completeLockedOrder(tx: Tx, ledger: LedgerService, order: LockedOrder, note?: string) {
  const now = new Date();
  await tx.order.update({
    where: { id: order.id },
    data: {
      status: "DELIVERED",
      deliveredAt: now,
      deliveryFailureReason: null,
      timeline: advanceTimeline(readTimeline(order.timeline), "DELIVERED", { note }) as unknown as Prisma.InputJsonValue,
    },
  });
  await ledger.postOrderDelivered(tx, order, now);
}
