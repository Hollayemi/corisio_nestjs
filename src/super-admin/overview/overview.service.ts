import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DatabaseService } from "../../database/database.service.js";
import { addDays, endOfLagosDay, lagosDateKey, startOfLagosDay } from "../common/helpers.js";
import { PERMISSIONS, roleHasPermission } from "../permissions.js";
import type { SAOverviewQueryDto } from "./overview.dto.js";

type Range = { from: Date; to: Date };
type Day = {
  date: string;
  gmv: number;
  paymentVolume: number;
  commission: number;
  orders: number;
  newUsers: number;
  newStoreOwners: number;
  storesApproved: number;
  productsListed: number;
};
type Kpi = { value: number; previous: number | null } | null;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 366;

/**
 * Definitions (kept in one place so the numbers always mean the same thing):
 *  - GMV: total of orders placed in the period, excluding CANCELLED. It is what
 *    customers ordered, NOT Corisio's revenue.
 *  - Successful payment volume: payments the provider confirmed (SUCCESS). Also
 *    NOT Corisio's revenue.
 *  - Platform commission: the commission SNAPSHOT stored on each order when it
 *    was placed, excluding CANCELLED/REFUNDED/RETURNED orders. Orders without a
 *    snapshot contribute nothing; if no order has one the KPI is null ("not
 *    available yet") instead of a misleading 0.
 *  - A KPI the backend can't compute yet is null, never 0.
 * Days are Africa/Lagos calendar days.
 */
@Injectable()
export class SAOverviewService {
  constructor(private db: DatabaseService) {}

  // ─── Date ranges ─────────────────────────────────────────

  resolveRange(q: SAOverviewQueryDto, now = new Date()): { period: Range; comparison: Range } {
    const todayStart = startOfLagosDay(now);
    let from: Date;
    let to: Date = now;

    switch (q.period) {
      case "today": from = todayStart; break;
      case "7d": from = addDays(todayStart, -6); break;
      case "30d": from = addDays(todayStart, -29); break;
      case "90d": from = addDays(todayStart, -89); break;
      case "year": {
        const y = new Date(now.getTime() + DAY_MS / 24).getUTCFullYear();
        from = new Date(`${y}-01-01T00:00:00+01:00`);
        break;
      }
      case "custom": {
        if (!q.from || !q.to) throw new BadRequestException("A custom range needs both 'from' and 'to'");
        from = new Date(`${q.from.slice(0, 10)}T00:00:00+01:00`);
        to = endOfLagosDay(new Date(`${q.to.slice(0, 10)}T12:00:00+01:00`));
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new BadRequestException("Invalid date");
        if (from > to) throw new BadRequestException("'from' must be on or before 'to'");
        if (to.getTime() - from.getTime() > MAX_DAYS * DAY_MS) {
          throw new BadRequestException(`A range can span at most ${MAX_DAYS} days`);
        }
        break;
      }
    }

    // Comparison = the window of the same length right before this one.
    const length = to.getTime() - from.getTime();
    const prevTo = new Date(from.getTime() - 1);
    const prevFrom = new Date(prevTo.getTime() - length);
    return { period: { from, to }, comparison: { from: prevFrom, to: prevTo } };
  }

  // ─── Daily series for one range ──────────────────────────

  private async series({ from, to }: Range): Promise<Day[]> {
    // Prisma stores DateTime as UTC "timestamp without time zone": first tag the value as UTC,
    // then express it as Lagos wall-clock time, so each event lands on its Lagos calendar day.
    const key = (col: Prisma.Sql) =>
      Prisma.sql`to_char((((${col}) AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD')`;

    const [orders, payments, users, owners, stores, products] = await Promise.all([
      this.db.$queryRaw<{ d: string; orders: number; gmv: number; commission: number }[]>`
        SELECT ${key(Prisma.sql`"placedAt"`)} AS d,
               COUNT(*)::int AS orders,
               COALESCE(SUM("total") FILTER (WHERE "status" <> 'CANCELLED'), 0)::float8 AS gmv,
               COALESCE(SUM("commissionAmount") FILTER (WHERE "status" NOT IN ('CANCELLED','REFUNDED','RETURNED')), 0)::float8 AS commission
        FROM "Order" WHERE "placedAt" >= ${from} AND "placedAt" <= ${to} GROUP BY 1`,
      this.db.$queryRaw<{ d: string; amount: number }[]>`
        SELECT ${key(Prisma.sql`COALESCE("paidAt","updatedAt")`)} AS d, COALESCE(SUM("amount"),0)::float8 AS amount
        FROM "Payment" WHERE "status" = 'SUCCESS' AND COALESCE("paidAt","updatedAt") >= ${from} AND COALESCE("paidAt","updatedAt") <= ${to} GROUP BY 1`,
      this.db.$queryRaw<{ d: string; n: number }[]>`
        SELECT ${key(Prisma.sql`"createdAt"`)} AS d, COUNT(*)::int AS n
        FROM "User" WHERE "role" = 'CUSTOMER' AND "createdAt" >= ${from} AND "createdAt" <= ${to} GROUP BY 1`,
      this.db.$queryRaw<{ d: string; n: number }[]>`
        SELECT ${key(Prisma.sql`"createdAt"`)} AS d, COUNT(*)::int AS n
        FROM "StoreMember" WHERE "role" = 'OWNER' AND "createdAt" >= ${from} AND "createdAt" <= ${to} GROUP BY 1`,
      this.db.$queryRaw<{ d: string; n: number }[]>`
        SELECT ${key(Prisma.sql`"statusChangedAt"`)} AS d, COUNT(*)::int AS n
        FROM "Store" WHERE "status" = 'ACTIVE' AND "statusChangedAt" >= ${from} AND "statusChangedAt" <= ${to} GROUP BY 1`,
      this.db.$queryRaw<{ d: string; n: number }[]>`
        SELECT ${key(Prisma.sql`"createdAt"`)} AS d, COUNT(*)::int AS n
        FROM "Product" WHERE "status" = 'ACTIVE' AND "createdAt" >= ${from} AND "createdAt" <= ${to} GROUP BY 1`,
    ]);

    const byDay = new Map<string, Day>();
    const first = startOfLagosDay(from);
    for (let t = first.getTime(); t <= to.getTime(); t += DAY_MS) {
      const date = lagosDateKey(new Date(t));
      byDay.set(date, {
        date, gmv: 0, paymentVolume: 0, commission: 0, orders: 0,
        newUsers: 0, newStoreOwners: 0, storesApproved: 0, productsListed: 0,
      });
    }
    const put = (d: string, f: (x: Day) => void) => {
      const day = byDay.get(d);
      if (day) f(day);
    };
    orders.forEach((r) => put(r.d, (x) => { x.orders = r.orders; x.gmv = r.gmv; x.commission = r.commission; }));
    payments.forEach((r) => put(r.d, (x) => { x.paymentVolume = r.amount; }));
    users.forEach((r) => put(r.d, (x) => { x.newUsers = r.n; }));
    owners.forEach((r) => put(r.d, (x) => { x.newStoreOwners = r.n; }));
    stores.forEach((r) => put(r.d, (x) => { x.storesApproved = r.n; }));
    products.forEach((r) => put(r.d, (x) => { x.productsListed = r.n; }));
    return [...byDay.values()];
  }

  // ─── Overview ────────────────────────────────────────────

  /** `role` decides what the viewer may see: money needs payments.view, the feed needs audit.view. */
  async get(q: SAOverviewQueryDto, role: string) {
    const { period, comparison } = this.resolveRange(q);
    const canSeeMoney = roleHasPermission(role, PERMISSIONS.paymentsView);
    const canSeeAudit = roleHasPermission(role, PERMISSIONS.auditView);

    const canSeePayouts = roleHasPermission(role, PERMISSIONS.payoutsView);
    const failedSince = addDays(new Date(), -7);
    const [cur, prev, totalNow, totalPrev, ownersNow, ownersPrev, snap, live, queues, recent] = await Promise.all([
      this.series(period),
      this.series(comparison),
      this.db.user.count({ where: { role: "CUSTOMER", createdAt: { lte: period.to } } }),
      this.db.user.count({ where: { role: "CUSTOMER", createdAt: { lte: comparison.to } } }),
      this.db.storeMember.count({ where: { role: "OWNER", createdAt: { lte: period.to } } }),
      this.db.storeMember.count({ where: { role: "OWNER", createdAt: { lte: comparison.to } } }),
      this.db.order.count({ where: { commissionAmount: { not: null } } }),
      Promise.all([
        this.db.store.count({ where: { status: "ACTIVE" } }),
        this.db.product.count({ where: { status: "ACTIVE" } }),
        this.db.order.count({ where: { status: "PENDING" } }),
        this.db.store.count({ where: { status: "PENDING" } }),
      ]),
      Promise.all([
        this.db.product.count({ where: { status: "PENDING_REVIEW" } }),
        this.db.payment.count({ where: { status: "FAILED", createdAt: { gte: failedSince } } }),
        canSeePayouts ? this.db.payout.count({ where: { status: "REQUESTED" } }) : Promise.resolve(null),
      ]),
      canSeeAudit
        ? this.db.auditLog.findMany({
            orderBy: { createdAt: "desc" },
            take: 10,
            include: { actor: { select: { name: true } } },
          })
        : Promise.resolve([]),
    ]);

    const sum = (days: Day[], f: (d: Day) => number) => days.reduce((a, d) => a + f(d), 0);
    const flow = (f: (d: Day) => number): Kpi => ({ value: sum(cur, f), previous: sum(prev, f) });
    const money = (f: (d: Day) => number): Kpi => (canSeeMoney ? flow(f) : null);
    const [activeStores, listedProducts, pendingOrders, pendingStores] = live;
    const [productsAwaiting, failedPayments, pendingPayouts] = queues;

    return {
      period: { from: lagosDateKey(period.from), to: lagosDateKey(period.to) },
      comparison: { from: lagosDateKey(comparison.from), to: lagosDateKey(comparison.to) },
      kpis: {
        totalUsers: { value: totalNow, previous: totalPrev },
        totalStoreOwners: { value: ownersNow, previous: ownersPrev },
        // Point-in-time counts have no history to compare against.
        activeStores: { value: activeStores, previous: null },
        listedProducts: { value: listedProducts, previous: null },
        totalOrders: flow((d) => d.orders),
        gmv: money((d) => d.gmv),
        successfulPaymentVolume: money((d) => d.paymentVolume),
        platformCommission: snap > 0 ? money((d) => d.commission) : null,
        pendingOrders: { value: pendingOrders, previous: null },
        pendingStoreApplications: { value: pendingStores, previous: null },
        pendingPayouts: pendingPayouts === null ? null : { value: pendingPayouts, previous: null },
        openTickets: null, // Phase 2: support module
      },
      trend: cur.map((d) => (canSeeMoney ? d : { ...d, gmv: 0, paymentVolume: 0, commission: 0 })),
      queues: {
        pendingStoreApprovals: pendingStores,
        productsAwaitingModeration: productsAwaiting,
        failedPayments,
        pendingPayouts,
        refundRequests: null,
        openDisputes: null,
        priorityTickets: null,
      },
      recentActivity: recent.map((l) => ({
        id: l.id,
        type: l.action,
        description: describe(l.action, l.entityType, l.reason),
        actor: l.actor?.name ?? "system",
        createdAt: l.createdAt.toISOString(),
        href: l.entityType === "User" && l.entityId && l.action.startsWith("user.") ? `/super-admin/users/${l.entityId}` : null,
      })),
    };
  }
}

function describe(action: string, entityType: string, reason: string | null) {
  const verb = action.split(".")[1]?.replace(/_/g, " ") ?? action;
  const base = `${entityType} ${verb}`;
  return reason ? `${base}: ${reason}` : base;
}
