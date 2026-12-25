import { Body, ConflictException, Controller, Get, Injectable, Logger, NotFoundException, Param, Post, Query, UseGuards, BadRequestException } from "@nestjs/common";
import { IsString, MaxLength, MinLength } from "class-validator";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { DatabaseService } from "../../database/database.service.js";
import { Prisma } from "../../generated/prisma/client.js";
import { RefundStatus } from "../../generated/prisma/enums.js";
import { applyRefundResult, flagRefund, reconcileRefund, UNCONFIRMED } from "../../payments/refunds.js";
import { PaystackService } from "../../payments/paystack.service.js";
import { AuditService } from "../audit/audit.service.js";
import { iso, num, pageArgs, paged } from "../common/helpers.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";

const INCLUDE = {
  order: { select: { orderNumber: true, user: { select: { name: true, email: true } }, store: { select: { name: true } } } },
  payment: { select: { providerRef: true } },
  reviewedBy: { select: { name: true } },
} satisfies Prisma.RefundInclude;

const view = (r: Prisma.RefundGetPayload<{ include: typeof INCLUDE }>) => ({
  id: r.id,
  orderId: r.orderId,
  orderReference: r.order.orderNumber,
  storeName: r.order.store.name,
  customerName: r.order.user.name,
  customerEmail: r.order.user.email,
  paymentReference: r.payment.providerRef,
  amount: num(r.amount),
  status: r.status.toLowerCase(),
  reason: r.reason,
  note: r.note,
  failureReason: r.failureReason,
  reviewedBy: r.reviewedBy?.name ?? null,
  createdAt: r.createdAt.toISOString(),
  processedAt: iso(r.processedAt),
});

export class RejectRefundDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason: string;
}

@Injectable()
export class SARefundsService {
  private readonly logger = new Logger(SARefundsService.name);

  constructor(
    private db: DatabaseService,
    private paystack: PaystackService,
    private audit: AuditService,
  ) {}

  async list(q: SAListQueryDto) {
    let where: Prisma.RefundWhereInput = {};
    if (q.status) {
      const status = q.status.toUpperCase() as RefundStatus;
      if (!(Object.values(RefundStatus) as string[]).includes(status)) throw new BadRequestException("Unknown status");
      where = { status };
    }
    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.refund.findMany({ where, include: INCLUDE, orderBy: { createdAt: "desc" }, skip, take }),
      this.db.refund.count({ where }),
    ]);
    return paged(rows.map(view), total, q.page, q.perPage);
  }

  private async find(id: string) {
    const r = await this.db.refund.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw new NotFoundException("Refund not found");
    return r;
  }

  /**
   * Sends the money. Claimed first, so two approvals can't both call Paystack.
   * A refund stuck in processing can be retried: it reuses its reference, so it can't pay twice.
   */
  async approve(id: string, ctx: AuditContext) {
    const refund = await this.find(id);
    const retry = refund.status === "PROCESSING";
    // A definite failure needs a new reference; an unconfirmed one must keep the old.
    const reference = retry && refund.providerRef ? refund.providerRef : `rf-${id}-${Date.now().toString(36)}`;
    const claimed = await this.db.refund.updateMany({
      where: retry
        ? { id, status: "PROCESSING", updatedAt: refund.updatedAt, failureReason: { not: null } }
        : { id, status: { in: ["REQUESTED", "FAILED"] } },
      data: { status: "PROCESSING", providerRef: reference, reviewedById: ctx.actorId, reviewedAt: new Date(), failureReason: null },
    });
    if (!claimed.count) throw new ConflictException("This refund has already been handled");
    await this.audit.record(
      { action: retry ? "refund.retry" : "refund.approve", entityType: "Refund", entityId: id, after: { amount: num(refund.amount) } },
      ctx,
    );

    const paymentRef = refund.payment.providerRef;
    try {
      const res = await this.paystack.refund(paymentRef, Math.round(num(refund.amount) * 100), reference);
      if (res.status === "processed") await applyRefundResult(this.db, paymentRef, { status: "PROCESSED" });
    } catch (err) {
      const status: number | undefined = (err as any)?.response?.status ?? (err as any)?.status;
      const message = String((err as any)?.response?.data?.message ?? (err as Error).message);
      this.logger.error(`Refund ${id}: ${message}`);
      if (status === 409) {
        await reconcileRefund(this.db, this.paystack, { id, providerRef: reference, payment: { providerRef: paymentRef } }).catch(() =>
          flagRefund(this.db, id, UNCONFIRMED),
        );
      } else if (status && [400, 401, 403, 404, 422].includes(status)) {
        // Paystack said no, so nothing was sent.
        await this.db.refund.updateMany({
          where: { id, status: "PROCESSING" },
          data: { status: "FAILED", failureReason: message.slice(0, 500) },
        });
      } else {
        // Timeout or server error: the money may or may not have gone.
        await flagRefund(this.db, id, UNCONFIRMED);
      }
    }
    return view(await this.find(id));
  }

  async reject(id: string, reason: string, ctx: AuditContext) {
    await this.find(id);
    const claimed = await this.db.refund.updateMany({
      where: { id, status: { in: ["REQUESTED", "FAILED"] } },
      data: { status: "REJECTED", note: reason, reviewedById: ctx.actorId, reviewedAt: new Date() },
    });
    if (!claimed.count) throw new ConflictException("This refund has already been handled");
    await this.audit.record({ action: "refund.reject", entityType: "Refund", entityId: id, reason }, ctx);
    return view(await this.find(id));
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/refunds")
export class SARefundsController {
  constructor(private refunds: SARefundsService) {}

  @Get()
  @RequirePermission(PERMISSIONS.refundsView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.refunds.list(q) };
  }

  @Post(":id/approve")
  @RequirePermission(PERMISSIONS.refundsManage)
  async approve(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "Refund sent to Paystack", data: await this.refunds.approve(id, ctx) };
  }

  @Post(":id/reject")
  @RequirePermission(PERMISSIONS.refundsManage)
  async reject(@Param("id") id: string, @Body() dto: RejectRefundDto, @Audit() ctx: AuditContext) {
    return { message: "Refund rejected", data: await this.refunds.reject(id, dto.reason, ctx) };
  }
}
