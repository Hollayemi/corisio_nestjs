import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import * as bcrypt from "bcrypt";
import { timingSafeEqual } from "crypto";
import { DatabaseService } from "../database/database.service.js";
import { LedgerService } from "../finance/ledger.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { Role } from "../generated/prisma/enums.js";
import { completeLockedOrder, lockOrder, type LockedOrder } from "../orders/order-lifecycle.js";
import { advanceTimeline, readTimeline } from "../orders/order-timeline.js";
import type { CreateStaffDto, ListDispatchDto, DispatchView } from "./dispatch.dto.js";

export const MAX_CODE_ATTEMPTS = 5;

/** Delivery is paid for up front, so only paid delivery orders ever reach dispatch. */
const DELIVERABLE: Prisma.OrderWhereInput = { deliveryType: "DELIVERY", paidAt: { not: null } };

const VIEWS: Record<DispatchView, Prisma.OrderWhereInput> = {
  to_assign: { status: { in: ["PENDING", "PROCESSING"] }, riderId: null },
  assigned: { status: { in: ["PENDING", "PROCESSING"] }, riderId: { not: null } },
  out: { status: "OUT_FOR_DELIVERY" },
  delivered: { status: "DELIVERED", riderId: { not: null } },
};

const INCLUDE = {
  store: { select: { name: true, phone: true, location: { select: { address: true, region: true, latitude: true, longitude: true } } } },
  address: { select: { latitude: true, longitude: true } },
  items: { select: { productName: true, variantLabel: true, quantity: true } },
  rider: { select: { id: true, user: { select: { name: true, phone: true } } } },
} satisfies Prisma.OrderInclude;

/** Only what's needed to move a parcel: no prices, no email, and never the delivery code. */
const view = (o: Prisma.OrderGetPayload<{ include: typeof INCLUDE }>) => ({
  id: o.id,
  orderNumber: o.orderNumber,
  status: o.status.toLowerCase(),
  readyForPickup: o.status === "PROCESSING",
  placedAt: o.placedAt.toISOString(),
  pickedUpAt: o.pickedUpAt?.toISOString() ?? null,
  deliveredAt: o.deliveredAt?.toISOString() ?? null,
  store: {
    name: o.store.name,
    phone: o.store.phone,
    address: o.store.location ? `${o.store.location.address}, ${o.store.location.region}` : null,
    latitude: o.store.location?.latitude ?? null,
    longitude: o.store.location?.longitude ?? null,
  },
  receiver: {
    name: o.receiverName,
    phone: o.receiverPhone,
    address: o.deliveryAddress,
    latitude: o.address?.latitude ?? null,
    longitude: o.address?.longitude ?? null,
  },
  items: o.items.map((i) => ({
    name: i.variantLabel ? `${i.productName} (${i.variantLabel})` : i.productName,
    quantity: i.quantity,
  })),
  rider: o.rider ? { id: o.rider.id, name: o.rider.user.name, phone: o.rider.user.phone } : null,
  failureReason: o.deliveryFailureReason,
  codeLocked: o.deliveryCodeAttempts >= MAX_CODE_ATTEMPTS,
});

type Actor = { id: string; role: string };

@Injectable()
export class DispatchService {
  constructor(
    private db: DatabaseService,
    private ledger: LedgerService,
  ) {}

  // ─── Reading ─────────────────────────────────────────────

  async board(q: ListDispatchDto) {
    const s = q.search?.trim();
    const current = q.view ?? "to_assign";
    const rows = await this.db.order.findMany({
      where: {
        AND: [
          DELIVERABLE,
          VIEWS[current],
          s
            ? {
                OR: [
                  { orderNumber: { contains: s, mode: "insensitive" } },
                  { receiverName: { contains: s, mode: "insensitive" } },
                  { receiverPhone: { contains: s } },
                  { store: { name: { contains: s, mode: "insensitive" } } },
                ],
              }
            : {},
        ],
      },
      include: INCLUDE,
      // Oldest waiting first; finished ones newest first.
      orderBy: current === "delivered" ? { deliveredAt: "desc" } : { paidAt: "asc" },
      take: 100,
    });
    const counts = Object.fromEntries(
      await Promise.all(
        (Object.keys(VIEWS) as DispatchView[]).map(async (k) => [
          k,
          await this.db.order.count({ where: { AND: [DELIVERABLE, VIEWS[k]] } }),
        ]),
      ),
    ) as Record<DispatchView, number>;
    return { orders: rows.map(view), counts };
  }

  async riderOrders(userId: string) {
    const rider = await this.riderFor(userId);
    const rows = await this.db.order.findMany({
      where: { AND: [DELIVERABLE, { riderId: rider.id, status: { in: ["PENDING", "PROCESSING", "OUT_FOR_DELIVERY"] } }] },
      include: INCLUDE,
      orderBy: { assignedAt: "asc" },
    });
    return rows.map(view);
  }

  private async one(orderId: string) {
    return view(await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: INCLUDE }));
  }

  private async riderFor(userId: string) {
    const rider = await this.db.rider.findUnique({ where: { userId } });
    if (!rider?.isActive) throw new ForbiddenException("Your rider account isn't active");
    return rider;
  }

  // ─── Moving an order ─────────────────────────────────────

  /**
   * Runs one step on a locked, paid delivery order and logs who did it.
   * When a rider acts, the order must be their own.
   */
  private async step(
    orderId: string,
    actor: Actor,
    action: string,
    run: (tx: Prisma.TransactionClient, order: LockedOrder) => Promise<Prisma.InputJsonObject | void>,
  ) {
    const riderId = actor.role === Role.RIDER ? (await this.riderFor(actor.id)).id : null;
    const exists = await this.db.order.findFirst({
      where: { AND: [DELIVERABLE, { id: orderId }, riderId ? { riderId } : {}] },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException("Delivery not found");

    await this.db.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (riderId && order.riderId !== riderId) throw new NotFoundException("Delivery not found");
      const after = await run(tx, order);
      await tx.auditLog.create({
        data: {
          storeId: order.storeId,
          actorId: actor.id,
          action: `dispatch.${action}`,
          entityType: "Order",
          entityId: orderId,
          after: after || undefined,
        },
      });
    });
    return this.one(orderId);
  }

  assign(orderId: string, riderId: string, actor: Actor) {
    return this.step(orderId, actor, "assign", async (tx, order) => {
      if (order.status !== "PENDING" && order.status !== "PROCESSING") {
        throw new ConflictException("A rider can only be assigned before pickup");
      }
      const rider = await tx.rider.findUnique({ where: { id: riderId } });
      if (!rider?.isActive) throw new BadRequestException("That rider isn't active");
      await tx.order.update({ where: { id: orderId }, data: { riderId, assignedAt: new Date() } });
      return { riderId };
    });
  }

  unassign(orderId: string, actor: Actor) {
    return this.step(orderId, actor, "unassign", async (tx, order) => {
      if (order.status !== "PENDING" && order.status !== "PROCESSING") {
        throw new ConflictException("The order has already been picked up");
      }
      await tx.order.update({ where: { id: orderId }, data: { riderId: null, assignedAt: null } });
    });
  }

  pickup(orderId: string, actor: Actor) {
    return this.step(orderId, actor, "pickup", async (tx, order) => {
      if (!order.riderId) throw new ConflictException("Assign a rider first");
      if (order.status !== "PROCESSING") {
        throw new ConflictException(
          order.status === "PENDING" ? "The store hasn't marked this order as packed" : "This order can't be picked up",
        );
      }
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: "OUT_FOR_DELIVERY",
          pickedUpAt: new Date(),
          deliveryCodeAttempts: 0,
          deliveryFailureReason: null,
          timeline: advanceTimeline(readTimeline(order.timeline), "OUT_FOR_DELIVERY") as unknown as Prisma.InputJsonValue,
        },
      });
    });
  }

  /** The delivery didn't happen: the parcel goes back to waiting for a rider. */
  failed(orderId: string, reason: string, actor: Actor) {
    return this.step(orderId, actor, "failed", async (tx, order) => {
      if (order.status !== "OUT_FOR_DELIVERY") throw new ConflictException("This order isn't out for delivery");
      const timeline = readTimeline(order.timeline).map((s) =>
        s.stepId === "OUT_FOR_DELIVERY" ? { ...s, state: "ACTIVE" as const, at: null } : s,
      );
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: "PROCESSING",
          riderId: null,
          assignedAt: null,
          pickedUpAt: null,
          deliveryFailureReason: reason,
          timeline: timeline as unknown as Prisma.InputJsonValue,
        },
      });
      return { reason, riderId: order.riderId };
    });
  }

  /** The rider types the customer's code. Wrong guesses are counted and capped. */
  async confirm(orderId: string, code: string, actor: Actor) {
    const rider = await this.riderFor(actor.id);
    const mine = { id: orderId, riderId: rider.id, status: "OUT_FOR_DELIVERY" as const };

    // Counted outside the transaction below, so a wrong code can't roll the count back.
    const counted = await this.db.order.updateMany({
      where: { ...mine, deliveryCodeAttempts: { lt: MAX_CODE_ATTEMPTS } },
      data: { deliveryCodeAttempts: { increment: 1 } },
    });
    const order = await this.db.order.findFirst({ where: mine, select: { deliveryCode: true, deliveryCodeAttempts: true } });
    if (!order) throw new NotFoundException("Delivery not found");
    if (!counted.count) throw new ForbiddenException("Too many wrong codes. Call the dispatch desk.");

    const expected = Buffer.from(order.deliveryCode ?? "");
    const given = Buffer.from(code);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      const left = MAX_CODE_ATTEMPTS - order.deliveryCodeAttempts;
      throw new BadRequestException(
        left > 0 ? `Wrong code. ${left} ${left === 1 ? "try" : "tries"} left.` : "Wrong code. Call the dispatch desk.",
      );
    }

    return this.step(orderId, actor, "delivered", async (tx, locked) => {
      if (locked.status !== "OUT_FOR_DELIVERY") throw new ConflictException("This order isn't out for delivery");
      await completeLockedOrder(tx, this.ledger, locked, "Received by the customer, confirmed with the delivery code.");
    });
  }

  /** For a customer who can't produce the code. Desk only, with a reason on record. */
  override(orderId: string, reason: string, actor: Actor) {
    return this.step(orderId, actor, "delivered_without_code", async (tx, order) => {
      if (order.status !== "OUT_FOR_DELIVERY") throw new ConflictException("This order isn't out for delivery");
      await completeLockedOrder(tx, this.ledger, order, "Delivery confirmed by the dispatch desk.");
      return { reason };
    });
  }

  // ─── Riders and dispatchers ──────────────────────────────

  async riders() {
    const rows = await this.db.rider.findMany({
      include: {
        user: { select: { name: true, email: true, phone: true } },
        _count: { select: { orders: { where: { status: { in: ["PENDING", "PROCESSING", "OUT_FOR_DELIVERY"] } } } } },
      },
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.user.name,
      email: r.user.email,
      phone: r.user.phone,
      vehicle: r.vehicle,
      isActive: r.isActive,
      openDeliveries: r._count.orders,
    }));
  }

  /** Always a brand new account: an existing customer's role is never changed from here. */
  private async newAccount(tx: Prisma.TransactionClient, dto: CreateStaffDto, role: Role) {
    const email = dto.email.toLowerCase();
    if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new ConflictException("An account with that email already exists. Use a different one.");
    }
    return tx.user.create({
      data: {
        name: dto.name,
        email,
        phone: dto.phone,
        passwordHash: await bcrypt.hash(dto.password, 12),
        emailVerified: new Date(),
        role,
      },
    });
  }

  private log(tx: Prisma.TransactionClient, actorId: string, action: string, entityType: string, entityId: string) {
    return tx.auditLog.create({ data: { actorId, action, entityType, entityId } });
  }

  async createRider(dto: CreateStaffDto, actor: Actor) {
    await this.db.$transaction(async (tx) => {
      const user = await this.newAccount(tx, dto, Role.RIDER);
      const rider = await tx.rider.create({ data: { userId: user.id, vehicle: dto.vehicle } });
      await this.log(tx, actor.id, "dispatch.rider_create", "Rider", rider.id);
    }, { timeout: 15_000 });
    return this.riders();
  }

  async createDispatcher(dto: CreateStaffDto, actor: Actor) {
    const user = await this.db.$transaction(async (tx) => {
      const u = await this.newAccount(tx, dto, Role.DISPATCHER);
      await this.log(tx, actor.id, "dispatch.dispatcher_create", "User", u.id);
      return u;
    }, { timeout: 15_000 });
    return { id: user.id, name: user.name, email: user.email };
  }

  async dispatchers() {
    return this.db.user.findMany({
      where: { role: Role.DISPATCHER },
      select: { id: true, name: true, email: true, phone: true, isActive: true },
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
    });
  }

  async setDispatcherActive(userId: string, isActive: boolean, actor: Actor) {
    await this.db.$transaction(async (tx) => {
      const changed = await tx.user.updateMany({ where: { id: userId, role: Role.DISPATCHER }, data: { isActive } });
      if (!changed.count) throw new NotFoundException("Dispatcher not found");
      await this.log(tx, actor.id, isActive ? "dispatch.dispatcher_enable" : "dispatch.dispatcher_disable", "User", userId);
    });
    return this.dispatchers();
  }

  /** Switching a rider off signs them out and frees anything they haven't picked up. */
  async setRiderActive(riderId: string, isActive: boolean, actor: Actor) {
    const rider = await this.db.rider.findUnique({ where: { id: riderId } });
    if (!rider) throw new NotFoundException("Rider not found");

    await this.db.$transaction(async (tx) => {
      if (!isActive) {
        const carrying = await tx.order.count({ where: { riderId, status: "OUT_FOR_DELIVERY" } });
        if (carrying) throw new ConflictException("This rider has a parcel out. Close that delivery first.");
        await tx.order.updateMany({
          where: { riderId, status: { in: ["PENDING", "PROCESSING"] } },
          data: { riderId: null, assignedAt: null },
        });
      }
      await tx.rider.update({ where: { id: riderId }, data: { isActive } });
      await tx.user.update({ where: { id: rider.userId }, data: { isActive } });
      await this.log(tx, actor.id, isActive ? "dispatch.rider_enable" : "dispatch.rider_disable", "Rider", riderId);
    });
    return this.riders();
  }
}
