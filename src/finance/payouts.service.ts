import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { Prisma } from "../generated/prisma/client.js";
import type { PayoutStatus, StoreMemberRole } from "../generated/prisma/enums.js";
import { DatabaseService } from "../database/database.service.js";
import { NotificationsService } from "../notification/notifications.service.js";
import { BankService } from "./bank.service.js";
import { encryptSecret } from "./crypto.util.js";
import type { BankAccountDto, RequestPayoutDto } from "./finance.dto.js";
import { LedgerService } from "./ledger.service.js";
import { RateLimiter } from "./rate-limit.util.js";

const ZERO = new Prisma.Decimal(0);
const HOUR_MS = 60 * 60 * 1000;
/** Who may see a store's money: the owner and the operations manager. Only the owner may move it. */
const MONEY_VIEWERS: StoreMemberRole[] = ["OWNER", "OPERATIONS_MANAGER"];
const OWNER_ONLY: StoreMemberRole[] = ["OWNER"];

const naira = (d: Prisma.Decimal | number) =>
  `₦${Number(d).toLocaleString("en-NG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export type PayoutRow = Prisma.PayoutGetPayload<object>;

export const serializePayout = (p: PayoutRow) => ({
  id: p.id,
  reference: p.reference,
  amount: Number(p.amount),
  status: p.status.toLowerCase() as Lowercase<PayoutStatus>,
  requestedAt: p.requestedAt.toISOString(),
  processedAt: p.processedAt?.toISOString() ?? null,
  reason: p.reason,
  transferReference: p.transferReference,
  bankLabel: `${p.bankName} ending ${p.accountLast4}`,
});

/** Money screens for a store owner: balances, earnings per order, withdrawals, bank account. */
import { OrderAlertsService } from "../order-alerts/order-alerts.service.js";

@Injectable()
export class PayoutsService {
  private readonly logger = new Logger(PayoutsService.name);
  /** Looking up accounts is a way to probe for real account holders, so it is rate limited. */
  private readonly lookups = new RateLimiter(10, 60_000);

  constructor(
    private alerts: OrderAlertsService,
    private db: DatabaseService,
    private ledger: LedgerService,
    private banks: BankService,
    private notifications: NotificationsService,
  ) {}

  private async member(userId: string, storeId: string, roles: StoreMemberRole[]) {
    const m = await this.db.storeMember.findFirst({ where: { userId, storeId, status: "ACTIVE" } });
    if (!m) throw new ForbiddenException("Not a member of this store");
    if (!roles.includes(m.role)) {
      throw new ForbiddenException(
        roles === OWNER_ONLY ? "Only the store owner can do this" : "You don't have access to this store's earnings",
      );
    }
    return m;
  }

  /** The plain-language reason a withdrawal can't happen right now, or null if it can. */
  private blocker(p: {
    storeStatus: string;
    bank: { withdrawalsAllowedAfter: Date } | null;
    available: Prisma.Decimal;
    min: Prisma.Decimal | null;
    now: Date;
    /** false = only check the store, bank account and cooling-off (the caller checks the amount itself) */
    checkBalance?: boolean;
  }): string | null {
    if (p.storeStatus !== "ACTIVE") return "Your store has to be approved and active before you can withdraw.";
    if (!p.bank) return "Add a bank account first.";
    if (p.bank.withdrawalsAllowedAfter > p.now) {
      const when = p.bank.withdrawalsAllowedAfter.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
      return `You changed your bank account recently, so withdrawals open again on ${when}.`;
    }
    if (p.checkBalance === false) return null;
    if (p.available.lte(0)) return "You have no cleared earnings to withdraw yet.";
    if (p.min && p.available.lt(p.min)) return `You need at least ${naira(p.min)} cleared to withdraw.`;
    return null;
  }

  // ─── Summary ─────────────────────────────────────────────

  async summary(userId: string, storeId: string) {
    await this.member(userId, storeId, MONEY_VIEWERS);
    const now = new Date();

    const [store, bank, settings, available, pending, commission, inReview, paid] = await Promise.all([
      this.db.store.findUniqueOrThrow({ where: { id: storeId }, select: { status: true } }),
      this.db.storeBankAccount.findUnique({ where: { storeId } }),
      this.db.platformSettings.findUnique({ where: { id: "platform" }, select: { minWithdrawal: true } }),
      this.ledger.available(storeId, this.db, now),
      this.ledger.pendingClearing(storeId, now),
      this.ledger.totalCommission(storeId),
      this.db.payout.aggregate({ where: { storeId, status: { in: ["REQUESTED", "APPROVED"] } }, _sum: { amount: true } }),
      this.db.payout.aggregate({ where: { storeId, status: "PAID" }, _sum: { amount: true } }),
    ]);

    const min = settings?.minWithdrawal ?? null;
    const reason = this.blocker({ storeStatus: store.status, bank, available, min, now });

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

  // ─── Lists ───────────────────────────────────────────────

  async listPayouts(userId: string, storeId: string, q: { page?: number; perPage?: number; status?: PayoutStatus }) {
    await this.member(userId, storeId, MONEY_VIEWERS);
    const page = q.page ?? 1;
    const perPage = q.perPage ?? 10;
    const where: Prisma.PayoutWhereInput = { storeId, ...(q.status ? { status: q.status } : {}) };
    const [rows, total] = await Promise.all([
      this.db.payout.findMany({ where, orderBy: { requestedAt: "desc" }, skip: (page - 1) * perPage, take: perPage }),
      this.db.payout.count({ where }),
    ]);
    return { items: rows.map(serializePayout), total, page, perPage };
  }

  /** One line per paid order: what the customer paid, Corisio's commission, what the store keeps. */
  async listEarnings(userId: string, storeId: string, q: { page?: number; perPage?: number }) {
    await this.member(userId, storeId, MONEY_VIEWERS);
    const page = q.page ?? 1;
    const perPage = q.perPage ?? 10;
    const now = new Date();
    const where: Prisma.OrderWhereInput = { storeId, payments: { some: { status: "SUCCESS" } } };

    const [orders, total] = await Promise.all([
      this.db.order.findMany({
        where, orderBy: { placedAt: "desc" }, skip: (page - 1) * perPage, take: perPage,
        select: { id: true, orderNumber: true, placedAt: true, total: true, status: true, commissionRate: true, commissionAmount: true, dispatchFee: true },
      }),
      this.db.order.count({ where }),
    ]);
    const sales = await this.db.ledgerEntry.findMany({
      where: { orderId: { in: orders.map((o) => o.id) }, type: "SALE" },
      select: { orderId: true, availableAt: true },
    });
    const availableAt = new Map(sales.map((s) => [s.orderId, s.availableAt]));

    const items = orders.map((o) => {
      const cleared = (availableAt.get(o.id) ?? null) !== null && availableAt.get(o.id)! <= now;
      const status =
        o.status === "REFUNDED" || o.status === "RETURNED" || o.status === "CANCELLED"
          ? ("refunded" as const)
          : o.status === "DELIVERED" && cleared
            ? ("available" as const)
            : ("pending" as const);
      return {
        orderId: o.id,
        orderNumber: o.orderNumber,
        date: o.placedAt.toISOString(),
        orderTotal: Number(o.total),
        // Orders placed before commissions were recorded have no figure; say so instead of guessing.
        commissionPercent: o.commissionRate === null ? null : Number(o.commissionRate),
        commission: o.commissionAmount === null ? null : Number(o.commissionAmount),
        deliveryFee: o.dispatchFee === null ? null : Number(o.dispatchFee),
        net: o.commissionAmount === null ? null : Number(o.total.minus(o.commissionAmount).minus(o.dispatchFee ?? ZERO)),
        status,
      };
    });
    return { items, total, page, perPage };
  }

  // ─── Withdraw ────────────────────────────────────────────

  async requestPayout(userId: string, storeId: string, dto: RequestPayoutDto) {
    await this.member(userId, storeId, OWNER_ONLY);
    const amount = new Prisma.Decimal(dto.amount);

    const payout = await this.db.$transaction(async (tx) => {
      // One withdrawal at a time per store: nobody can spend the same balance twice.
      await tx.$queryRaw`SELECT "id" FROM "Store" WHERE "id" = ${storeId} FOR UPDATE`;

      const repeat = await tx.payout.findUnique({
        where: { storeId_clientRequestId: { storeId, clientRequestId: dto.clientRequestId } },
      });
      if (repeat) {
        if (!repeat.amount.equals(amount)) throw new ConflictException("That request was already used for a different amount");
        return repeat; // a retry or double click: same payout, nothing new
      }

      const now = new Date();
      const [store, bank, settings, available] = await Promise.all([
        tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { status: true } }),
        tx.storeBankAccount.findUnique({ where: { storeId } }),
        tx.platformSettings.findUnique({ where: { id: "platform" }, select: { minWithdrawal: true } }),
        this.ledger.available(storeId, tx, now),
      ]);
      const min = settings?.minWithdrawal ?? null;

      const blocked = this.blocker({ storeStatus: store.status, bank, available, min, now, checkBalance: false });
      if (blocked) throw new BadRequestException(blocked);
      if (min && amount.lt(min)) throw new BadRequestException(`The minimum withdrawal is ${naira(min)}.`);
      if (amount.gt(available)) throw new BadRequestException(`You can withdraw up to ${naira(available.lt(0) ? ZERO : available)}.`);

      const created = await tx.payout.create({
        data: {
          storeId,
          reference: `PO-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex").toUpperCase()}`,
          amount,
          clientRequestId: dto.clientRequestId,
          bankCode: bank!.bankCode,
          bankName: bank!.bankName,
          accountName: bank!.accountName,
          accountNumberEnc: bank!.accountNumberEnc,
          accountLast4: bank!.accountLast4,
          requestedById: userId,
        },
      });
      await this.ledger.holdForPayout(tx, { storeId, payoutId: created.id, amount, actorId: userId });
      await tx.auditLog.create({
        data: { storeId, actorId: userId, action: "payout.request", entityType: "Payout", entityId: created.id, after: { amount: Number(amount), reference: created.reference } },
      });
      return created;
    });

    void this.alerts.withdrawalRequested("A store", Number(payout.amount));
    return serializePayout(payout);
  }

  // ─── Bank account ────────────────────────────────────────

  banksList() {
    return this.banks.banks();
  }

  private throttle(userId: string) {
    if (!this.lookups.allow(userId)) {
      throw new HttpException("Too many account checks. Wait a minute and try again.", HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async resolveAccount(userId: string, storeId: string, dto: BankAccountDto) {
    await this.member(userId, storeId, OWNER_ONLY);
    this.throttle(userId);
    const r = await this.banks.resolve(dto.accountNumber, dto.bankCode);
    return { accountName: r.accountName };
  }

  async saveBankAccount(userId: string, storeId: string, dto: BankAccountDto) {
    await this.member(userId, storeId, OWNER_ONLY);
    this.throttle(userId);

    // The name is looked up again here: whatever the browser showed is never trusted.
    const r = await this.banks.resolve(dto.accountNumber, dto.bankCode);
    const enc = encryptSecret(dto.accountNumber);
    const now = new Date();
    const cooldownHours = Number(process.env.BANK_ACCOUNT_COOLDOWN_HOURS ?? 24);
    const allowedAfter = new Date(now.getTime() + cooldownHours * HOUR_MS);
    const last4 = dto.accountNumber.slice(-4);

    const data = {
      bankCode: dto.bankCode, bankName: r.bankName, accountName: r.accountName, accountNumberEnc: enc,
      accountLast4: last4, verifiedAt: now, withdrawalsAllowedAfter: allowedAfter, updatedById: userId,
    };
    const saved = await this.db.$transaction(async (tx) => {
      const before = await tx.storeBankAccount.findUnique({ where: { storeId }, select: { bankName: true, accountLast4: true } });
      const row = await tx.storeBankAccount.upsert({ where: { storeId }, update: data, create: { storeId, ...data } });
      await tx.auditLog.create({
        data: {
          storeId, actorId: userId, action: before ? "bank_account.change" : "bank_account.add", entityType: "StoreBankAccount", entityId: row.id,
          before: before ?? undefined, after: { bankName: r.bankName, accountLast4: last4 },
        },
      });
      return row;
    });

    // Telling the owner is the main defence against someone else changing it.
    try {
      await this.notifications.notify({
        userId, channels: ["EMAIL"],
        subject: "Your Corisio payout account was changed",
        body: `The payout account for your store is now ${r.bankName} ending ${last4}. Withdrawals are paused for ${cooldownHours} hours as a safety measure. If this wasn't you, contact Corisio support right away.`,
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
