import { DatabaseService } from "../database/database.service.js";
import type { PaystackService } from "./paystack.service.js";

type Outcome = { status: "PROCESSED" | "FAILED"; refundReference?: string | null; amountKobo?: number | null };

/** Records Paystack's final word on a refund. */
export async function applyRefundResult(db: DatabaseService, reference: string, result: Outcome) {
  const payment = await db.payment.findUnique({ where: { providerRef: reference }, include: { refund: true } });
  const refund = payment?.refund;
  if (!payment || !refund || refund.status === "PROCESSED") return;

  if (result.status === "FAILED") {
    // A late failure from an earlier attempt must not undo the current one.
    if (refund.status !== "PROCESSING") return;
    if (result.refundReference && refund.providerRef && result.refundReference !== refund.providerRef) return;
  } else if (result.amountKobo && result.amountKobo < Math.round(Number(refund.amount) * 100)) {
    return; // a smaller, separate refund made by hand
  }

  // "Processed" is accepted from any state: the money has left, whatever we thought before.
  await db.$transaction(async (tx) => {
    const claimed = await tx.refund.updateMany({
      where: { id: refund.id, status: refund.status },
      data: {
        status: result.status,
        processedAt: result.status === "PROCESSED" ? new Date() : null,
        failureReason: result.status === "FAILED" ? "Paystack could not complete the refund" : null,
      },
    });
    if (claimed.count && result.status === "PROCESSED") {
      await tx.payment.update({ where: { id: payment.id }, data: { status: "REFUNDED" } });
    }
  });
}

export async function flagRefund(db: DatabaseService, refundId: string, message: string) {
  await db.refund.updateMany({
    where: { id: refundId, status: "PROCESSING" },
    data: { failureReason: message.slice(0, 500) },
  });
}

export const NEEDS_ATTENTION = "Paystack needs the customer's bank details. Complete this refund in the Paystack dashboard.";
export const UNCONFIRMED = "Paystack hasn't confirmed this refund. Retrying is safe and won't pay twice.";

/** Asks Paystack where a refund stands. Never assumes failure just because it can't find it. */
export async function reconcileRefund(
  db: DatabaseService,
  paystack: PaystackService,
  refund: { id: string; providerRef: string | null; payment: { providerRef: string } },
) {
  const found = refund.providerRef ? await paystack.findRefund(refund.providerRef) : null;
  if (found?.status === "processed") {
    await applyRefundResult(db, refund.payment.providerRef, { status: "PROCESSED" });
  } else if (found?.status === "failed") {
    await applyRefundResult(db, refund.payment.providerRef, { status: "FAILED", refundReference: refund.providerRef });
  } else {
    // Also moves updatedAt on, so the next sweep looks at other refunds first.
    await flagRefund(db, refund.id, !found ? UNCONFIRMED : found.status === "needs-attention" ? NEEDS_ATTENTION : "Paystack is still processing this refund.");
  }
}
