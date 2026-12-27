import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import * as bcrypt from "bcrypt";
import { timingSafeEqual } from "crypto";
import { DatabaseService } from "../database/database.service.js";
import { LedgerService } from "../finance/ledger.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { Role } from "../generated/prisma/enums.js";
import { completeLockedOrder, lockOrder, type LockedOrder } from "../orders/order-lifecycle.js";
import { advanceTimeline, readTimeline } from "../orders/order-timeline.js";
import { OrderAlertsService } from "../order-alerts/order-alerts.service.js";
import type { CreateStaffDto, ListDispatchDto, DispatchView } from "./dispatch.dto.js";

export const MAX_CODE_ATTEMPTS = 5;

/** Delivery is paid for up front, so only paid delivery orders ever reach dispatch. */
const DELIVERABLE: Prisma.OrderWhereInput = { deliveryType: "DELIVERY", paidAt: { not: null } };

const UNPICKED = { in: ["PENDING", "PROCESSING"] } satisfies Prisma.EnumOrderStatusFilter;

/** Paid deliveries nobody has taken yet. Every company sees these. */
const OPEN: Prisma.OrderWhereInput = { dispatchCompanyId: null, status: UNPICKED };

/** What one company sees. Apart from the open ones, only its own orders. */
const views = (dispatchCompanyId: string): Record<DispatchView, Prisma.OrderWhereInput> => ({
  open: OPEN,
  to_assign: { dispatchCompanyId, status: UNPICKED, riderId: null },
  assigned: { dispatchCompanyId, status: UNPICKED, riderId: { not: null } },
  out: { dispatchCompanyId, status: "OUT_FOR_DELIVERY" },
  delivered: { dispatchCompanyId, status: "DELIVERED" },
});

const INCLUDE = {
  store: { select: { name: true, phone: true, location: { select: { address: true, region: true, latitude: true, longitude: true } } } },
  address: { select: { latitude: true, longitude: true, region: true } },
  items: { select: { productName: true, variantLabel: true, quantity: true } },
  rider: { select: { id: true, user: { select: { name: true, phone: true } } } },
} satisfies Prisma.OrderInclude;

/** Only what's needed to move a parcel: no prices, no email, and never the delivery code. */
const view = (o: Prisma.OrderGetPayload<{ include: typeof INCLUDE }>) => ({
  id: o.id,
  area: o.address?.region ?? null,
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

/** An open order shows where it's going, not who to. Those details come with taking it. */
const openView = (o: Prisma.OrderGetPayload<{ include: typeof INCLUDE }>) => ({
  ...view(o),
  receiver: null,
  failureReason: null,
});

type Actor = { id: string; role: string };

@Injectable()
export class DispatchService {
  constructor(
    private db: DatabaseService,
    private ledger: LedgerService, private alerts: OrderAlertsService) {}

  // ─── Reading ─────────────────────────────────────────────

  /** The dispatcher's own company. Read from the database, so switching it off takes effect at once. */
  private async companyOf(actor: Actor) {
    const user = await this.db.user.findUnique({ where: { id: actor.id }, select: { dispatchCompany: true } });
    if (!user?.dispatchCompany?.isActive) throw new ForbiddenException("Your dispatch company account isn't active");
    return user.dispatchCompany;
  }

  async board(q: ListDispatchDto, actor: Actor) {
    const VIEWS = views((await this.companyOf(actor)).id);
    const s = q.search?.trim();
    const current = q.view ?? "to_assign";
    const match = (field: string) => ({ [field]: { contains: s, mode: "insensitive" } });
    const rows = await this.db.order.findMany({
      where: {
        AND: [
          DELIVERABLE,
          VIEWS[current],
          s
            ? {
                OR: [
                  match("orderNumber"),
                  { store: { name: { contains: s, mode: "insensitive" } } },
                  // Customers can't be searched for until the order is yours.
                  ...(current === "open" ? [] : [match("receiverName"), match("receiverPhone")]),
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
    return { orders: rows.map((r) => (current === "open" ? openView(r) : view(r))), counts };
  }

  async overview(actor: Actor) {
    const company = await this.companyOf(actor);
    const VIEWS = views(company.id);
    // Midnight in Lagos (UTC+1, no daylight saving).
    const lagos = new Date(Date.now() + 3_600_000);
    const today = new Date(Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), lagos.getUTCDate()) - 3_600_000);
    const count = (where: Prisma.OrderWhereInput) => this.db.order.count({ where: { AND: [DELIVERABLE, where] } });
    const [open, toAssign, assigned, out, deliveredToday, activeRiders] = await Promise.all([
      count(VIEWS.open),
      count(VIEWS.to_assign),
      count(VIEWS.assigned),
      count(VIEWS.out),
      count({ dispatchCompanyId: company.id, status: "DELIVERED", deliveredAt: { gte: today } }),
      this.db.rider.count({ where: { companyId: company.id, isActive: true } }),
    ]);
    return { company: company.name, open, toAssign, assigned, out, deliveredToday, activeRiders };
  }

  async riderOrders(userId: string) {
    const rider = await this.riderFor(userId);
    const rows = await this.db.order.findMany({
      where: {
        AND: [
          DELIVERABLE,
          { riderId: rider.id, dispatchCompanyId: rider.companyId, status: { in: ["PENDING", "PROCESSING", "OUT_FOR_DELIVERY"] } },
        ],
      },
      include: INCLUDE,
      orderBy: { assignedAt: "asc" },
    });
    return rows.map(view);
  }

  // ─── Taking and giving back ──────────────────────────────

  /** Gives an order back to everyone, as long as the parcel hasn't left the store. */
  async release(orderId: string, actor: Actor) {
    await this.step(orderId, actor, "release", async (tx, order) => {
      if (order.status !== "PENDING" && order.status !== "PROCESSING") {
        throw new ConflictException("The order has already been picked up");
      }
      await tx.order.update({
        where: { id: orderId },
        data: { dispatchCompanyId: null, riderId: null, assignedAt: null, deliveryFailureReason: null },
      });
    });
    return { id: orderId };
  }

  private async one(orderId: string) {
    return view(await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: INCLUDE }));
  }

  private async riderFor(userId: string) {
    const rider = await this.db.rider.findUnique({ where: { userId }, include: { company: { select: { isActive: true } } } });
    if (!rider?.isActive || !rider.company.isActive) throw new ForbiddenException("Your rider account isn't active");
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
    const rider = actor.role === Role.RIDER ? await this.riderFor(actor.id) : null;
    const riderId = rider?.id ?? null;
    const companyId = rider ? rider.companyId : (await this.companyOf(actor)).id;
    // Another company's order looks exactly like one that doesn't exist.
    const exists = await this.db.order.findFirst({
      where: { AND: [DELIVERABLE, { id: orderId, dispatchCompanyId: companyId }, riderId ? { riderId } : {}] },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException("Delivery not found");

    await this.db.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (order.dispatchCompanyId !== companyId || (riderId && order.riderId !== riderId)) throw new NotFoundException("Delivery not found");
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

  /**
   * Assigning a rider is what takes an open order: the first company to do it gets it.
   * The claim is one conditional update, and is undone if the rider can't be assigned.
   */
  async assign(orderId: string, riderId: string, actor: Actor) {
    const company = await this.companyOf(actor);
    await this.db.$transaction(async (tx) => {
      // Holds off a switch-off until this is in, so the order is released with the rest.
      await tx.$queryRaw`SELECT "id" FROM "DispatchCompany" WHERE "id" = ${company.id} FOR SHARE`;
      if (!(await tx.dispatchCompany.count({ where: { id: company.id, isActive: true } }))) {
        throw new ForbiddenException("Your dispatch company account isn't active");
      }
      await tx.order.updateMany({
        where: { AND: [DELIVERABLE, OPEN, { id: orderId }] },
        data: { dispatchCompanyId: company.id },
      });
      const order = await tx.order.findFirst({
        where: { AND: [DELIVERABLE, { id: orderId, dispatchCompanyId: company.id }] },
        select: { id: true },
      });
      // Taken, cancelled or unknown: the answer never says which, or who.
      if (!order) throw new ConflictException("That delivery is no longer open");
      await this.assignRider(tx, await lockOrder(tx, orderId), riderId, actor);
    });
    void this.alerts.riderAssigned(orderId);
    return this.one(orderId);
  }

  private async assignRider(tx: Prisma.TransactionClient, order: LockedOrder, riderId: string, actor: Actor) {
    if (order.status !== "PENDING" && order.status !== "PROCESSING") {
      throw new ConflictException("A rider can only be assigned before pickup");
    }
    const rider = await tx.rider.findFirst({ where: { id: riderId, companyId: order.dispatchCompanyId! } });
    if (!rider?.isActive) throw new BadRequestException("That rider isn't active");
    await tx.order.update({ where: { id: order.id }, data: { riderId, assignedAt: new Date() } });
    await tx.auditLog.create({
      data: { storeId: order.storeId, actorId: actor.id, action: "dispatch.assign", entityType: "Order", entityId: order.id, after: { riderId } },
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

  async pickup(orderId: string, actor: Actor) {
    const result = await this.step(orderId, actor, "pickup", async (tx, order) => {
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
    void this.alerts.outForDelivery(orderId);
    return result;
  }

  /** The delivery didn't happen: the parcel goes back to waiting for a rider. */
  async failed(orderId: string, reason: string, actor: Actor) {
    const result = await this.step(orderId, actor, "failed", async (tx, order) => {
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
    void this.alerts.deliveryFailed(orderId);
    return result;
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

    const result = await this.step(orderId, actor, "delivered", async (tx, locked) => {
      if (locked.status !== "OUT_FOR_DELIVERY") throw new ConflictException("This order isn't out for delivery");
      await completeLockedOrder(tx, this.ledger, locked, "Received by the customer, confirmed with the delivery code.");
    });
    void this.alerts.delivered(orderId);
    return result;
  }

  /** For a customer who can't produce the code. Desk only, with a reason on record. */
  async override(orderId: string, reason: string, actor: Actor) {
    const result = await this.step(orderId, actor, "delivered_without_code", async (tx, order) => {
      if (order.status !== "OUT_FOR_DELIVERY") throw new ConflictException("This order isn't out for delivery");
      await completeLockedOrder(tx, this.ledger, order, "Delivery confirmed by the dispatch desk.");
      return { reason };
    });
    void this.alerts.delivered(orderId);
    return result;
  }

  // ─── Riders and dispatchers ──────────────────────────────

  async riders(actor: Actor) {
    const { id: companyId } = await this.companyOf(actor);
    const rows = await this.db.rider.findMany({
      where: { companyId },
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
    const { id: companyId } = await this.companyOf(actor);
    await this.db.$transaction(async (tx) => {
      const user = await this.newAccount(tx, dto, Role.RIDER);
      const rider = await tx.rider.create({ data: { companyId, userId: user.id, vehicle: dto.vehicle } });
      await this.log(tx, actor.id, "dispatch.rider_create", "Rider", rider.id);
    }, { timeout: 15_000 });
    return this.riders(actor);
  }

  /** Switching a rider off signs them out and frees anything they haven't picked up. */
  async setRiderActive(riderId: string, isActive: boolean, actor: Actor) {
    const { id: companyId } = await this.companyOf(actor);
    const rider = await this.db.rider.findFirst({ where: { id: riderId, companyId } });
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
    return this.riders(actor);
  }
}
