import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Injectable, NotFoundException,
  Param, Patch, Post, Query, Request, UseGuards,
} from "@nestjs/common";
import * as bcrypt from "bcrypt";
import { IsBoolean, IsEmail, IsOptional, IsString, Length, MaxLength } from "class-validator";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { DatabaseService } from "../../database/database.service.js";
import { decryptSecret, maskAccount } from "../../finance/crypto.util.js";
import { LedgerService } from "../../finance/ledger.service.js";
import { Prisma } from "../../generated/prisma/client.js";
import { PayoutStatus, Role } from "../../generated/prisma/enums.js";
import { AuditService } from "../audit/audit.service.js";
import { num, pageArgs, paged, requireReason } from "../common/helpers.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { SANotifier } from "../common/notifier.service.js";
import { ReasonDto } from "../common/status.dto.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS, roleHasPermission } from "../permissions.js";

/** A company arrives with its owner: the two are created together. */
export class CreateDispatchCompanyDto {
  @IsString() @Length(2, 80)
  companyName: string;

  @IsString() @Length(2, 80)
  name: string;

  @IsEmail()
  email: string;

  @IsString() @Length(7, 20)
  phone: string;

  @IsString() @Length(8, 72)
  password: string;
}

export class UpdateDispatchCompanyDto {
  @IsOptional() @IsString() @Length(2, 80)
  name?: string;

  @IsOptional() @IsBoolean()
  isActive?: boolean;
}

export class CreateDispatchAccountDto {
  @IsString()
  companyId: string;

  @IsString() @Length(2, 80)
  name: string;

  @IsEmail()
  email: string;

  @IsString() @Length(7, 20)
  phone: string;

  @IsString() @Length(8, 72)
  password: string;

  /** The owner can see earnings and request payouts. There is one. */
  @IsOptional() @IsBoolean()
  owner?: boolean;
}

export class UpdateDispatchAccountDto {
  @IsOptional() @IsBoolean()
  isActive?: boolean;

  @IsOptional() @IsBoolean()
  owner?: boolean;
}

class MarkPaidDto {
  @IsString() @MaxLength(100)
  transferReference: string;
}

const WITH_COMPANY = { company: { select: { name: true } } } as const;
type PayoutRow = Prisma.DispatchPayoutGetPayload<{ include: typeof WITH_COMPANY }>;

/** Same shape as a store payout, so the admin screen can show either. */
const view = (p: PayoutRow, accountNumber?: string) => ({
  id: p.id,
  reference: p.reference,
  storeId: "dispatch",
  storeName: p.company.name,
  ownerName: p.requestedByName,
  amount: num(p.amount),
  status: p.status.toLowerCase(),
  requestedAt: p.requestedAt.toISOString(),
  processedAt: p.processedAt?.toISOString() ?? null,
  bankName: p.bankName,
  accountName: p.accountName,
  accountNumber: accountNumber ?? maskAccount(p.accountLast4),
  reason: p.reason,
  transferReference: p.transferReference,
  reviewedBy: p.reviewedByName,
});

const ACCOUNT = { id: true, name: true, email: true, phone: true, isActive: true, dispatchOwner: true, dispatchCompanyId: true } as const;

@Injectable()
export class SADispatchService {
  constructor(
    private db: DatabaseService,
    private audit: AuditService,
    private ledger: LedgerService,
    private notifier: SANotifier,
  ) {}

  // ─── Companies ───────────────────────────────────────────

  async companies(withMoney: boolean) {
    const rows = await this.db.dispatchCompany.findMany({
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
      include: { _count: { select: { riders: true, accounts: true } } },
    });
    return Promise.all(
      rows.map(async (c) => ({
        id: c.id,
        name: c.name,
        isActive: c.isActive,
        riders: c._count.riders,
        accounts: c._count.accounts,
        balances: withMoney ? await this.balances(c.id) : null,
      })),
    );
  }

  private async balances(companyId: string) {
    const [available, pending, commission] = await Promise.all([
      this.ledger.dispatchAvailable(companyId),
      this.ledger.dispatchPending(companyId),
      this.ledger.dispatchTotalCommission(companyId),
    ]);
    return { available: num(available), pendingClearing: num(pending), totalCommission: num(commission) };
  }

  private async nameFree(tx: Prisma.TransactionClient, name: string, exceptId?: string) {
    const taken = await tx.dispatchCompany.findFirst({
      where: { name: { equals: name, mode: "insensitive" }, id: exceptId ? { not: exceptId } : undefined },
      select: { id: true },
    });
    if (taken) throw new ConflictException("There is already a company with that name");
  }

  async createCompany(dto: CreateDispatchCompanyDto, ctx: AuditContext) {
    const name = dto.companyName.trim();
    const email = dto.email.trim().toLowerCase();
    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.db.$transaction(async (tx) => {
      await this.lock(tx);
      await this.nameFree(tx, name);
      if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
        throw new ConflictException("An account with that email already exists. Use a different one.");
      }
      const company = await tx.dispatchCompany.create({ data: { name } });
      const owner = await tx.user.create({
        data: {
          name: dto.name, email, phone: dto.phone, passwordHash, emailVerified: new Date(),
          role: Role.DISPATCHER, dispatchOwner: true, dispatchCompanyId: company.id,
        },
      });
      await this.audit.record(
        { action: "dispatch_company.create", entityType: "DispatchCompany", entityId: company.id, after: { name, ownerId: owner.id } },
        ctx, tx,
      );
    });
    await this.tellSuperAdmins(email);
  }

  /** Switching a company off signs nobody out, but shuts its desk and frees what it hasn't collected. */
  async updateCompany(id: string, dto: UpdateDispatchCompanyDto, ctx: AuditContext) {
    await this.db.$transaction(async (tx) => {
      await this.lock(tx);
      await tx.$queryRaw`SELECT "id" FROM "DispatchCompany" WHERE "id" = ${id} FOR UPDATE`;
      const company = await tx.dispatchCompany.findUnique({ where: { id } });
      if (!company) throw new NotFoundException("Company not found");
      const name = dto.name?.trim() || company.name;
      const isActive = dto.isActive ?? company.isActive;
      if (name !== company.name) await this.nameFree(tx, name, id);
      if (company.isActive && !isActive) {
        // Waits for any pickup or failed attempt in progress before deciding what to release.
        await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "dispatchCompanyId" = ${id} AND "status" IN ('PENDING', 'PROCESSING', 'OUT_FOR_DELIVERY') FOR UPDATE`;
        await tx.order.updateMany({
          where: { dispatchCompanyId: id, status: { in: ["PENDING", "PROCESSING"] } },
          data: { dispatchCompanyId: null, riderId: null, assignedAt: null, deliveryFailureReason: null },
        });
        if (await tx.order.count({ where: { dispatchCompanyId: id, status: "OUT_FOR_DELIVERY" } })) {
          throw new ConflictException("This company has parcels out for delivery. Close those first.");
        }
      }
      await tx.dispatchCompany.update({ where: { id }, data: { name, isActive } });
      await this.audit.record(
        {
          action: "dispatch_company.update", entityType: "DispatchCompany", entityId: id,
          before: { name: company.name, isActive: company.isActive }, after: { name, isActive },
        },
        ctx, tx,
      );
    });
  }

  // ─── Accounts ────────────────────────────────────────────

  accounts() {
    return this.db.user.findMany({
      where: { role: Role.DISPATCHER },
      select: ACCOUNT,
      orderBy: [{ dispatchOwner: "desc" }, { isActive: "desc" }, { createdAt: "asc" }],
    });
  }

  /** Serialises account changes, so there can't be two owners. */
  private lock(tx: Prisma.TransactionClient) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('dispatch-accounts'))`;
  }

  /**
   * Before a new owner takes over: nothing may be waiting to be paid to the old bank
   * account, and the account itself is removed so the new owner has to add their own.
   */
  private async handOver(tx: Prisma.TransactionClient, companyId: string) {
    // The same lock a withdrawal takes, so one can't slip in during the handover.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dispatch-payout:${companyId}`}))`;
    const waiting = await tx.dispatchPayout.count({ where: { companyId, status: { in: ["REQUESTED", "APPROVED"] } } });
    if (waiting) {
      throw new ConflictException("Finish or reject the waiting withdrawal requests before changing the owner");
    }
    await tx.dispatchBankAccount.deleteMany({ where: { id: companyId } });
    await tx.user.updateMany({ where: { dispatchCompanyId: companyId, dispatchOwner: true }, data: { dispatchOwner: false } });
  }

  private async tellSuperAdmins(ownerEmail: string) {
    const admins = await this.db.user.findMany({ where: { role: Role.SUPER_ADMIN, isActive: true }, select: { id: true } });
    for (const a of admins) {
      await this.notifier.tell(a.id, "New dispatch company owner", `${ownerEmail} can now manage the dispatch company's bank account and withdrawals. If you didn't expect this, switch the account off.`);
    }
  }

  /** Always a brand new account: an existing customer's role is never changed from here. */
  async create(dto: CreateDispatchAccountDto, ctx: AuditContext) {
    const email = dto.email.trim().toLowerCase();
    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.db.$transaction(async (tx) => {
      await this.lock(tx);
      if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
        throw new ConflictException("An account with that email already exists. Use a different one.");
      }
      const company = await tx.dispatchCompany.findUnique({ where: { id: dto.companyId } });
      if (!company?.isActive) throw new BadRequestException("Choose an active company");
      if (dto.owner && (await tx.user.count({ where: { dispatchCompanyId: company.id, dispatchOwner: true, isActive: true } }))) {
        throw new ConflictException("There is already a company owner. Create a dispatcher, then transfer ownership.");
      }
      // A company with no owner yet gets one from its first account.
      const owner = !!dto.owner || !(await tx.user.count({ where: { dispatchCompanyId: company.id, dispatchOwner: true } }));
      if (owner) await this.handOver(tx, company.id);
      const user = await tx.user.create({
        data: {
          name: dto.name, email, phone: dto.phone, passwordHash, emailVerified: new Date(),
          role: Role.DISPATCHER, dispatchOwner: owner, dispatchCompanyId: company.id,
        },
      });
      await this.audit.record(
        { action: "dispatch_account.create", entityType: "User", entityId: user.id, after: { owner, companyId: company.id } },
        ctx, tx,
      );
    });
    if (dto.owner) await this.tellSuperAdmins(email);
    return this.accounts();
  }

  async update(id: string, dto: UpdateDispatchAccountDto, ctx: AuditContext) {
    let formerOwners: string[] = [];
    let newOwner: string | null = null;
    await this.db.$transaction(async (tx) => {
      await this.lock(tx);
      const user = await tx.user.findFirst({ where: { id, role: Role.DISPATCHER }, select: ACCOUNT });
      if (!user) throw new NotFoundException("Dispatch account not found");
      const isActive = dto.isActive ?? user.isActive;
      const owner = dto.owner ?? user.dispatchOwner;
      if (dto.owner && !isActive) throw new BadRequestException("Switch the account on before making it the owner");

      if (dto.owner && !user.dispatchOwner) {
        const companyId = user.dispatchCompanyId;
        if (!companyId) throw new BadRequestException("This account isn't part of a company");
        formerOwners = (await tx.user.findMany({ where: { dispatchCompanyId: companyId, dispatchOwner: true }, select: { id: true } })).map((o) => o.id);
        await this.handOver(tx, companyId);
        newOwner = user.email;
      }
      await tx.user.update({ where: { id }, data: { isActive, dispatchOwner: owner } });
      await this.audit.record(
        {
          action: "dispatch_account.update", entityType: "User", entityId: id,
          before: { isActive: user.isActive, owner: user.dispatchOwner }, after: { isActive, owner },
        },
        ctx, tx,
      );
    });
    if (newOwner) await this.tellSuperAdmins(newOwner);
    for (const userId of formerOwners) {
      await this.notifier.tell(userId, "Company ownership changed", "Another account is now the owner of the dispatch company on Corisio. If you didn't expect this, contact Corisio support.");
    }
    return this.accounts();
  }

  // ─── Money ───────────────────────────────────────────────

  async payouts(q: SAListQueryDto) {
    let where: Prisma.DispatchPayoutWhereInput = {};
    if (q.status) {
      const status = q.status.toUpperCase() as PayoutStatus;
      if (!(Object.values(PayoutStatus) as string[]).includes(status)) throw new BadRequestException("Unknown status");
      where = { status };
    }
    const s = q.search?.trim();
    if (s) where = {
      ...where,
      OR: [{ reference: { contains: s, mode: "insensitive" } }, { company: { name: { contains: s, mode: "insensitive" } } }],
    };
    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.dispatchPayout.findMany({ where, include: WITH_COMPANY, orderBy: { requestedAt: "desc" }, skip, take }),
      this.db.dispatchPayout.count({ where }),
    ]);
    return paged(rows.map((r) => view(r)), total, q.page, q.perPage);
  }

  async payoutSummary() {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const agg = (where: Prisma.DispatchPayoutWhereInput) =>
      this.db.dispatchPayout.aggregate({ where, _count: true, _sum: { amount: true } })
        .then((a) => ({ count: a._count, amount: num(a._sum.amount) }));
    const [requested, approved, paidLast30Days] = await Promise.all([
      agg({ status: "REQUESTED" }), agg({ status: "APPROVED" }), agg({ status: "PAID", processedAt: { gte: since } }),
    ]);
    return { requested, approved, paidLast30Days };
  }

  /** The only call that returns the full account number. Every look is logged. */
  async payout(id: string, ctx: AuditContext) {
    const p = await this.db.dispatchPayout.findUnique({ where: { id }, include: WITH_COMPANY });
    if (!p) throw new NotFoundException("Payout not found");
    await this.audit.record({ action: "dispatch_payout.view_account", entityType: "DispatchPayout", entityId: id }, ctx);
    return view(p, decryptSecret(p.accountNumberEnc));
  }

  private async move(
    id: string,
    ctx: AuditContext,
    o: {
      from: PayoutStatus;
      to: PayoutStatus;
      action: string;
      reason?: string;
      data: Prisma.DispatchPayoutUncheckedUpdateManyInput;
      release?: boolean;
      message: (p: PayoutRow) => string;
    },
  ) {
    await this.db.$transaction(async (tx) => {
      const p = await tx.dispatchPayout.findUnique({ where: { id }, include: WITH_COMPANY });
      if (!p) throw new NotFoundException("Payout not found");

      if (o.to === "PAID") {
        const s = await tx.platformSettings.findUnique({ where: { id: "platform" }, select: { payoutDualControlAbove: true } });
        if (s?.payoutDualControlAbove && p.amount.gte(s.payoutDualControlAbove) && p.reviewedById === ctx.actorId) {
          throw new ForbiddenException("A withdrawal this large needs a second person to mark it paid");
        }
      }

      const res = await tx.dispatchPayout.updateMany({ where: { id, status: o.from }, data: { status: o.to, reason: o.reason ?? null, ...o.data } });
      if (!res.count) throw new ConflictException(`This payout is ${p.status.toLowerCase()}, so it can't be changed this way`);
      if (o.release) await this.ledger.releaseDispatchPayout(tx, { companyId: p.companyId, payoutId: id, amount: p.amount, actorId: ctx.actorId });
      await this.audit.record(
        { action: o.action, entityType: "DispatchPayout", entityId: id, before: { status: p.status.toLowerCase() }, after: { status: o.to.toLowerCase(), amount: num(p.amount) }, reason: o.reason },
        ctx, tx,
      );
    });

    const row = await this.db.dispatchPayout.findUniqueOrThrow({ where: { id }, include: WITH_COMPANY });
    await this.notifier.tell(row.requestedById, `Your withdrawal ${row.reference}: ${row.status.toLowerCase()}`, o.message(row));
    return view(row);
  }

  private reviewer(ctx: AuditContext) {
    return this.db.user
      .findUnique({ where: { id: ctx.actorId }, select: { name: true } })
      .then((u) => ({ reviewedById: ctx.actorId, reviewedByName: u?.name ?? null, reviewedAt: new Date() }));
  }

  async approve(id: string, ctx: AuditContext) {
    return this.move(id, ctx, {
      from: "REQUESTED", to: "APPROVED", action: "dispatch_payout.approve", data: await this.reviewer(ctx),
      message: (p) => `Your withdrawal of ₦${num(p.amount).toLocaleString("en-NG")} was approved and will be sent to your bank account.`,
    });
  }

  async reject(id: string, raw: string, ctx: AuditContext) {
    const reason = requireReason(raw);
    return this.move(id, ctx, {
      from: "REQUESTED", to: "REJECTED", action: "dispatch_payout.reject", reason, release: true,
      data: { ...(await this.reviewer(ctx)), processedAt: new Date() },
      message: () => `Your withdrawal wasn't approved. Reason: ${reason}. The money is back in your available balance.`,
    });
  }

  markPaid(id: string, raw: string, ctx: AuditContext) {
    const transferReference = raw?.trim() ?? "";
    if (transferReference.length < 4) throw new BadRequestException("Enter the bank's transfer reference");
    return this.move(id, ctx, {
      from: "APPROVED", to: "PAID", action: "dispatch_payout.mark_paid",
      data: { paidById: ctx.actorId, processedAt: new Date(), transferReference },
      message: (p) => `₦${num(p.amount).toLocaleString("en-NG")} was sent to your bank account (transfer reference ${transferReference}).`,
    });
  }

  markFailed(id: string, raw: string, ctx: AuditContext) {
    const reason = requireReason(raw);
    return this.move(id, ctx, {
      from: "APPROVED", to: "FAILED", action: "dispatch_payout.mark_failed", reason, release: true,
      data: { processedAt: new Date() },
      message: () => `The transfer failed: ${reason}. The money is back in your available balance.`,
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/dispatch")
export class SADispatchController {
  constructor(private dispatch: SADispatchService) {}

  @Get("companies")
  @RequirePermission(PERMISSIONS.dispatchView)
  async companies(@Request() req: { user: { role: string } }) {
    const withMoney = roleHasPermission(req.user.role, PERMISSIONS.payoutsView);
    return { message: "OK", data: await this.dispatch.companies(withMoney) };
  }

  @Post("companies")
  @RequirePermission(PERMISSIONS.dispatchManage)
  async createCompany(@Body() dto: CreateDispatchCompanyDto, @Audit() ctx: AuditContext) {
    await this.dispatch.createCompany(dto, ctx);
    return { message: "Company added", data: null };
  }

  @Patch("companies/:id")
  @RequirePermission(PERMISSIONS.dispatchManage)
  async updateCompany(@Param("id") id: string, @Body() dto: UpdateDispatchCompanyDto, @Audit() ctx: AuditContext) {
    await this.dispatch.updateCompany(id, dto, ctx);
    return { message: "Company updated", data: null };
  }

  @Get("accounts")
  @RequirePermission(PERMISSIONS.dispatchView)
  async accounts() {
    return { message: "OK", data: await this.dispatch.accounts() };
  }

  @Post("accounts")
  @RequirePermission(PERMISSIONS.dispatchManage)
  async create(@Body() dto: CreateDispatchAccountDto, @Audit() ctx: AuditContext) {
    return { message: "Account created", data: await this.dispatch.create(dto, ctx) };
  }

  @Patch("accounts/:id")
  @RequirePermission(PERMISSIONS.dispatchManage)
  async update(@Param("id") id: string, @Body() dto: UpdateDispatchAccountDto, @Audit() ctx: AuditContext) {
    return { message: "Account updated", data: await this.dispatch.update(id, dto, ctx) };
  }

  @Get("payouts")
  @RequirePermission(PERMISSIONS.payoutsView)
  async payouts(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.dispatch.payouts(q) };
  }

  @Get("payouts/summary")
  @RequirePermission(PERMISSIONS.payoutsView)
  async summary() {
    return { message: "OK", data: await this.dispatch.payoutSummary() };
  }

  @Get("payouts/:id")
  @RequirePermission(PERMISSIONS.payoutsView)
  async payout(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "OK", data: await this.dispatch.payout(id, ctx) };
  }

  @Post("payouts/:id/approve")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async approve(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "Payout approved", data: await this.dispatch.approve(id, ctx) };
  }

  @Post("payouts/:id/reject")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async reject(@Param("id") id: string, @Body() dto: ReasonDto, @Audit() ctx: AuditContext) {
    return { message: "Payout rejected", data: await this.dispatch.reject(id, dto.reason, ctx) };
  }

  @Post("payouts/:id/mark-paid")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async paid(@Param("id") id: string, @Body() dto: MarkPaidDto, @Audit() ctx: AuditContext) {
    return { message: "Payout marked as paid", data: await this.dispatch.markPaid(id, dto.transferReference, ctx) };
  }

  @Post("payouts/:id/mark-failed")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async failed(@Param("id") id: string, @Body() dto: ReasonDto, @Audit() ctx: AuditContext) {
    return { message: "Payout marked as failed", data: await this.dispatch.markFailed(id, dto.reason, ctx) };
  }
}
