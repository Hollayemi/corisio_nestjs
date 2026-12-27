import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpException, HttpStatus,
  Injectable, Logger, Post, Put, Query,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { CurrentUser } from "../common/decorator/current-user.decorator.js";
import { DatabaseService } from "../database/database.service.js";
import { BankService } from "../finance/bank.service.js";
import { encryptSecret } from "../finance/crypto.util.js";
import { BankAccountDto, PayoutListQueryDto, RequestPayoutDto } from "../finance/finance.dto.js";
import { LedgerService } from "../finance/ledger.service.js";
import { serializePayout } from "../finance/payouts.service.js";
import { RateLimiter } from "../finance/rate-limit.util.js";
import { Prisma } from "../generated/prisma/client.js";
import { NotificationsService } from "../notification/notifications.service.js";
import { DispatcherOnly } from "./dispatch.guard.js";

const ZERO = new Prisma.Decimal(0);
const HOUR_MS = 60 * 60 * 1000;
const naira = (d: Prisma.Decimal | number) => `₦${Number(d).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

type Me = { id: string; name: string; dispatchOwner: boolean };

/**
 * The dispatch company's earnings, bank account and withdrawals. Same rules and response
 * shapes as a store's (finance/payouts.service.ts). Only the company owner gets in.
 */
import { OrderAlertsService } from "../order-alerts/order-alerts.service.js";

@Injectable()
export class DispatchFinanceService {
  private readonly logger = new Logger(DispatchFinanceService.name);
  private readonly lookups = new RateLimiter(10, 60_000);

  constructor(
    private alerts: OrderAlertsService,
    private db: DatabaseService,
    private ledger: LedgerService,
    private banks: BankService,
    private notifications: NotificationsService,
  ) {}

  /**
   * The company this owner may see money for. Read from the database, never from the request.
   * Works while the company is switched off: what it earned is still owed to it.
   */
  private async owner(user: Me) {
    const me = await this.db.user.findUnique({
      where: { id: user.id },
      select: { dispatchOwner: true, dispatchCompanyId: true },
    });
    if (!me?.dispatchOwner || !me.dispatchCompanyId) {
      throw new ForbiddenException("Only the company owner can see and withdraw earnings");
    }
    return { id: me.dispatchCompanyId };
  }

  private blocker(bank: { withdrawalsAllowedAfter: Date } | null, now: Date): string | null {
    if (!bank) return "Add a bank account first.";
    if (bank.withdrawalsAllowedAfter > now) {
      const when = bank.withdrawalsAllowedAfter.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
      return `The bank account changed recently, so withdrawals open again on ${when}.`;
    }
    return null;
  }

  private minWithdrawal(client: Prisma.TransactionClient | DatabaseService = this.db) {
    return client.platformSettings
      .findUnique({ where: { id: "platform" }, select: { minWithdrawal: true } })
      .then((s) => s?.minWithdrawal ?? null);
  }

  async summary(user: Me) {
    const { id: companyId } = await this.owner(user);
    const now = new Date();
    const [bank, min, available, pending, commission, inReview, paid] = await Promise.all([
      this.db.dispatchBankAccount.findUnique({ where: { id: companyId } }),
      this.minWithdrawal(),
      this.ledger.dispatchAvailable(companyId, this.db, now),
      this.ledger.dispatchPending(companyId, now),
      this.ledger.dispatchTotalCommission(companyId),
      this.db.dispatchPayout.aggregate({ where: { companyId, status: { in: ["REQUESTED", "APPROVED"] } }, _sum: { amount: true } }),
      this.db.dispatchPayout.aggregate({ where: { companyId, status: "PAID" }, _sum: { amount: true } }),
    ]);
    const reason =
      this.blocker(bank, now) ??
      (available.lte(0)
        ? "You have no cleared earnings to withdraw yet."
        : min && available.lt(min)
          ? `You need at least ${naira(min)} cleared to withdraw.`
          : null);

    return {
      currency: "NGN",
      available: Number(available),
      pendingClearing: Number(pending),
      withdrawalInReview: Number(inReview._sum.amount ?? ZERO),
      totalWithdrawn: Number(paid._sum.amount ?? ZERO),
      totalCommission: Number(commission),
      minWithdrawal: min === null ? null : Number(min),
      bankAccount: bank
        ? {
            bankCode: bank.bankCode, bankName: bank.bankName, accountName: bank.accountName,
            accountLast4: bank.accountLast4, verifiedAt: bank.verifiedAt.toISOString(),
          }
        : null,
      canWithdraw: reason === null,
      cannotWithdrawReason: reason,
    };
  }

  async listPayouts(user: Me, q: PayoutListQueryDto) {
    const { id: companyId } = await this.owner(user);
    const page = q.page ?? 1;
    const perPage = q.perPage ?? 10;
    const where: Prisma.DispatchPayoutWhereInput = { companyId, ...(q.status ? { status: q.status } : {}) };
    const [rows, total] = await Promise.all([
      this.db.dispatchPayout.findMany({ where, orderBy: { requestedAt: "desc" }, skip: (page - 1) * perPage, take: perPage }),
      this.db.dispatchPayout.count({ where }),
    ]);
    return { items: rows.map((r) => serializePayout({ ...r, storeId: "dispatch" } as never)), total, page, perPage };
  }

  /** One line per completed delivery. */
  async listEarnings(user: Me, q: PayoutListQueryDto) {
    const { id: companyId } = await this.owner(user);
    const page = q.page ?? 1;
    const perPage = q.perPage ?? 10;
    const now = new Date();
    const where: Prisma.DispatchLedgerEntryWhereInput = { companyId, type: "SALE" };
    const [sales, total] = await Promise.all([
      this.db.dispatchLedgerEntry.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * perPage, take: perPage }),
      this.db.dispatchLedgerEntry.count({ where }),
    ]);
    const orders = await this.db.order.findMany({
      where: { id: { in: sales.map((s) => s.orderId!) } },
      select: { id: true, orderNumber: true, deliveredAt: true, dispatchCommission: true },
    });
    const byId = new Map(orders.map((o) => [o.id, o]));

    const items = sales.map((s) => {
      const o = byId.get(s.orderId!);
      const cut = o?.dispatchCommission ?? ZERO;
      return {
        orderId: s.orderId!,
        orderNumber: o?.orderNumber ?? "",
        date: (o?.deliveredAt ?? s.createdAt).toISOString(),
        orderTotal: Number(s.amount),
        commissionPercent: s.amount.gt(0) ? Number(cut.div(s.amount).mul(100).toDecimalPlaces(2)) : 0,
        commission: Number(cut),
        net: Number(s.amount.minus(cut)),
        status: s.availableAt <= now ? ("available" as const) : ("pending" as const),
      };
    });
    return { items, total, page, perPage };
  }

  async requestPayout(user: Me, dto: RequestPayoutDto) {
    const { id: companyId } = await this.owner(user);
    const amount = new Prisma.Decimal(dto.amount);

    const payout = await this.db.$transaction(async (tx) => {
      // One withdrawal at a time, so the same balance can't be spent twice.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dispatch-payout:${companyId}`}))`;

      const repeat = await tx.dispatchPayout.findUnique({ where: { clientRequestId: dto.clientRequestId } });
      if (repeat) {
        if (repeat.companyId !== companyId || !repeat.amount.equals(amount)) throw new ConflictException("That request was already used for a different amount");
        return repeat;
      }

      const now = new Date();
      const bank = await tx.dispatchBankAccount.findUnique({ where: { id: companyId } });
      const min = await this.minWithdrawal(tx);
      const available = await this.ledger.dispatchAvailable(companyId, tx, now);

      const blocked = this.blocker(bank, now);
      if (blocked) throw new BadRequestException(blocked);
      if (min && amount.lt(min)) throw new BadRequestException(`The minimum withdrawal is ${naira(min)}.`);
      if (amount.gt(available)) throw new BadRequestException(`You can withdraw up to ${naira(available.lt(0) ? ZERO : available)}.`);

      const created = await tx.dispatchPayout.create({
        data: {
          companyId,
          reference: `DP-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex").toUpperCase()}`,
          amount,
          clientRequestId: dto.clientRequestId,
          bankCode: bank!.bankCode,
          bankName: bank!.bankName,
          accountName: bank!.accountName,
          accountNumberEnc: bank!.accountNumberEnc,
          accountLast4: bank!.accountLast4,
          requestedById: user.id,
          requestedByName: user.name,
        },
      });
      await this.ledger.holdForDispatchPayout(tx, { companyId, payoutId: created.id, amount, actorId: user.id });
      await tx.auditLog.create({
        data: { actorId: user.id, action: "dispatch_payout.request", entityType: "DispatchPayout", entityId: created.id, after: { amount: Number(amount), reference: created.reference } },
      });
      return created;
    });

    void this.alerts.withdrawalRequested("The dispatch company", Number(payout.amount));
    return serializePayout({ ...payout, storeId: "dispatch" } as never);
  }

  private throttle(userId: string) {
    if (!this.lookups.allow(userId)) {
      throw new HttpException("Too many account checks. Wait a minute and try again.", HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async resolveAccount(user: Me, dto: BankAccountDto) {
    await this.owner(user);
    this.throttle(user.id);
    const r = await this.banks.resolve(dto.accountNumber, dto.bankCode);
    return { accountName: r.accountName };
  }

  async saveBankAccount(user: Me, dto: BankAccountDto) {
    const { id: companyId } = await this.owner(user);
    this.throttle(user.id);
    const r = await this.banks.resolve(dto.accountNumber, dto.bankCode);
    const now = new Date();
    const cooldownHours = Number(process.env.BANK_ACCOUNT_COOLDOWN_HOURS ?? 24);
    const last4 = dto.accountNumber.slice(-4);
    const data = {
      bankCode: dto.bankCode, bankName: r.bankName, accountName: r.accountName,
      accountNumberEnc: encryptSecret(dto.accountNumber), accountLast4: last4, verifiedAt: now,
      withdrawalsAllowedAfter: new Date(now.getTime() + cooldownHours * HOUR_MS), updatedById: user.id,
    };
    const saved = await this.db.$transaction(async (tx) => {
      const before = await tx.dispatchBankAccount.findUnique({ where: { id: companyId }, select: { bankName: true, accountLast4: true } });
      const row = await tx.dispatchBankAccount.upsert({ where: { id: companyId }, update: data, create: { id: companyId, ...data } });
      await tx.auditLog.create({
        data: {
          actorId: user.id, action: before ? "dispatch_bank.change" : "dispatch_bank.add", entityType: "DispatchBankAccount", entityId: row.id,
          before: before ?? undefined, after: { bankName: r.bankName, accountLast4: last4 },
        },
      });
      return row;
    });

    try {
      await this.notifications.notify({
        userId: user.id, channels: ["EMAIL"],
        subject: "Your payout account was changed",
        body: `The dispatch payout account is now ${r.bankName} ending ${last4}. Withdrawals are paused for ${cooldownHours} hours as a safety measure. If this wasn't you, contact Corisio support right away.`,
      });
    } catch (err) {
      this.logger.warn(`Couldn't email bank change notice: ${(err as Error).message}`);
    }

    return {
      bankCode: saved.bankCode, bankName: saved.bankName, accountName: saved.accountName,
      accountLast4: saved.accountLast4, verifiedAt: saved.verifiedAt.toISOString(),
    };
  }
}

@DispatcherOnly()
@Controller("dispatch/finance")
export class DispatchFinanceController {
  constructor(private finance: DispatchFinanceService) {}

  @Get("summary")
  async summary(@CurrentUser() u: Me) {
    return { message: "OK", data: await this.finance.summary(u) };
  }

  @Get("earnings")
  async earnings(@CurrentUser() u: Me, @Query() q: PayoutListQueryDto) {
    return { message: "OK", data: await this.finance.listEarnings(u, q) };
  }

  @Get()
  async list(@CurrentUser() u: Me, @Query() q: PayoutListQueryDto) {
    return { message: "OK", data: await this.finance.listPayouts(u, q) };
  }

  @Post()
  async request(@CurrentUser() u: Me, @Body() dto: RequestPayoutDto) {
    return { message: "Withdrawal requested", data: await this.finance.requestPayout(u, dto) };
  }

  @Post("bank-account/resolve")
  async resolve(@CurrentUser() u: Me, @Body() dto: BankAccountDto) {
    return { message: "OK", data: await this.finance.resolveAccount(u, dto) };
  }

  @Put("bank-account")
  async saveBank(@CurrentUser() u: Me, @Body() dto: BankAccountDto) {
    return { message: "Bank account saved", data: await this.finance.saveBankAccount(u, dto) };
  }
}
