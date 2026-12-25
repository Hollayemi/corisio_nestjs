import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import axios from "axios";
import { DatabaseService } from "../database/database.service.js";
import { PaystackService } from "../payments/paystack.service.js";
import { reconcileRefund } from "../payments/refunds.js";
import { SettlementService } from "../payments/settlement.service.js";
import { cancelLockedOrder, isPaid, lockOrder } from "./order-lifecycle.js";

const EVERY_MS = 60_000;
/** After this long we stop waiting for Paystack to answer. A late payment is still refunded. */
const GIVE_UP_MS = 24 * 60 * 60_000;
const REFUND_CHECK_MS = 10 * 60_000;

/** Returns stock from orders that were never paid. Safe to run on several instances. */
@Injectable()
export class OrderExpiryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderExpiryService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private db: DatabaseService,
    private settlement: SettlementService,
    private paystack: PaystackService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep(), EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async sweep(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      await this.checkRefunds(now);
      const due = await this.db.order.findMany({
        where: { status: "PENDING", paidAt: null, expiresAt: { lt: now } },
        select: { id: true, expiresAt: true },
        orderBy: { expiresAt: "asc" },
        take: 50,
      });
      for (const o of due) {
        const force = now.getTime() - o.expiresAt!.getTime() > GIVE_UP_MS;
        await this.release(o.id, "Payment not received in time", force).catch((err) =>
          this.logger.error(`Couldn't expire order ${o.id}: ${(err as Error).message}`),
        );
      }
    } finally {
      this.running = false;
    }
  }

  /** Catches up on refunds whose webhook never arrived. */
  private async checkRefunds(now: Date) {
    const stale = await this.db.refund.findMany({
      where: { status: "PROCESSING", updatedAt: { lt: new Date(now.getTime() - REFUND_CHECK_MS) } },
      include: { payment: { select: { providerRef: true } } },
      orderBy: { updatedAt: "asc" },
      take: 20,
    });
    for (const r of stale) {
      await reconcileRefund(this.db, this.paystack, r).catch((err) =>
        this.logger.error(`Couldn't check refund ${r.id}: ${(err as Error).message}`),
      );
    }
  }

  /**
   * Cancels an unpaid order, but asks Paystack first in case the money arrived and we
   * haven't heard. If Paystack can't be reached the order is left for the next run.
   */
  async release(orderId: string, reason: string, force = false): Promise<boolean> {
    const payments = await this.db.payment.findMany({ where: { orderId, status: "PENDING" } });
    for (const p of payments) {
      try {
        const { outcome } = await this.settlement.verifyAndSettle(p.providerRef);
        if (outcome === "paid" || outcome === "already") return false;
      } catch (err) {
        // 400/404: Paystack has no such transaction, so nothing was ever paid.
        // Anything else (a bad key, an outage) proves nothing.
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        if (status === 401 || status === 403) {
          this.logger.error("Paystack rejected the secret key, so unpaid orders can't be checked");
          return false;
        }
        if (!force && status !== 400 && status !== 404) return false;
      }
    }

    return this.db.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (order.status !== "PENDING" || isPaid(order)) return false;
      await cancelLockedOrder(tx, order, reason, "order_expired");
      return true;
    });
  }
}
