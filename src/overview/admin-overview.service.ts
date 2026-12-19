import { Injectable } from "@nestjs/common";
import { OrderStatus } from "../generated/prisma/client.js";
import { AdminOrderPeriod } from "../orders/dto/list-admin-orders.dto.js";
import { GetTopProductsDto } from "./dto/get-top-products.dto.js";
import {
  currentWeekRange,
  periodRange,
  previousWeekRange,
  toDateKey,
} from "../common/utils/period.util.js";
import { DatabaseService } from "../database/database.service.js";
import { Prisma } from "../generated/prisma/client.js";

/** Multiplier for "running low" band — anything below this is running low. */
const RUNNING_LOW_MULTIPLIER = 2;

/** Days covered by the sales trend chart. */
const SALES_TREND_DAYS = 30;

@Injectable()
export class AdminOverviewService {
  constructor(private db: DatabaseService) {}

  // ─── GET /admin/overview ────────────────────────────────────

  async summary(
    storeId: string,
    period: AdminOrderPeriod = "this_month" as AdminOrderPeriod,
  ) {
    const week = currentWeekRange();
    const lastWeek = previousWeekRange();
    const thisMonth = periodRange("this_month" as AdminOrderPeriod);
    const lastMonth = periodRange("last_month" as AdminOrderPeriod);

    const [
      weekDays,
      weekTotal,
      lastWeekTotal,
      completedOrdersThis,
      completedOrdersLast,
      totalSalesThis,
      totalSalesLast,
      activeCustomersThis,
      activeCustomersLast,
      inventoryStats,
      attention,
      salesTrend,
      ordersByStatus,
    ] = await Promise.all([
      this.weekBarData(storeId, week.start),
      this.db.order.count({
        where: {
          storeId,
          placedAt: { gte: week.start, lte: week.end },
        },
      }),
      this.db.order.count({
        where: {
          storeId,
          placedAt: { gte: lastWeek.start, lte: lastWeek.end },
        },
      }),

      this.db.order.count({
        where: { storeId, status: "DELIVERED", placedAt: thisMonth },
      }),
      this.db.order.count({
        where: { storeId, status: "DELIVERED", placedAt: lastMonth },
      }),

      this.db.order.aggregate({
        where: { storeId, status: "DELIVERED", placedAt: thisMonth },
        _sum: { total: true },
      }),
      this.db.order.aggregate({
        where: { storeId, status: "DELIVERED", placedAt: lastMonth },
        _sum: { total: true },
      }),

      // Active customers = placed an order in this store in the last 90 days
      this.db.order.findMany({
        where: {
          storeId,
          placedAt: { gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) },
        },
        select: { userId: true },
        distinct: ["userId"],
      }).then((rows) => rows.length),
      // Historical comparison not available — return 0.
      Promise.resolve(0),

      this.inventoryCard(storeId),
      this.attentionList(storeId),
      this.getSalesTrend(storeId, this.periodToDays(period)),
      this.getOrdersByStatus(storeId),
    ]);

    return {
      week: {
        total: weekTotal,
        lastWeekTotal,
        rangeStart: toDateKey(week.start),
        rangeEnd: toDateKey(week.end),
        days: weekDays,
      },

      stats: {
        completedOrders: pctChange(completedOrdersThis, completedOrdersLast),
        totalSales: pctChange(
          Number(totalSalesThis._sum.total ?? 0),
          Number(totalSalesLast._sum.total ?? 0),
        ),
        activeCustomers: {
          value: activeCustomersThis,
          change: activeCustomersThis - activeCustomersLast,
        },
      },

      modules: {
        inventory: inventoryStats,
      },

      salesTrend,
      ordersByStatus,
      attention,
    };
  }

  // ─── Week bar chart (Mon–Sun) ───────────────────────────────

  private async weekBarData(storeId: string, monday: Date) {
    const dates: Date[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      dates.push(d);
    }

    const end = new Date(dates[6]);
    end.setHours(23, 59, 59, 999);

    const counts = await this.db.order.groupBy({
      by: ["placedAt"],
      _count: { _all: true },
      where: {
        storeId,
        placedAt: { gte: dates[0], lte: end },
      },
    });

    const byDay = new Map<string, number>();
    for (const c of counts) {
      const key = toDateKey(c.placedAt);
      byDay.set(key, (byDay.get(key) ?? 0) + c._count._all);
    }

    return dates.map((d) => {
      const key = toDateKey(d);
      return { date: key, orders: byDay.get(key) ?? 0 };
    });
  }

  // ─── Inventory card ─────────────────────────────────────────

  private async inventoryCard(storeId: string) {
    const products = await this.db.product.findMany({
      where: { storeId, status: "ACTIVE" },
      select: { id: true, stock: true, reorderLevel: true },
    });

    let outOfStock = 0;
    let lowStock = 0;
    let runningLow = 0;

    for (const p of products) {
      if (p.stock <= 0) outOfStock++;
      else if (p.stock <= p.reorderLevel) lowStock++;
      else if (p.stock <= p.reorderLevel * RUNNING_LOW_MULTIPLIER) runningLow++;
    }

    return {
      lowStock,
      outOfStock,
      runningLow,
      immediateAttention: outOfStock + lowStock,
    };
  }

  // ─── Needs your attention (orders only) ─────────────────────

  private async attentionList(storeId: string, limit = 10) {
    const rows = await this.db.order.findMany({
      where: {
        storeId,
        OR: [
          { status: "PENDING" },
          { status: "PROCESSING" },
          { payments: { some: { status: "FAILED" } } },
        ],
      },
      include: {
        user: { select: { id: true, name: true, image: true, email: true } },
        payments: { select: { status: true } },
      },
      orderBy: { placedAt: "desc" },
      take: limit * 2,
    });

    const items = rows.map((o) => {
      const hasFailedPayment = o.payments.some((p) => p.status === "FAILED");
      const status: "PAYMENT_ISSUE" | "PENDING" | "PROCESSING" = hasFailedPayment
        ? "PAYMENT_ISSUE"
        : o.status === "PENDING"
          ? "PENDING"
          : "PROCESSING";

      return {
        id: o.id,
        reference: `#${o.orderNumber}`,
        customer: {
          id: o.user.id,
          fullName: o.user.name,
          avatar: o.user.image ?? null,
          email: o.user.email,
        },
        kind: "SHOP" as const,
        amount: Number(o.total),
        status,
        createdAt: o.placedAt.toISOString(),
        _sortKey: hasFailedPayment ? 0 : o.status === "PENDING" ? 1 : 2,
      };
    });

    items.sort((a, b) => {
      if (a._sortKey !== b._sortKey) return a._sortKey - b._sortKey;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    return items.slice(0, limit).map(({ _sortKey, ...rest }) => rest);
  }

  // ─── Sales trend (last N days, zero-filled) ─────────────────

  private async getSalesTrend(storeId: string, days: number) {
    const rows = await this.db.$queryRaw<
      Array<{ date: Date; sales: number; orders: number }>
    >(Prisma.sql`
      WITH bounds AS (
        SELECT
          date_trunc('day', now() - (${days - 1}::int || ' days')::interval) AS start_day,
          date_trunc('day', now()) AS end_day
      ),
      series AS (
        SELECT generate_series(
          (SELECT start_day FROM bounds),
          (SELECT end_day FROM bounds),
          interval '1 day'
        ) AS day
      )
      SELECT
        series.day::date AS date,
        COALESCE(SUM(
          CASE WHEN p.status = 'SUCCESS' THEN o.total ELSE 0 END
        ), 0)::float AS sales,
        COUNT(DISTINCT o.id)::int AS orders
      FROM series
      LEFT JOIN "Order" o
        ON o."storeId" = ${storeId}
       AND o."placedAt" >= series.day
       AND o."placedAt" <  series.day + interval '1 day'
      LEFT JOIN "Payment" p
        ON p."orderId" = o.id
       AND p."storeId" = ${storeId}
      GROUP BY series.day
      ORDER BY series.day ASC
    `);

    return rows.map((r) => ({
      date: r.date.toISOString().slice(0, 10),
      sales: Number(r.sales),
      orders: Number(r.orders),
    }));
  }

  // ─── Orders by status (zero-filled) ─────────────────────────

  private async getOrdersByStatus(storeId: string) {
    const rows = await this.db.order.groupBy({
      by: ["status"],
      where: { storeId },
      _count: { _all: true },
    });

    const counts = new Map<OrderStatus, number>();
    for (const r of rows) {
      counts.set(r.status, r._count._all);
    }

    const all = Object.values(OrderStatus) as OrderStatus[];
    return all.map((status) => ({
      status,
      count: counts.get(status) ?? 0,
    }));
  }

  // ─── GET /admin/overview/top-products ───────────────────────

  async topProducts(storeId: string, dto: GetTopProductsDto) {
    const limit = dto.limit ?? 4;
    const range = periodRange(dto.period);

    const grouped = await this.db.orderItem.groupBy({
      by: ["productId"],
      _sum: { quantity: true },
      where: {
        order: {
          storeId,                                   // ← tenant filter
          ...(range.gte ? { placedAt: { gte: range.gte, lte: range.lte } } : {}),
        },
      },
      orderBy: { _sum: { quantity: "desc" } },
      take: limit,
    });

    if (grouped.length === 0) {
      const fallback = await this.db.product.findMany({
        where: { storeId, status: "ACTIVE" },
        orderBy: { createdAt: "desc" },
        take: limit,
      });
      return {
        items: fallback.map((p) => ({
          id: p.id,
          name: p.name,
          sku: p.sku,
          image: p.images?.[0],
          totalOrders: 0,
          periodOrders: 0,
          price: Number(p.unitPrice),
        })),
      };
    }

    const productIds = grouped.map((g) => g.productId);

    const [products, allTimeSums] = await Promise.all([
      this.db.product.findMany({
        where: { id: { in: productIds }, storeId },  // ← tenant filter
        select: {
          id: true,
          name: true,
          sku: true,
          images: true,
          unitPrice: true,
        },
      }),
      this.db.orderItem.groupBy({
        by: ["productId"],
        _sum: { quantity: true },
        where: {
          productId: { in: productIds },
          order: { storeId },                        // ← tenant filter
        },
      }),
    ]);

    const productById = new Map(products.map((p) => [p.id, p]));
    const allTimeById = new Map(
      allTimeSums.map((a) => [a.productId, a._sum.quantity ?? 0]),
    );

    const items = grouped
      .map((g) => {
        const p = productById.get(g.productId);
        if (!p) return null;
        return {
          id: p.id,
          name: p.name,
          sku: p.sku,
          image: p.images?.[0],
          totalOrders: allTimeById.get(p.id) ?? 0,
          periodOrders: g._sum.quantity ?? 0,
          price: Number(p.unitPrice),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return { items };
  }

  // ─── Period helper ──────────────────────────────────────────

  private periodToDays(period: AdminOrderPeriod): number {
    switch (period) {
      case "today":
        return 1;
      case "this_week":
        return 7;
      case "this_month":
        return 30;
      case "last_month":
        return 30;
      case "this_year":
        return 365;
      case "all_time":
      default:
        return SALES_TREND_DAYS;
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────

function pctChange(current: number, previous: number) {
  if (previous === 0) {
    return { value: current, changePercent: current > 0 ? 100 : 0 };
  }
  const pct = ((current - previous) / previous) * 100;
  return { value: current, changePercent: Math.round(pct * 10) / 10 };
}