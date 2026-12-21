import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { CustomerStatus, OrderStatus } from "../../generated/prisma/enums.js";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { dateRange, iso, num, pageArgs, paged, parseSort, requireReason } from "../common/helpers.js";
import { SANotifier } from "../common/notifier.service.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";
import type { StatusChangeDto } from "../common/status.dto.js";
import { ACCOUNT_STATUS_IN, accountStatusFilter, accountStatusOut } from "../common/status-maps.js";
import { isPlatformStaff } from "../permissions.js";

/** Orders that don't count towards what a customer has spent. */
const NOT_SPENT: OrderStatus[] = [OrderStatus.CANCELLED, OrderStatus.REFUNDED, OrderStatus.RETURNED];

export type AccountScope = "customer" | "owner";

@Injectable()
export class SAUsersService {
  constructor(
    private db: DatabaseService,
    private audit: AuditService,
    private notifier: SANotifier,
  ) {}

  // ─── List ────────────────────────────────────────────────

  async list(q: SAListQueryDto) {
    const where: Prisma.UserWhereInput = { role: "CUSTOMER" };
    const and: Prisma.UserWhereInput[] = [];

    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { id: s },
          { name: { contains: s, mode: "insensitive" } },
          { email: { contains: s, mode: "insensitive" } },
          { phone: { contains: s } },
        ],
      });
    }
    if (q.status) {
      const set = accountStatusFilter(q.status);
      if (!set) throw new BadRequestException("Unknown status");
      and.push({ customerStatus: { in: set } });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ createdAt: range });
    if (and.length) where.AND = and;

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: parseSort(q.sort, ["createdAt", "name"], { createdAt: "desc" }),
        skip,
        take,
        select: {
          id: true, name: true, email: true, phone: true, createdAt: true,
          emailVerified: true, customerStatus: true,
        },
      }),
      this.db.user.count({ where }),
    ]);

    const stats = await this.orderStats(rows.map((r) => r.id));
    return paged(
      rows.map((u) => {
        const s = stats.get(u.id);
        return {
          id: u.id,
          name: u.name,
          email: u.email,
          phone: u.phone,
          createdAt: u.createdAt.toISOString(),
          emailVerified: !!u.emailVerified,
          // The platform has no phone-verification step yet.
          phoneVerified: false,
          totalOrders: s?.total ?? 0,
          completedOrders: s?.completed ?? 0,
          cancelledOrders: s?.cancelled ?? 0,
          totalSpent: s?.spent ?? 0,
          status: accountStatusOut(u.customerStatus),
        };
      }),
      total,
      q.page,
      q.perPage,
    );
  }

  /** One grouped query for the whole page, not one per row. */
  private async orderStats(userIds: string[]) {
    const out = new Map<string, { total: number; completed: number; cancelled: number; spent: number }>();
    if (userIds.length === 0) return out;

    const groups = await this.db.order.groupBy({
      by: ["userId", "status"],
      where: { userId: { in: userIds } },
      _count: { _all: true },
      _sum: { total: true },
    });
    for (const g of groups) {
      const s = out.get(g.userId) ?? { total: 0, completed: 0, cancelled: 0, spent: 0 };
      s.total += g._count._all;
      if (g.status === OrderStatus.DELIVERED) s.completed += g._count._all;
      if (g.status === OrderStatus.CANCELLED) s.cancelled += g._count._all;
      if (!NOT_SPENT.includes(g.status)) s.spent += num(g._sum.total);
      out.set(g.userId, s);
    }
    return out;
  }

  // ─── Detail ──────────────────────────────────────────────

  async detail(id: string) {
    const user = await this.db.user.findFirst({ where: { id, role: "CUSTOMER" } });
    if (!user) throw new NotFoundException("User not found");

    const [stats, recent, payments, reviewsCount] = await Promise.all([
      this.orderStats([id]),
      this.db.order.findMany({
        where: { userId: id },
        orderBy: { placedAt: "desc" },
        take: 5,
        select: { id: true, orderNumber: true, total: true, status: true, placedAt: true },
      }),
      this.db.payment.findMany({
        where: { userId: id },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { providerRef: true },
      }),
      this.db.orderRating.count({ where: { userId: id } }),
    ]);
    const s = stats.get(id);

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      createdAt: user.createdAt.toISOString(),
      emailVerified: !!user.emailVerified,
      phoneVerified: false,
      totalOrders: s?.total ?? 0,
      completedOrders: s?.completed ?? 0,
      cancelledOrders: s?.cancelled ?? 0,
      totalSpent: s?.spent ?? 0,
      status: accountStatusOut(user.customerStatus),
      avatarUrl: user.image,
      recentOrders: recent.map((o) => ({
        id: o.id,
        reference: o.orderNumber,
        total: num(o.total),
        status: o.status.toLowerCase(),
        createdAt: o.placedAt.toISOString(),
      })),
      reviewsCount,
      ticketsCount: null, // no support-ticket module yet
      transactionReferences: payments.map((p) => p.providerRef),
      notes: [], // internal admin notes arrive in Phase 2
      statusReason: user.customerStatus === CustomerStatus.ACTIVE ? null : user.suspendedReason,
    };
  }

  // ─── Status change (customers AND store owners) ──────────

  /**
   * The one place an account is suspended/blocked/reactivated.
   *  - a reason (min 5 chars) is required to suspend or block
   *  - platform staff accounts can never be changed here
   *  - the transition is checked atomically (a double click or two admins can't both win)
   *  - sessions are revoked and sign-in is blocked while not active
   *  - for store owners, their live stores are suspended/restored with them
   */
  async changeStatus(id: string, dto: StatusChangeDto, ctx: AuditContext, scope: AccountScope) {
    const to = ACCOUNT_STATUS_IN[dto.status as keyof typeof ACCOUNT_STATUS_IN];
    if (!to) throw new BadRequestException("Status must be active, suspended or blocked");
    const reactivating = to === CustomerStatus.ACTIVE;
    const reason = reactivating ? (dto.reason?.trim() || null) : requireReason(dto.reason);

    const user = await this.db.user.findFirst({
      where:
        scope === "owner"
          ? { id, storeMemberships: { some: { role: "OWNER" } } }
          : { id, role: "CUSTOMER" },
    });
    if (!user) throw new NotFoundException(scope === "owner" ? "Store owner not found" : "User not found");
    if (isPlatformStaff(user.role)) throw new ForbiddenException("Platform staff accounts can't be managed here");
    if (user.id === ctx.actorId) throw new ForbiddenException("You can't change your own account");

    const from = user.customerStatus;
    const sameState = accountStatusOut(from) === accountStatusOut(to);
    if (sameState) throw new ConflictException(`Account is already ${accountStatusOut(to)}`);

    const now = new Date();
    const affectedStores: string[] = [];

    await this.db.$transaction(async (tx) => {
      // Compare-and-set on the status we read, so concurrent changes can't both apply.
      const res = await tx.user.updateMany({
        where: { id, customerStatus: from },
        data: {
          customerStatus: to,
          isActive: reactivating,
          suspendedAt: reactivating ? null : now,
          suspendedReason: reactivating ? null : reason,
        },
      });
      if (res.count === 0) throw new ConflictException("Account status changed meanwhile, please refresh");

      if (!reactivating) {
        await tx.adminSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
      }

      await tx.customerActivity.create({
        data: { userId: id, type: "OTHER", title: `Account ${accountStatusOut(to)} by platform staff` },
      });

      if (scope === "owner") {
        const owned = { members: { some: { userId: id, role: "OWNER" as const } } };
        const stores = reactivating
          ? await tx.store.findMany({ where: { ...owned, suspendedViaOwner: true }, select: { id: true } })
          : await tx.store.findMany({ where: { ...owned, status: "ACTIVE" }, select: { id: true } });
        const ids = stores.map((s) => s.id);
        affectedStores.push(...ids);

        if (ids.length) {
          await tx.store.updateMany({
            where: { id: { in: ids } },
            data: reactivating
              ? { status: "ACTIVE", statusReason: null, suspendedViaOwner: false, statusChangedAt: now }
              : {
                  status: "SUSPENDED",
                  statusReason: `Owner account ${accountStatusOut(to)}`,
                  suspendedViaOwner: true,
                  statusChangedAt: now,
                },
          });
        }
      }

      await this.audit.record(
        {
          action: `${scope === "owner" ? "store_owner" : "user"}.${reactivating ? "reactivate" : accountStatusOut(to) === "blocked" ? "block" : "suspend"}`,
          entityType: "User",
          entityId: id,
          before: { status: accountStatusOut(from) },
          after: { status: accountStatusOut(to), affectedStores },
          reason,
        },
        ctx,
        tx,
      );
    });

    await this.notifier.tell(
      id,
      reactivating ? "Your Corisio account is active again" : `Your Corisio account was ${accountStatusOut(to)}`,
      reactivating
        ? "Your account has been reactivated. You can sign in again."
        : `Your account was ${accountStatusOut(to)} by the Corisio team. Reason: ${reason}`,
    );

    return scope === "owner" ? this.ownerRow(id) : this.detail(id);
  }

  /** Owner list row (shared with the store-owners resource). */
  async ownerRow(id: string) {
    const u = await this.db.user.findUniqueOrThrow({
      where: { id },
      select: {
        id: true, name: true, email: true, phone: true, createdAt: true, customerStatus: true,
        storeMemberships: { where: { role: "OWNER" }, select: { storeId: true } },
      },
    });
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      createdAt: u.createdAt.toISOString(),
      storesCount: u.storeMemberships.length,
      status: accountStatusOut(u.customerStatus),
    };
  }
}
