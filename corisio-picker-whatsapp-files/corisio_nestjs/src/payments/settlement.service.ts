import { Injectable, Logger } from "@nestjs/common";
import { DatabaseService } from "../database/database.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { applyPayment, lockOrder, requestRefund } from "../orders/order-lifecycle.js";
import { OrderAlertsService } from "../order-alerts/order-alerts.service.js";
import { PaystackService } from "./paystack.service.js";

export type ProviderResult = {
  status: string;
  amountKobo: number;
  channel?: string | null;
  paidAt?: string | null;
  gatewayResponse?: string | null;
};

export type SettleOutcome = "paid" | "already" | "refund_due" | "not_successful" | "mismatch" | "unknown";

/**
 * The only place a payment becomes SUCCESS. The webhook, the browser redirect, the app's
 * verify call, the admin re-check and the expiry sweep all come through here, and only the
 * first one changes anything.
 */

@Injectable()
export class SettlementService {
  private readonly logger = new Logger(SettlementService.name);

  constructor(
    private db: DatabaseService,
    private paystack: PaystackService,
    private alerts: OrderAlertsService,
  ) {}

  /** Asks Paystack what happened, then records it. */
  async verifyAndSettle(reference: string) {
    const payment = await this.db.payment.findUnique({ where: { providerRef: reference } });
    // Already settled: don't call Paystack again, and never touch the order.
    if (!payment || payment.status === "SUCCESS" || payment.status === "REFUNDED") {
      return { outcome: (payment ? "already" : "unknown") as SettleOutcome, providerStatus: payment ? "success" : "unknown" };
    }
    const v = await this.paystack.verify(reference);
    const outcome = await this.settle(reference, {
      status: v.status,
      amountKobo: v.amountKobo,
      channel: v.channel,
      paidAt: v.paidAt,
      gatewayResponse: v.raw?.gateway_response,
    });
    return { outcome, providerStatus: v.status as string };
  }

  async settle(reference: string, result: ProviderResult): Promise<SettleOutcome> {
    const payment = await this.db.payment.findUnique({ where: { providerRef: reference } });
    if (!payment) return "unknown";

    if (result.status !== "success") {
      // "abandoned"/"ongoing" can still succeed, so only a definite failure is recorded.
      if (result.status === "failed" || result.status === "reversed") {
        await this.db.payment.updateMany({
          where: { id: payment.id, status: "PENDING" },
          data: { status: "FAILED", failureReason: result.gatewayResponse ?? result.status },
        });
      }
      return "not_successful";
    }

    const expectedKobo = Math.round(Number(payment.amount) * 100);
    if (result.amountKobo !== expectedKobo) {
      this.logger.error(`Amount mismatch for ${reference}: expected ${expectedKobo}, got ${result.amountKobo}`);
      await this.db.$transaction(async (tx) => {
        await tx.payment.updateMany({
          where: { id: payment.id, status: "PENDING" },
          data: { status: "FAILED", failureReason: "Amount mismatch" },
        });
        // Paystack is holding the money, so put it in front of finance.
        if (payment.orderId && result.amountKobo > 0) {
          await requestRefund(
            tx,
            payment.orderId,
            { id: payment.id, amount: new Prisma.Decimal(result.amountKobo).div(100) },
            `Amount paid didn't match the order (expected ₦${expectedKobo / 100})`,
          );
        }
      });
      return "mismatch";
    }

    const paidAt = result.paidAt ? new Date(result.paidAt) : new Date();

    const outcome: SettleOutcome = await this.db.$transaction(async (tx) => {
      // Order first, payment second: the same lock order as cancellation.
      const order = payment.orderId ? await lockOrder(tx, payment.orderId) : null;

      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: { in: ["PENDING", "FAILED"] } },
        data: {
          status: "SUCCESS",
          paidAt,
          channel: result.channel ?? undefined,
          failureReason: null,
          metadata: { ...((payment.metadata as object) ?? {}), paidAt: paidAt.toISOString() } as Prisma.InputJsonValue,
        },
      });
      if (claimed.count === 0) return "already" as const;

      if (payment.subscriptionId) {
        await tx.subscription.update({ where: { id: payment.subscriptionId }, data: { status: "ACTIVE" } });
      }
      return order ? applyPayment(tx, order, payment, paidAt) : ("paid" as const);
    });

    // Not awaited: Paystack's webhook shouldn't wait for email and WhatsApp.
    if (outcome === "paid" && payment.orderId) void this.alerts.orderPaid(payment.orderId);
    return outcome;
  }
}
