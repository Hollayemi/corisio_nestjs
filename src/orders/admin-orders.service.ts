// src/admin-orders/admin-orders.service.ts
import { LedgerService } from "../finance/ledger.service.js";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, OrderStatus } from "../generated/prisma/client.js";
import { AdminOrderPeriod, ListAdminOrdersDto } from "./dto/list-admin-orders.dto.js";
import { CancelAdminOrderDto } from "./dto/cancel-admin-order.dto.js";
import {
  allowedNextStatuses,
  canCancel,
  serializeOrderDetail,
  serializeOrderSummary,
} from "./admin-orders.serializer.js";
import { OrderAlertsService } from "../order-alerts/order-alerts.service.js";
import { DatabaseService } from "../database/database.service.js";
import { GetAdminOrderStatsDto } from "./dto/get-admin-order-stats.dto.js";
import { UpdateAdminOrderStatusDto } from "./dto/update-admin-order-status.dto.js";
import { advanceTimeline, readTimeline } from "./order-timeline.js";
import { cancelLockedOrder, completeLockedOrder, isPaid, lockOrder } from "./order-lifecycle.js";

const MAX_CODE_ATTEMPTS = 5;

@Injectable()
export class AdminOrdersService {
  private readonly logger = new Logger(AdminOrdersService.name);

  constructor(
    private db: DatabaseService,
    private ledger: LedgerService,
    private alerts: OrderAlertsService,
  ) {}

  private periodRange(period?: AdminOrderPeriod) {
    // ...unchanged...
    const now = new Date();
    const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const startOfWeek = (d: Date) => {
      const day = d.getDay();
      const diff = (day + 6) % 7;
      const x = startOfDay(d);
      x.setDate(x.getDate() - diff);
      return x;
    };
    const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
    const startOfYear = (d: Date) => new Date(d.getFullYear(), 0, 1);

    switch (period) {
      case "today": return { gte: startOfDay(now) };
      case "this_week": return { gte: startOfWeek(now) };
      case "this_month": return { gte: startOfMonth(now) };
      case "last_month": {
        const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const last = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
        return { gte: first, lte: last };
      }
      case "this_year": return { gte: startOfYear(now) };
      case "all_time":
      default: return {};
    }
  }

  // ─── Stats — scoped to one store ───

  async stats(storeId: string, dto: GetAdminOrderStatsDto) {
    const range = this.periodRange(dto.period);
    const baseWhere: Prisma.OrderWhereInput = {
      storeId,                                          // ← tenant filter
      ...(dto.type ? { type: dto.type } : {}),
      ...(range.gte || range.lte ? { placedAt: range } : {}),
    };

    const [total, pending, processing, outForDelivery, completed, tabGroups] =
      await Promise.all([
        this.db.order.count({ where: baseWhere }),
        this.db.order.count({ where: { ...baseWhere, status: "PENDING" } }),
        this.db.order.count({ where: { ...baseWhere, status: "PROCESSING" } }),
        this.db.order.count({ where: { ...baseWhere, status: "OUT_FOR_DELIVERY" } }),
        this.db.order.count({ where: { ...baseWhere, status: "DELIVERED" } }),
        this.db.order.groupBy({
          by: ["type"],
          where: {
            storeId,                                    // ← tenant filter
            status: { in: ["PENDING", "PROCESSING"] },
          },
          _count: { _all: true },
        }),
      ]);

    const tabCounts = { shop: 0, meat_box: 0, freezer_planner: 0 };
    for (const g of tabGroups) {
      const key = g.type.toLowerCase() as keyof typeof tabCounts;
      tabCounts[key] = g._count._all;
    }

    return {
      totalOrders: { value: total, changePercent: 0 },
      pendingOrders: { value: pending, changePercent: 0 },
      processing: { value: processing, changePercent: 0 },
      outForDelivery: { value: outForDelivery, changePercent: 0 },
      completed: { value: completed, changePercent: 0 },
      tabCounts,
    };
  }

  // ─── List — scoped to one store ───

  async list(storeId: string, dto: ListAdminOrdersDto) {
    const page = dto.page ?? 1;
    const perPage = dto.perPage ?? 20;
    const skip = (page - 1) * perPage;
    const range = this.periodRange(dto.period);

    const where: Prisma.OrderWhereInput = {
      storeId,                                          // ← tenant filter
      ...(dto.type ? { type: dto.type } : {}),
      ...(dto.status ? { status: dto.status } : {}),
      ...(range.gte || range.lte ? { placedAt: range } : {}),
      ...(dto.paymentStatus
        ? { payments: { some: { status: dto.paymentStatus } } }
        : {}),
      ...(dto.search
        ? {
            OR: [
              { orderNumber: { contains: dto.search, mode: "insensitive" } },
              { user: { name: { contains: dto.search, mode: "insensitive" } } },
            ],
          }
        : {}),
    };

    const [total, rows] = await this.db.$transaction([
      this.db.order.count({ where }),
      this.db.order.findMany({
        where,
        include: {
          user: { select: { id: true, name: true, image: true } },
          items: true,
          payments: true,
        },
        orderBy: { placedAt: "desc" },
        skip,
        take: perPage,
      }),
    ]);

    return {
      items: rows.map(serializeOrderSummary),
      total,
      totalPages: Math.max(1, Math.ceil(total / perPage)),
      page,
    };
  }

  // ─── Detail — must belong to the store ───

  async findOne(storeId: string, id: string) {
    const order = await this.db.order.findFirst({
      where: { id, storeId },                           // ← tenant filter
      include: {
        user: true,
        items: { include: { product: { select: { sku: true } } } },
        payments: true,
        address: true,
      },
    });
    if (!order) throw new NotFoundException("Order not found");
    return serializeOrderDetail(order);
  }

  // ─── Update status — scoped + audit logged with storeId ───

  async updateStatus(storeId: string, id: string, dto: UpdateAdminOrderStatusDto, actorId: string) {
    const found = await this.db.order.findFirst({ where: { id, storeId }, select: { id: true } });
    if (!found) throw new NotFoundException("Order not found");

    if (dto.status === "CANCELLED") {
      throw new BadRequestException("Use the cancel endpoint to cancel an order");
    }

    const pickupType = await this.db.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      const paid = isPaid(order);
      if (dto.status === "DELIVERED" && order.pickerEmail) {
        throw new BadRequestException("Enter the picker's pickup code to complete this order");
      }
      const allowed = allowedNextStatuses(order.status, { paid, deliveryType: order.deliveryType });
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException(
          !paid
            ? "This order hasn't been paid for yet"
            : order.deliveryType === "DELIVERY" && dto.status !== "PROCESSING"
              ? "Big Energy Logistics handles this delivery from here"
              : `Cannot move order from ${order.status} to ${dto.status}`,
        );
      }

      // Collection (pickup) completes here. Delivery orders complete on the dispatch side.
      // (Refunds of delivered orders must call LedgerService.reverseOrder once returns can be
      // processed: today nothing moves a delivered order to RETURNED/REFUNDED.)
      if (dto.status === "DELIVERED") {
        await completeLockedOrder(tx, this.ledger, order, dto.note);
      } else {
        const newTimeline = advanceTimeline(readTimeline(order.timeline), dto.status, { note: dto.note });
        await tx.order.update({
          where: { id },
          data: { status: dto.status, timeline: newTimeline as unknown as Prisma.InputJsonValue },
        });
      }

      await tx.auditLog.create({
        data: {
          storeId,                                      // ← tenant FK
          actorId,
          action: "order.status_update",
          entityType: "Order",
          entityId: id,
          after: { status: dto.status, note: dto.note } as Prisma.InputJsonValue,
        },
      });
      return order.deliveryType === "PICKUP";
    });

    if (pickupType && dto.status === "OUT_FOR_DELIVERY") void this.alerts.readyForPickup(id);
    if (!pickupType && dto.status === "PROCESSING") void this.alerts.packed(id);
    return this.findOne(storeId, id);
  }

  // ─── Collect with the picker's one-time code ───

  async verifyPickup(storeId: string, id: string, code: string, actorId: string) {
    const found = await this.db.order.findFirst({ where: { id, storeId }, select: { id: true } });
    if (!found) throw new NotFoundException("Order not found");

    // A wrong code is returned, not thrown, so the attempt count is committed.
    const result = await this.db.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      if (order.deliveryType !== "PICKUP" || !order.pickerEmail) {
        throw new BadRequestException("This order has no picker");
      }
      if (order.pickupCodeUsedAt) throw new BadRequestException("This pickup code has already been used");
      if (!isPaid(order) || !["PROCESSING", "OUT_FOR_DELIVERY"].includes(order.status)) {
        throw new BadRequestException("This order isn't ready to be collected. Mark it as processing first.");
      }
      if (order.pickupCodeAttempts >= MAX_CODE_ATTEMPTS) return { ok: false as const, left: 0, justLocked: false };

      if (order.pickupCode !== code) {
        const { pickupCodeAttempts } = await tx.order.update({
          where: { id },
          data: { pickupCodeAttempts: { increment: 1 } },
        });
        const left = MAX_CODE_ATTEMPTS - pickupCodeAttempts;
        return { ok: false as const, left, justLocked: left === 0 };
      }

      await tx.order.update({ where: { id }, data: { pickupCodeUsedAt: new Date() } });
      await completeLockedOrder(tx, this.ledger, order, `Collected by ${order.pickerName}`);
      await tx.auditLog.create({
        data: { storeId, actorId, action: "order.pickup_verified", entityType: "Order", entityId: id },
      });
      return { ok: true as const };
    });

    if (!result.ok) {
      if (result.justLocked) void this.alerts.codeLocked(id);
      throw new BadRequestException(
        result.left > 0
          ? `Wrong pickup code. ${result.left} ${result.left === 1 ? "try" : "tries"} left.`
          : "Too many wrong codes. Ask the customer to send a new code.",
      );
    }
    void this.alerts.collected(id);
    return this.findOne(storeId, id);
  }

  // ─── Cancel — scoped + audit logged with storeId ───

  async cancel(storeId: string, id: string, dto: CancelAdminOrderDto, actorId: string) {
    const found = await this.db.order.findFirst({ where: { id, storeId }, select: { id: true } });
    if (!found) throw new NotFoundException("Order not found");

    await this.db.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      if (!canCancel(order.status, order.deliveryType, isPaid(order))) {
        throw new BadRequestException(`Order in ${order.status} cannot be cancelled`);
      }
      await cancelLockedOrder(tx, order, dto.reason);

      await tx.auditLog.create({
        data: {
          storeId,                                      // ← tenant FK
          actorId,
          action: "order.cancelled",
          entityType: "Order",
          entityId: id,
          after: { reason: dto.reason } as Prisma.InputJsonValue,
        },
      });
    });

    void this.alerts.cancelled(id);
    return this.findOne(storeId, id);
  }
}