import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { PayoutStatus } from "../../generated/prisma/enums.js";
import { DatabaseService } from "../../database/database.service.js";
import { decryptSecret, maskAccount } from "../../finance/crypto.util.js";
import { LedgerService } from "../../finance/ledger.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { dateRange, num, pageArgs, paged, parseSort, requireReason } from "../common/helpers.js";
import { SANotifier } from "../common/notifier.service.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";

const INCLUDE = {
  store: { select: { id: true, name: true } },
  requestedBy: { select: { name: true } },
  reviewedBy: { select: { name: true } },
} satisfies Prisma.PayoutInclude;
type Row = Prisma.PayoutGetPayload<{ include: typeof INCLUDE }>;

const naira = (d: Prisma.Decimal) => `₦${Number(d).toLocaleString("en-NG")}`;

const view = (p: Row, accountNumber?: string) => ({
  id: p.id,
  reference: p.reference,
  storeId: p.store.id,
  storeName: p.store.name,
  ownerName: p.requestedBy.name,
  amount: num(p.amount),
  status: p.status.toLowerCase(),
  requestedAt: p.requestedAt.toISOString(),
  processedAt: p.processedAt?.toISOString() ?? null,
  bankName: p.bankName,
  accountName: p.accountName,
  // Lists only ever carry the masked number; the full one comes from detail(), which is logged.
  accountNumber: accountNumber ?? maskAccount(p.accountLast4),
  reason: p.reason,
  transferReference: p.transferReference,
  reviewedBy: p.reviewedBy?.name ?? null,
});

/**
 * The platform side of withdrawals: review, pay by bank transfer, record the reference.
 * requested -> approved -> paid | failed,  requested -> rejected. Every move is atomic
 * (compare-and-set on the current status), audited, and releases the held money when it ends badly.
 */
@Injectable()
export class SAPayoutsService {
  constructor(
    private db: DatabaseService,
    private audit: AuditService,
    private ledger: LedgerService,
    private notifier: SANotifier,
  ) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.PayoutWhereInput[] = [];
    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { id: s },
          { reference: { contains: s, mode: "insensitive" } },
          { store: { name: { contains: s, mode: "insensitive" } } },
          { requestedBy: { name: { contains: s, mode: "insensitive" } } },
        ],
      });
    }
    if (q.status) {
      const st = q.status.toUpperCase() as PayoutStatus;
      if (!(Object.values(PayoutStatus) as string[]).includes(st)) throw new BadRequestException("Unknown status");
      and.push({ status: st });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ requestedAt: range });
    const where: Prisma.PayoutWhereInput = and.length ? { AND: and } : {};

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.payout.findMany({ where, include: INCLUDE, orderBy: parseSort(q.sort, ["requestedAt", "amount"], { requestedAt: "desc" }), skip, take }),
      this.db.payout.count({ where }),
    ]);
    return paged(rows.map((r) => view(r)), total, q.page, q.perPage);
  }

  async summary() {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [requested, approved, paid] = await Promise.all([
      this.db.payout.aggregate({ where: { status: "REQUESTED" }, _count: true, _sum: { amount: true } }),
      this.db.payout.aggregate({ where: { status: "APPROVED" }, _count: true, _sum: { amount: true } }),
      this.db.payout.aggregate({ where: { status: "PAID", processedAt: { gte: since } }, _count: true, _sum: { amount: true } }),
    ]);
    const f = (a: { _count: number; _sum: { amount: Prisma.Decimal | null } }) => ({ count: a._count, amount: num(a._sum.amount) });
    return { requested: f(requested), approved: f(approved), paidLast30Days: f(paid) };
  }

  /** The only call that returns the full account number. Every look is written to the activity log. */
  async detail(id: string, ctx: AuditContext) {
    const p = await this.db.payout.findUnique({ where: { id }, include: INCLUDE });
    if (!p) throw new NotFoundException("Payout not found");
    await this.audit.record({ action: "payout.view_account", entityType: "Payout", entityId: id, storeId: p.storeId }, ctx);
    return view(p, decryptSecret(p.accountNumberEnc));
  }

  // ─── Transitions ─────────────────────────────────────────

  private async move(
    id: string,
    ctx: AuditContext,
    o: {
      from: PayoutStatus;
      to: PayoutStatus;
      action: string;
      reason?: string | null;
      data?: Prisma.PayoutUncheckedUpdateManyInput;
      release?: boolean;
      guard?: (p: { amount: Prisma.Decimal; reviewedById: string | null }, dualAbove: Prisma.Decimal | null) => void;
      email: (p: { amount: Prisma.Decimal; reference: string }) => [string, string];
    },
  ) {
    let storeId = "";
    let info!: { amount: Prisma.Decimal; reference: string };

    await this.db.$transaction(async (tx) => {
      const p = await tx.payout.findUnique({ where: { id } });
      if (!p) throw new NotFoundException("Payout not found");
      storeId = p.storeId;
      info = { amount: p.amount, reference: p.reference };

      const settings = await tx.platformSettings.findUnique({ where: { id: "platform" }, select: { payoutDualControlAbove: true } });
      o.guard?.(p, settings?.payoutDualControlAbove ?? null);

      const res = await tx.payout.updateMany({ where: { id, status: o.from }, data: { status: o.to, reason: o.reason ?? null, ...o.data } });
      if (res.count === 0) throw new ConflictException(`This payout is ${p.status.toLowerCase()}, so it can't be changed this way`);

      if (o.release) await this.ledger.releasePayout(tx, { storeId: p.storeId, payoutId: id, amount: p.amount, actorId: ctx.actorId });
      await this.audit.record(
        { action: o.action, entityType: "Payout", entityId: id, storeId: p.storeId, before: { status: p.status.toLowerCase() }, after: { status: o.to.toLowerCase(), amount: num(p.amount) }, reason: o.reason },
        ctx, tx,
      );
    });

    const [subject, body] = o.email(info);
    await this.notifier.tellStoreOwners(storeId, subject, body);
    const row = await this.db.payout.findUniqueOrThrow({ where: { id }, include: INCLUDE });
    return view(row);
  }

  approve(id: string, ctx: AuditContext) {
    return this.move(id, ctx, {
      from: "REQUESTED", to: "APPROVED", action: "payout.approve",
      data: { reviewedById: ctx.actorId, reviewedAt: new Date() },
      email: (p) => [`Your withdrawal ${p.reference} was approved`, `Your withdrawal of ${naira(p.amount)} was approved and will be sent to your bank account.`],
    });
  }

  reject(id: string, reasonRaw: string, ctx: AuditContext) {
    const reason = requireReason(reasonRaw);
    return this.move(id, ctx, {
      from: "REQUESTED", to: "REJECTED", action: "payout.reject", reason, release: true,
      data: { reviewedById: ctx.actorId, reviewedAt: new Date(), processedAt: new Date() },
      email: (p) => [`Your withdrawal ${p.reference} wasn't approved`, `Your withdrawal of ${naira(p.amount)} wasn't approved. Reason: ${reason}\n\nThe money is back in your available balance.`],
    });
  }

  markPaid(id: string, transferReferenceRaw: string, ctx: AuditContext) {
    const transferReference = transferReferenceRaw?.trim() ?? "";
    if (transferReference.length < 4) throw new BadRequestException("Enter the bank's transfer reference");
    return this.move(id, ctx, {
      from: "APPROVED", to: "PAID", action: "payout.mark_paid",
      data: { paidById: ctx.actorId, processedAt: new Date(), transferReference },
      // Above the threshold, whoever approved it can't also be the one who says it was paid.
      guard: (p, dualAbove) => {
        if (dualAbove && p.amount.gte(dualAbove) && p.reviewedById === ctx.actorId) {
          throw new ForbiddenException(`Withdrawals of ${naira(dualAbove)} or more need a second person to mark them paid`);
        }
      },
      email: (p) => [`Your withdrawal ${p.reference} has been paid`, `${naira(p.amount)} was sent to your bank account (transfer reference ${transferReference}). It can take a little while to show in your account.`],
    });
  }

  markFailed(id: string, reasonRaw: string, ctx: AuditContext) {
    const reason = requireReason(reasonRaw);
    return this.move(id, ctx, {
      from: "APPROVED", to: "FAILED", action: "payout.mark_failed", reason, release: true,
      data: { processedAt: new Date() },
      email: (p) => [`Your withdrawal ${p.reference} didn't go through`, `The transfer of ${naira(p.amount)} failed: ${reason}\n\nThe money is back in your available balance. You can request the withdrawal again.`],
    });
  }
}
