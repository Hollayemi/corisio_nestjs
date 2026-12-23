import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DatabaseService } from "../../database/database.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { dateRange, pageArgs, paged, parseSort } from "../common/helpers.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";
import type { StatusChangeDto } from "../common/status.dto.js";
import { accountStatusFilter, accountStatusOut, storeStatusOut } from "../common/status-maps.js";
import { num } from "../common/helpers.js";
import { PERMISSIONS, roleHasPermission } from "../permissions.js";
import { SAUsersService } from "../users/users.service.js";

/** A store owner is a user who is OWNER of one or more stores. */
@Injectable()
export class SAStoreOwnersService {
  constructor(
    private db: DatabaseService,
    private users: SAUsersService,
  ) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.UserWhereInput[] = [{ storeMemberships: { some: { role: "OWNER" } } }];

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
    const where: Prisma.UserWhereInput = { AND: and };

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: parseSort(q.sort, ["createdAt", "name"], { createdAt: "desc" }),
        skip,
        take,
        select: {
          id: true, name: true, email: true, phone: true, createdAt: true, customerStatus: true,
          storeMemberships: { where: { role: "OWNER" }, select: { storeId: true } },
        },
      }),
      this.db.user.count({ where }),
    ]);

    return paged(
      rows.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        createdAt: u.createdAt.toISOString(),
        storesCount: u.storeMemberships.length,
        status: accountStatusOut(u.customerStatus),
      })),
      total,
      q.page,
      q.perPage,
    );
  }

  changeStatus(id: string, dto: StatusChangeDto, ctx: AuditContext) {
    return this.users.changeStatus(id, dto, ctx, "owner");
  }

  /** One owner with their stores, sales figures and recent orders. */
  async detail(id: string, viewerRole: string) {
    const u = await this.db.user.findFirst({
      where: { id, storeMemberships: { some: { role: "OWNER" } } },
      select: {
        id: true, name: true, email: true, phone: true, createdAt: true, customerStatus: true, suspendedReason: true, lastLoginAt: true,
        storeMemberships: {
          where: { role: "OWNER" },
          select: { store: { select: { id: true, name: true, status: true, _count: { select: { products: true, orders: true } } } } },
        },
      },
    });
    if (!u) throw new NotFoundException("Store owner not found");

    const storeIds = u.storeMemberships.map((m) => m.store.id);
    const [orders, gmv, paidOut, commission, recent] = await Promise.all([
      this.db.order.count({ where: { storeId: { in: storeIds } } }),
      this.db.order.aggregate({ where: { storeId: { in: storeIds }, status: { not: "CANCELLED" } }, _sum: { total: true } }),
      this.db.payout.aggregate({ where: { storeId: { in: storeIds }, status: "PAID" }, _sum: { amount: true } }),
      this.db.ledgerEntry.groupBy({ by: ["type"], where: { storeId: { in: storeIds }, type: { in: ["COMMISSION", "COMMISSION_REFUND"] } }, _sum: { amount: true } }),
      roleHasPermission(viewerRole, PERMISSIONS.ordersView)
        ? this.db.order.findMany({
            where: { storeId: { in: storeIds } }, orderBy: { placedAt: "desc" }, take: 10,
            select: { id: true, orderNumber: true, total: true, status: true, placedAt: true, store: { select: { name: true } } },
          })
        : Promise.resolve([]),
    ]);

    return {
      id: u.id, name: u.name, email: u.email, phone: u.phone, createdAt: u.createdAt.toISOString(),
      storesCount: storeIds.length,
      status: accountStatusOut(u.customerStatus),
      statusReason: u.customerStatus === "ACTIVE" ? null : u.suspendedReason,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      stores: u.storeMemberships.map((m) => ({
        id: m.store.id, name: m.store.name, status: storeStatusOut(m.store.status),
        productsCount: m.store._count.products, ordersCount: m.store._count.orders,
      })),
      stats: {
        ordersCount: orders,
        gmv: num(gmv._sum.total),
        totalPaidOut: num(paidOut._sum.amount),
        commissionPaid: -commission.reduce((sum, g) => sum + num(g._sum.amount), 0),
      },
      recentOrders: recent.map((o) => ({
        id: o.id, reference: o.orderNumber, storeName: o.store.name, total: num(o.total),
        status: o.status.toLowerCase(), createdAt: o.placedAt.toISOString(),
      })),
    };
  }
}
