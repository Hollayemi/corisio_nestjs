import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client.js";
import { DatabaseService } from "../database/database.service.js";

type Tx = Prisma.TransactionClient;
const DAY_MS = 24 * 60 * 60 * 1000;
const ZERO = new Prisma.Decimal(0);

/** Order states where the sale hasn't completed yet and the money is still "clearing". */
const IN_FLIGHT = ["PENDING", "PROCESSING", "OUT_FOR_DELIVERY"] as const;

/**
 * The money ledger. Entries are append-only and idempotent (a unique key per event), so
 * booking the same delivery or refund twice is harmless. A store's balance is always the
 * SUM of its entries; there is no balance column that could drift.
 */
@Injectable()
export class LedgerService {
  private readonly logger = new Logger(LedgerService.name);
  constructor(private db: DatabaseService) {}

  // ─── Booking ─────────────────────────────────────────────

  /**
   * Called inside the transaction that marks an order DELIVERED. Books the sale and
   * Corisio's commission (the snapshot stored on the order). Only orders with a confirmed
   * payment earn anything. Money becomes withdrawable after the platform's hold period.
   */
  async postOrderDelivered(
    tx: Tx,
    order: {
      id: string; storeId: string; total: Prisma.Decimal; commissionAmount: Prisma.Decimal | null;
      deliveryType: string; dispatchFee: Prisma.Decimal | null; dispatchCommission: Prisma.Decimal | null;
      dispatchCompanyId: string | null;
    },
    deliveredAt: Date,
  ) {
    const paid = await tx.payment.findFirst({ where: { orderId: order.id, status: "SUCCESS" }, select: { id: true } });
    if (!paid) {
      this.logger.warn(`Order ${order.id} delivered without a confirmed payment; no earnings booked`);
      return;
    }
    const settings = await tx.platformSettings.findUnique({ where: { id: "platform" }, select: { payoutHoldDays: true } });
    const availableAt = new Date(deliveredAt.getTime() + (settings?.payoutHoldDays ?? 0) * DAY_MS);

    await this.book(tx, {
      storeId: order.storeId, orderId: order.id, type: "SALE", amount: order.total,
      availableAt, key: `order:${order.id}:sale`,
    });
    const commission = order.commissionAmount ?? ZERO;
    if (commission.gt(0)) {
      await this.book(tx, {
        storeId: order.storeId, orderId: order.id, type: "COMMISSION", amount: commission.neg(),
        availableAt, key: `order:${order.id}:commission`,
      });
    }

    // The customer's delivery fee came in with the order total; hand it on to whoever delivered.
    const fee = order.dispatchFee ?? ZERO;
    if (order.deliveryType === "DELIVERY" && fee.gt(0)) {
      const companyId = order.dispatchCompanyId;
      if (!companyId) throw new ConflictException("No dispatch company has taken this delivery");
      await this.book(tx, {
        storeId: order.storeId, orderId: order.id, type: "DELIVERY_FEE", amount: fee.neg(),
        availableAt, key: `order:${order.id}:delivery_fee`,
      });
      await this.bookDispatch(tx, { companyId, orderId: order.id, type: "SALE", amount: fee, availableAt, key: `order:${order.id}:delivery` });
      const cut = order.dispatchCommission ?? ZERO;
      if (cut.gt(0)) {
        await this.bookDispatch(tx, {
          companyId, orderId: order.id, type: "COMMISSION", amount: cut.neg(), availableAt, key: `order:${order.id}:delivery_commission`,
        });
      }
    }
  }

  // ─── Dispatch company ────────────────────────────────────

  holdForDispatchPayout(tx: Tx, p: { companyId: string; payoutId: string; amount: Prisma.Decimal; actorId: string }) {
    return this.bookDispatch(tx, {
      companyId: p.companyId, payoutId: p.payoutId, type: "PAYOUT_HOLD", amount: p.amount.neg(), availableAt: new Date(),
      key: `dispatch_payout:${p.payoutId}:hold`, createdById: p.actorId,
    });
  }

  releaseDispatchPayout(tx: Tx, p: { companyId: string; payoutId: string; amount: Prisma.Decimal; actorId: string }) {
    return this.bookDispatch(tx, {
      companyId: p.companyId, payoutId: p.payoutId, type: "PAYOUT_RELEASE", amount: p.amount, availableAt: new Date(),
      key: `dispatch_payout:${p.payoutId}:release`, createdById: p.actorId,
    });
  }

  private async bookDispatch(
    tx: Tx,
    e: { companyId: string; type: Prisma.DispatchLedgerEntryUncheckedCreateInput["type"]; amount: Prisma.Decimal; availableAt: Date; key: string; orderId?: string; payoutId?: string; createdById?: string },
  ) {
    const { key, ...data } = e;
    await tx.dispatchLedgerEntry.upsert({ where: { idempotencyKey: key }, update: {}, create: { ...data, idempotencyKey: key } });
  }

  async dispatchAvailable(companyId: string, client: Tx | DatabaseService = this.db, now = new Date()) {
    const r = await client.dispatchLedgerEntry.aggregate({ where: { companyId, availableAt: { lte: now } }, _sum: { amount: true } });
    return r._sum.amount ?? ZERO;
  }

  /** Delivered but still held, plus paid deliveries that haven't been completed yet. */
  async dispatchPending(companyId: string, now = new Date()) {
    const [held, inFlight] = await Promise.all([
      this.db.dispatchLedgerEntry.aggregate({ where: { companyId, availableAt: { gt: now } }, _sum: { amount: true } }),
      this.db.order.aggregate({
        where: { dispatchCompanyId: companyId, deliveryType: "DELIVERY", status: { in: [...IN_FLIGHT] }, payments: { some: { status: "SUCCESS" } } },
        _sum: { dispatchFee: true, dispatchCommission: true },
      }),
    ]);
    return (held._sum.amount ?? ZERO).plus(inFlight._sum.dispatchFee ?? ZERO).minus(inFlight._sum.dispatchCommission ?? ZERO);
  }

  async dispatchTotalCommission(companyId: string) {
    const r = await this.db.dispatchLedgerEntry.aggregate({ where: { companyId, type: "COMMISSION" }, _sum: { amount: true } });
    return ZERO.minus(r._sum.amount ?? ZERO);
  }

  /** An order that was delivered and later returned/refunded: take the sale back, return the commission. */
  async reverseOrder(tx: Tx, orderId: string) {
    const sale = await tx.ledgerEntry.findUnique({ where: { idempotencyKey: `order:${orderId}:sale` } });
    if (!sale) return; // nothing was ever booked for it
    const now = new Date();
    await this.book(tx, {
      storeId: sale.storeId, orderId, type: "REFUND", amount: sale.amount.neg(),
      availableAt: now, key: `order:${orderId}:refund`,
    });
    const commission = await tx.ledgerEntry.findUnique({ where: { idempotencyKey: `order:${orderId}:commission` } });
    if (commission) {
      await this.book(tx, {
        storeId: sale.storeId, orderId, type: "COMMISSION_REFUND", amount: commission.amount.neg(),
        availableAt: now, key: `order:${orderId}:commission_refund`,
      });
    }
  }

  /** Sets money aside for a withdrawal request. */
  holdForPayout(tx: Tx, p: { storeId: string; payoutId: string; amount: Prisma.Decimal; actorId: string }) {
    return this.book(tx, {
      storeId: p.storeId, payoutId: p.payoutId, type: "PAYOUT_HOLD", amount: p.amount.neg(),
      availableAt: new Date(), key: `payout:${p.payoutId}:hold`, createdById: p.actorId,
    });
  }

  /** Gives the held money back (withdrawal rejected or the transfer failed). */
  releasePayout(tx: Tx, p: { storeId: string; payoutId: string; amount: Prisma.Decimal; actorId: string }) {
    return this.book(tx, {
      storeId: p.storeId, payoutId: p.payoutId, type: "PAYOUT_RELEASE", amount: p.amount,
      availableAt: new Date(), key: `payout:${p.payoutId}:release`, createdById: p.actorId,
    });
  }

  private async book(
    tx: Tx,
    e: { storeId: string; type: Prisma.LedgerEntryUncheckedCreateInput["type"]; amount: Prisma.Decimal; availableAt: Date; key: string; orderId?: string; payoutId?: string; createdById?: string },
  ) {
    // upsert on the unique key makes booking the same event twice a no-op
    await tx.ledgerEntry.upsert({
      where: { idempotencyKey: e.key },
      update: {},
      create: {
        storeId: e.storeId, type: e.type, amount: e.amount, availableAt: e.availableAt,
        idempotencyKey: e.key, orderId: e.orderId, payoutId: e.payoutId, createdById: e.createdById,
      },
    });
  }

  // ─── Balances ────────────────────────────────────────────

  /** Withdrawable right now (can be negative if refunds exceeded what's left). */
  async available(storeId: string, client: Tx | DatabaseService = this.db, now = new Date()) {
    const r = await client.ledgerEntry.aggregate({ where: { storeId, availableAt: { lte: now } }, _sum: { amount: true } });
    return r._sum.amount ?? ZERO;
  }

  /**
   * Money earned but not withdrawable yet: delivered orders still inside the hold period,
   * plus paid orders that are still on their way (net of their commission snapshot).
   */
  async pendingClearing(storeId: string, now = new Date()) {
    const [held, inFlight] = await Promise.all([
      this.db.ledgerEntry.aggregate({ where: { storeId, availableAt: { gt: now } }, _sum: { amount: true } }),
      this.db.order.aggregate({
        where: { storeId, status: { in: [...IN_FLIGHT] }, payments: { some: { status: "SUCCESS" } } },
        _sum: { total: true, commissionAmount: true, dispatchFee: true },
      }),
    ]);
    return (held._sum.amount ?? ZERO)
      .plus(inFlight._sum.total ?? ZERO)
      .minus(inFlight._sum.commissionAmount ?? ZERO)
      .minus(inFlight._sum.dispatchFee ?? ZERO);
  }

  /** Commission Corisio has kept so far, net of any returned on refunds. */
  async totalCommission(storeId: string) {
    const r = await this.db.ledgerEntry.groupBy({
      by: ["type"], where: { storeId, type: { in: ["COMMISSION", "COMMISSION_REFUND"] } }, _sum: { amount: true },
    });
    return r.reduce((sum, g) => sum.minus(g._sum.amount ?? ZERO), ZERO);
  }
}
