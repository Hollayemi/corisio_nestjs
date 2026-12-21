import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { OrderStatus } from "../../generated/prisma/enums.js";
import { DatabaseService } from "../../database/database.service.js";
import { dateRange, iso, num, pageArgs, paged, parseSort } from "../common/helpers.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";

const LIST_INCLUDE = {
  user: { select: { name: true } },
  store: { select: { name: true } },
  payments: { orderBy: { createdAt: "desc" as const }, take: 1, select: { status: true } },
} satisfies Prisma.OrderInclude;

type Row = Prisma.OrderGetPayload<{ include: typeof LIST_INCLUDE }>;

const summary = (o: Row) => ({
  id: o.id,
  reference: o.orderNumber,
  customerName: o.user.name,
  storeName: o.store.name,
  total: num(o.total),
  status: o.status.toLowerCase(),
  paymentStatus: o.payments[0]?.status.toLowerCase() ?? "unpaid",
  fulfilment: o.deliveryType.toLowerCase(),
  createdAt: o.placedAt.toISOString(),
});

/** Read-only platform view of orders. Store staff run fulfilment from their own dashboard. */
@Injectable()
export class SAOrdersService {
  constructor(private db: DatabaseService) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.OrderWhereInput[] = [];
    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { id: s },
          { orderNumber: { contains: s, mode: "insensitive" } },
          { user: { name: { contains: s, mode: "insensitive" } } },
          { user: { email: { contains: s, mode: "insensitive" } } },
          { store: { name: { contains: s, mode: "insensitive" } } },
        ],
      });
    }
    if (q.status) {
      const st = q.status.toUpperCase() as OrderStatus;
      if (!(Object.values(OrderStatus) as string[]).includes(st)) throw new BadRequestException("Unknown status");
      and.push({ status: st });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ placedAt: range });
    const where: Prisma.OrderWhereInput = and.length ? { AND: and } : {};

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.order.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: parseSort(q.sort, ["placedAt", "total"], { placedAt: "desc" }),
        skip,
        take,
      }),
      this.db.order.count({ where }),
    ]);
    return paged(rows.map(summary), total, q.page, q.perPage);
  }

  async detail(id: string) {
    const o = await this.db.order.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, name: true, email: true } },
        store: { select: { id: true, name: true } },
        items: true,
        payments: { orderBy: { createdAt: "desc" }, select: { id: true, providerRef: true, status: true, amount: true } },
      },
    });
    if (!o) throw new NotFoundException("Order not found");

    return {
      id: o.id,
      reference: o.orderNumber,
      status: o.status.toLowerCase(),
      fulfilment: o.deliveryType.toLowerCase(),
      createdAt: o.placedAt.toISOString(),
      deliveredAt: iso(o.deliveredAt),
      cancelledAt: iso(o.cancelledAt),
      cancelReason: o.cancelReason,
      customer: { id: o.user.id, name: o.user.name, email: o.user.email },
      store: { id: o.store.id, name: o.store.name },
      deliveryAddress: o.deliveryAddress,
      subtotal: num(o.subtotal),
      discount: num(o.discount),
      deliveryFee: num(o.deliveryFee),
      total: num(o.total),
      // The commission frozen when the order was placed; null if none was recorded.
      commissionRate: o.commissionRate === null ? null : num(o.commissionRate),
      commissionAmount: o.commissionAmount === null ? null : num(o.commissionAmount),
      items: o.items.map((i) => ({
        id: i.id,
        name: i.productName,
        variant: i.variantLabel,
        quantity: i.quantity,
        unitPrice: num(i.unitPrice),
        lineTotal: num(i.lineTotal),
      })),
      payments: o.payments.map((p) => ({
        id: p.id,
        reference: p.providerRef,
        status: p.status.toLowerCase(),
        amount: num(p.amount),
      })),
      timeline: o.timeline,
    };
  }
}
