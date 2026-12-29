import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Role, StoreMemberRole } from "../generated/prisma/client.js";
import { DatabaseService } from "../database/database.service.js";
import { NotificationsService, type NotifyInput } from "../notification/notifications.service.js";
import { availableStock } from "../products/stock-status.js";
import { renderWhatsapp, type WhatsappMessage } from "../notification/channels/whatsapp-templates.js";

const ORDER_INCLUDE = {
  store: { select: { id: true, name: true, phone: true, whatsapp: true } },
  user: { select: { id: true, name: true, phone: true } },
  rider: { select: { userId: true } },
} as const;

type Person = { email: string; name: string };

/**
 * Who hears what about an order. Every method is best-effort and never throws:
 * a failed message must not undo a payment or a handover.
 */
@Injectable()
export class OrderAlertsService {
  private readonly logger = new Logger(OrderAlertsService.name);

  constructor(
    private db: DatabaseService,
    private notifications: NotificationsService,
    private config: ConfigService,
  ) {}

  pickerAdded(userId: string, picker: Person) {
    return this.safely(async () => {
      const user = await this.db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
      await this.email(picker.email, {
        subject: `${user.name} added you as a picker on Corisio`,
        body: `Hi ${picker.name},\n\n${user.name} added you as a trusted person who can collect orders for them. We will send you the details when there is an order to pick up.`,
      });
    });
  }

  /**
   * Tells the store when `taken` units leaving pushed a product to its reorder level, or to
   * nothing. Once per crossing, so a low item doesn't email on every sale.
   */
  stockDropped(lines: { productId: string; taken: number }[]) {
    return this.safely(async () => {
      const taken = new Map<string, number>();
      for (const l of lines) taken.set(l.productId, (taken.get(l.productId) ?? 0) + l.taken);
      const products = await this.db.product.findMany({
        where: { id: { in: [...taken.keys()] } },
        select: {
          id: true, name: true, storeId: true, stock: true, reorderLevel: true,
          variantOption: true, variants: { select: { stock: true } },
        },
      });
      const base = (this.config.get<string>("FRONTEND_URL") ?? "").replace(/\/+$/, "");
      for (const p of products) {
        const left = availableStock(p);
        const out = left <= 0;
        if (!out && !(left <= p.reorderLevel && left + taken.get(p.id)! > p.reorderLevel)) continue;
        const members = await this.db.storeMember.findMany({
          where: {
            storeId: p.storeId,
            status: "ACTIVE",
            role: { in: ["OWNER", "OPERATIONS_MANAGER", "INVENTORY_MANAGER"] },
          },
          select: { userId: true },
        });
        for (const m of members) {
          await this.send({
            userId: m.userId,
            channels: ["EMAIL"],
            link: "/dashboard/inventory",
            url: `${base}/dashboard/inventory`,
            subject: `${out ? "Out of stock" : "Low stock"}: ${p.name}`,
            body: out
              ? `"${p.name}" has sold out and is hidden from shoppers. Open your inventory to restock it, or choose what to do with it.`
              : `"${p.name}" is running low (${left} left, reorder level ${p.reorderLevel}). Consider restocking soon.`,
            metadata: { prefKey: out ? "inventory.out_of_stock" : "inventory.low_stock", productId: p.id },
          });
        }
      }
    });
  }

  /** Payment confirmed: the store, the customer and the picker all hear about it. */
  orderPaid(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      // Stock was held at checkout; now that it is paid for, it has really gone
      const items = await this.db.orderItem.findMany({ where: { orderId }, select: { productId: true, quantity: true } });
      await this.stockDropped(items.map((i) => ({ productId: i.productId, taken: i.quantity })));
      const total = `NGN ${Number(o.total).toLocaleString("en-NG")}`;
      const collection = o.deliveryType === "DELIVERY" ? "Delivery" : o.pickerName ? `Pickup by ${o.pickerName}` : "Pickup";

      await this.send({
        userId: o.userId,
        orderId,
        channels: ["EMAIL"],
        link: "/orders",
        subject: `Payment confirmed for order ${o.orderNumber}`,
        body: `We received your payment of ${total}. ${o.store.name} is preparing your order.`,
      });

      // Email goes to each owner, WhatsApp once to the store's number.
      const owners = await this.db.storeMember.findMany({
        where: { storeId: o.storeId, role: "OWNER", status: "ACTIVE" },
        select: { userId: true },
      });
      for (const { userId } of owners) {
        await this.send({
          userId,
          orderId,
          channels: ["EMAIL", "IN_APP"],
          link: "/dashboard/orders",
          metadata: { prefKey: "orders.new" },
          subject: `New order ${o.orderNumber}`,
          body: `${o.user.name} paid ${total} for order ${o.orderNumber}. ${collection}.`,
        });
      }
      await this.ringStore(o.storeId, ["OPERATIONS_MANAGER", "INVENTORY_MANAGER", "SUPPORT"], {
        orderId,
        link: "/dashboard/orders",
        metadata: { prefKey: "orders.new" },
        subject: `New order ${o.orderNumber}`,
        body: `${o.user.name} paid ${total} for order ${o.orderNumber}. ${collection}.`,
      });
      if (o.deliveryType === "DELIVERY") {
        await this.ringRoles(["DISPATCHER"], {
          orderId,
          link: "/dispatch/orders",
          subject: "New delivery waiting",
          body: `Order ${o.orderNumber} from ${o.store.name} needs a rider.`,
        });
      }
      await this.whatsapp(o.store.whatsapp || o.store.phone, orderId, {
        template: "corisio_store_new_order",
        params: [o.orderNumber, o.store.name, total, collection],
      });

      if (o.pickerId || o.pickerEmail) await this.tellPicker(o);
    });
  }

  pickerAssigned(orderId: string) {
    return this.safely(async () => this.tellPicker(await this.load(orderId)));
  }

  pickerRemoved(orderId: string, picker: Person) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      await this.email(picker.email, {
        orderId,
        subject: `You no longer need to collect order ${o.orderNumber}`,
        body: `Hi ${picker.name},\n\n${o.user.name} removed you from order ${o.orderNumber} at ${o.store.name}. Any pickup code you received no longer works.`,
      });
    });
  }

  readyForPickup(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      const subject = `Order ${o.orderNumber} is ready for pickup`;
      const body = `Order ${o.orderNumber} is ready for pickup at ${o.store.name}.`;
      await this.send({ userId: o.userId, orderId, channels: ["EMAIL"], link: "/orders", subject, body });
      if (!o.pickerEmail) return;
      await this.email(o.pickerEmail, { orderId, subject, body: `${body} Please go with your pickup code.` });
      await this.whatsapp(o.pickerPhone, orderId, {
        template: "corisio_order_ready",
        params: [o.orderNumber, o.store.name],
      });
    });
  }

  collected(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      if (!o.pickerName) return;
      const body = `Order ${o.orderNumber} from ${o.store.name} was collected by ${o.pickerName}.`;
      const subject = `Order ${o.orderNumber} collected`;
      await this.send({ userId: o.userId, orderId, channels: ["EMAIL"], link: "/orders", subject, body });
      if (o.pickerEmail) await this.email(o.pickerEmail, { orderId, subject, body: `${body} Thank you.` });
      await this.whatsapp(o.user.phone, orderId, {
        template: "corisio_order_collected",
        params: [o.orderNumber, o.store.name, o.pickerName],
      });
    });
  }

  cancelled(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      const message = {
        orderId,
        metadata: { prefKey: "orders.cancelled" },
        subject: `Order ${o.orderNumber} was cancelled`,
        body: `Order ${o.orderNumber} at ${o.store.name} was cancelled.`,
      };
      await this.ring([o.userId], { ...message, link: "/orders" });
      await this.ringStore(o.storeId, undefined, { ...message, link: "/dashboard/orders" });
      if (o.rider) await this.ring([o.rider.userId], { ...message, link: "/dispatch/rider" });
      // A picker is only told about an order once it is paid.
      if (!o.paidAt || !o.pickerEmail) return;
      await this.email(o.pickerEmail, {
        orderId,
        subject: `Order ${o.orderNumber} was cancelled`,
        body: `Order ${o.orderNumber} at ${o.store.name} was cancelled, so there is nothing to collect. Your pickup code no longer works.`,
      });
    });
  }

  codeLocked(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      await this.send({
        userId: o.userId,
        orderId,
        channels: ["EMAIL"],
        link: "/orders",
        subject: `Pickup code locked for order ${o.orderNumber}`,
        body: `Too many wrong codes were entered for order ${o.orderNumber}. Open the order and send your picker a new code.`,
      });
    });
  }

  // ─── Deliveries ───

  /** The store has packed a delivery order. */
  packed(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      await this.ring([o.userId], { orderId, link: "/orders", subject: `Order ${o.orderNumber} is packed`, body: `${o.store.name} has packed your order.` });
      if (o.rider) {
        await this.ring([o.rider.userId], { orderId, link: "/dispatch/rider", subject: "Ready to collect", body: `Order ${o.orderNumber} is packed at ${o.store.name}.` });
      }
    });
  }

  riderAssigned(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      if (!o.rider) return;
      await this.ring([o.rider.userId], { orderId, link: "/dispatch/rider", subject: "New delivery for you", body: `Collect order ${o.orderNumber} from ${o.store.name}.` });
    });
  }

  outForDelivery(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      await this.ring([o.userId], { orderId, link: "/orders", subject: `Order ${o.orderNumber} is on the way`, body: "Have your 6-digit delivery code ready for the rider." });
    });
  }

  delivered(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      const message = { orderId, metadata: { prefKey: "orders.delivered" }, subject: `Order ${o.orderNumber} delivered`, body: `Order ${o.orderNumber} from ${o.store.name} was delivered.` };
      await this.ring([o.userId], { ...message, link: "/orders" });
      await this.ringStore(o.storeId, undefined, { ...message, link: "/dashboard/orders" });
    });
  }

  deliveryFailed(orderId: string) {
    return this.safely(async () => {
      const o = await this.load(orderId);
      const desk = await this.db.user.findMany({
        where: { role: "DISPATCHER", isActive: true, dispatchCompanyId: o.dispatchCompanyId },
        select: { id: true },
      });
      await this.ring(desk.map((u) => u.id), { orderId, link: "/dispatch/orders", subject: "A delivery failed", body: `Order ${o.orderNumber} needs another rider.` });
    });
  }

  // ─── Platform admins ───

  verificationSubmitted(storeId: string) {
    return this.safely(async () => {
      const store = await this.db.store.findUniqueOrThrow({ where: { id: storeId }, select: { name: true } });
      await this.ringRoles(["SUPER_ADMIN", "ADMIN"], {
        link: `/super-admin/stores/${storeId}`,
        subject: "Store waiting for review",
        body: `${store.name} sent its verification documents.`,
      });
    });
  }

  withdrawalRequested(from: string, amount: number) {
    return this.safely(() =>
      this.ringRoles(["SUPER_ADMIN", "ADMIN", "FINANCE"], {
        link: "/super-admin/payouts",
        subject: "Withdrawal request",
        body: `${from} asked to withdraw NGN ${amount.toLocaleString("en-NG")}.`,
      }),
    );
  }

  private ring(userIds: string[], message: Omit<NotifyInput, "userId" | "channels">) {
    return this.safely(() => this.notifications.bell(userIds, message));
  }

  private async ringRoles(roles: Role[], message: Omit<NotifyInput, "userId" | "channels">) {
    const users = await this.db.user.findMany({ where: { role: { in: roles }, isActive: true }, select: { id: true } });
    await this.ring(users.map((u) => u.id), message);
  }

  /** No roles given means everyone on the store's team. */
  private async ringStore(storeId: string, roles: StoreMemberRole[] | undefined, message: Omit<NotifyInput, "userId" | "channels">) {
    const members = await this.db.storeMember.findMany({
      where: { storeId, status: "ACTIVE", ...(roles ? { role: { in: roles } } : {}) },
      select: { userId: true },
    });
    await this.ring(members.map((m) => m.userId), message);
  }

  private load(orderId: string) {
    return this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: ORDER_INCLUDE });
  }

  private async tellPicker(o: Awaited<ReturnType<OrderAlertsService["load"]>>) {
    if (!o.pickerEmail || !o.pickerName || !o.pickupCode) return;
    await this.email(o.pickerEmail, {
      orderId: o.id,
      subject: `Please collect order ${o.orderNumber} for ${o.user.name}`,
      body: `Hi ${o.pickerName},\n\n${o.user.name} asked you to collect order ${o.orderNumber} from ${o.store.name}.\n\nPickup code: ${o.pickupCode}\n\nThe code works once. Share it with the store only when you collect.`,
    });
    await this.whatsapp(o.pickerPhone, o.id, {
      template: "corisio_picker_assigned",
      params: [o.pickerName, o.user.name, o.orderNumber, o.store.name, o.pickupCode],
    });
  }

  private email(to: string, input: { orderId?: string; subject: string; body: string }) {
    return this.send({ ...input, channels: ["EMAIL"], recipients: { EMAIL: to } });
  }

  private whatsapp(to: string | null, orderId: string, message: WhatsappMessage) {
    console.log(`Sending WhatsApp template "${message.template}" to ${to} for order ${orderId}`);
    if (!to) return Promise.resolve();
    return this.send({
      orderId,
      channels: ["WHATSAPP"],
      recipients: { WHATSAPP: to },
      body: renderWhatsapp(message),
      metadata: { whatsapp: message },
    });
  }

  private send(input: NotifyInput) {
    const url = input.url ?? this.config.get<string>("FRONTEND_URL");
    // One failed recipient must not stop the rest.
    return this.safely(() => this.notifications.notify({ ...input, url: input.userId ? url : undefined }));
  }

  private async safely(work: () => Promise<unknown>) {
    try {
      await work();
    } catch (err) {
      this.logger.warn(`Order alert failed: ${(err as Error).message}`);
    }
  }
}
