import { BadGatewayException, BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { PaymentStatus } from "../../generated/prisma/enums.js";
import { DatabaseService } from "../../database/database.service.js";
import { PaystackService } from "../../payments/paystack.service.js";
import { SettlementService } from "../../payments/settlement.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { dateRange, iso, num, pageArgs, paged, parseSort } from "../common/helpers.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";

const INCLUDE = {
  user: { select: { name: true } },
  order: { select: { orderNumber: true } },
} satisfies Prisma.PaymentInclude;

type Row = Prisma.PaymentGetPayload<{ include: typeof INCLUDE }>;

/** When the provider confirmed it. Older rows only have it inside metadata. */
function verifiedAt(p: Row): string | null {
  if (p.status !== PaymentStatus.SUCCESS) return null;
  if (p.paidAt) return p.paidAt.toISOString();
  const fromMeta = (p.metadata as { paidAt?: string } | null)?.paidAt;
  const d = fromMeta ? new Date(fromMeta) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

const summary = (p: Row) => ({
  id: p.id,
  reference: p.providerRef,
  providerReference: null as string | null,
  provider: p.provider.toLowerCase(),
  orderReference: p.order?.orderNumber ?? null,
  customerName: p.user.name,
  amount: num(p.amount),
  status: p.status.toLowerCase(),
  verifiedAt: verifiedAt(p),
  createdAt: p.createdAt.toISOString(),
});

@Injectable()
export class SAPaymentsService {
  private readonly logger = new Logger(SAPaymentsService.name);

  constructor(
    private db: DatabaseService,
    private paystack: PaystackService,
    private settlement: SettlementService,
    private audit: AuditService,
  ) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.PaymentWhereInput[] = [];
    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { id: s },
          { providerRef: { contains: s, mode: "insensitive" } },
          { order: { orderNumber: { contains: s, mode: "insensitive" } } },
          { user: { name: { contains: s, mode: "insensitive" } } },
          { user: { email: { contains: s, mode: "insensitive" } } },
        ],
      });
    }
    if (q.status) {
      const st = q.status.toUpperCase() as PaymentStatus;
      if (!(Object.values(PaymentStatus) as string[]).includes(st)) throw new BadRequestException("Unknown status");
      and.push({ status: st });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ createdAt: range });
    const where: Prisma.PaymentWhereInput = and.length ? { AND: and } : {};

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.payment.findMany({
        where,
        include: INCLUDE,
        orderBy: parseSort(q.sort, ["createdAt", "amount"], { createdAt: "desc" }),
        skip,
        take,
      }),
      this.db.payment.count({ where }),
    ]);
    return paged(rows.map(summary), total, q.page, q.perPage);
  }

  async detail(id: string) {
    const p = await this.db.payment.findUnique({ where: { id }, include: INCLUDE });
    if (!p) throw new NotFoundException("Transaction not found");
    return {
      ...summary(p),
      currency: p.currency,
      channel: p.channel,
      attemptNumber: p.attemptNumber,
      failureReason: p.failureReason,
    };
  }

  /**
   * Re-checks a payment with Paystack. The browser never sets a payment status:
   * the SERVER asks the provider and only acts on what the provider says.
   *
   *  - already SUCCESS locally and verified  -> no provider call, nothing changes (idempotent)
   *  - provider says success + amount matches -> finalize exactly like checkout/webhook do
   *    (but only when the payment isn't already SUCCESS, so an order is never reset)
   *  - provider success but wrong amount      -> nothing changes, flagged in the audit log
   *  - provider says failed/abandoned         -> a PENDING payment becomes FAILED
   *  - provider still pending                 -> nothing changes
   */
  async verify(id: string, ctx: AuditContext) {
    const payment = await this.db.payment.findUnique({ where: { id }, include: INCLUDE });
    if (!payment) throw new NotFoundException("Transaction not found");

    if (payment.status === PaymentStatus.SUCCESS && verifiedAt(payment)) {
      return this.detail(id);
    }
    if (payment.status === PaymentStatus.REFUNDED) {
      throw new ConflictException("Refunded payments can't be re-verified");
    }

    let provider;
    try {
      provider = await this.paystack.verify(payment.providerRef);
    } catch (err) {
      this.logger.warn(`Paystack verify failed for ${payment.providerRef}: ${(err as Error).message}`);
      throw new BadGatewayException("Couldn't reach the payment provider. Try again in a moment.");
    }

    const expectedKobo = Math.round(num(payment.amount) * 100);
    const providerOk = provider.status === "success";
    let outcome: string = provider.status;

    if (providerOk && provider.amountKobo !== expectedKobo) {
      await this.audit.record(
        {
          action: "payment.verify_mismatch",
          entityType: "Payment",
          entityId: id,
          storeId: payment.storeId,
          before: { status: payment.status.toLowerCase(), expectedKobo },
          after: { providerStatus: provider.status, providerKobo: provider.amountKobo },
        },
        ctx,
      );
      throw new ConflictException("The provider reports a different amount than we expected. Nothing was changed.");
    }

    if (providerOk) {
      await this.settlement.settle(payment.providerRef, {
        status: provider.status,
        amountKobo: provider.amountKobo,
        channel: provider.channel,
        paidAt: provider.paidAt,
      });
      await this.db.payment.updateMany({
        where: { id, paidAt: null },
        data: {
          paidAt: provider.paidAt ? new Date(provider.paidAt) : new Date(),
          channel: provider.channel ?? undefined,
        },
      });
    } else if (["failed", "abandoned", "reversed"].includes(provider.status) && payment.status === PaymentStatus.PENDING) {
      await this.db.payment.updateMany({
        where: { id, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.FAILED, failureReason: `Provider status: ${provider.status}` },
      });
    } else {
      outcome = `${provider.status} (unchanged)`;
    }

    const after = await this.db.payment.findUniqueOrThrow({ where: { id } });
    await this.audit.record(
      {
        action: "payment.verify",
        entityType: "Payment",
        entityId: id,
        storeId: payment.storeId,
        before: { status: payment.status.toLowerCase() },
        after: { status: after.status.toLowerCase(), providerStatus: outcome },
      },
      ctx,
    );

    return this.detail(id);
  }
}
