import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { StoreStatus } from "../../generated/prisma/enums.js";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { dateRange, iso, pageArgs, paged, parseSort, requireReason } from "../common/helpers.js";
import { SANotifier } from "../common/notifier.service.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";
import type { StatusChangeDto } from "../common/status.dto.js";
import { STORE_STATUS_IN, storeStatusOut } from "../common/status-maps.js";

const LIST_INCLUDE = {
  members: {
    where: { role: "OWNER" as const },
    take: 1,
    include: { user: { select: { id: true, name: true } } },
  },
  location: { select: { region: true } },
  _count: { select: { products: true, orders: true } },
} satisfies Prisma.StoreInclude;

type Row = Prisma.StoreGetPayload<{ include: typeof LIST_INCLUDE }>;

const summary = (s: Row) => ({
  id: s.id,
  name: s.name,
  slug: s.slug,
  logo: s.logo,
  ownerId: s.members[0]?.user.id ?? "",
  ownerName: s.members[0]?.user.name ?? "No owner",
  city: s.location?.region ?? null,
  createdAt: s.createdAt.toISOString(),
  productsCount: s._count.products,
  ordersCount: s._count.orders,
  status: storeStatusOut(s.status),
});

@Injectable()
export class SAStoresService {
  constructor(
    private db: DatabaseService,
    private audit: AuditService,
    private notifier: SANotifier,
  ) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.StoreWhereInput[] = [];
    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { id: s },
          { name: { contains: s, mode: "insensitive" } },
          { slug: { contains: s, mode: "insensitive" } },
          { location: { region: { contains: s, mode: "insensitive" } } },
          { members: { some: { role: "OWNER", user: { name: { contains: s, mode: "insensitive" } } } } },
        ],
      });
    }
    if (q.status) {
      const st = STORE_STATUS_IN[q.status as keyof typeof STORE_STATUS_IN];
      if (!st) throw new BadRequestException("Unknown status");
      and.push({ status: st });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ createdAt: range });
    const where: Prisma.StoreWhereInput = and.length ? { AND: and } : {};

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.store.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: parseSort(q.sort, ["createdAt", "name"], { createdAt: "desc" }),
        skip,
        take,
      }),
      this.db.store.count({ where }),
    ]);
    return paged(rows.map(summary), total, q.page, q.perPage);
  }

  async detail(id: string) {
    const s = await this.db.store.findUnique({
      where: { id },
      include: { ...LIST_INCLUDE, location: { select: { region: true, address: true, phone: true } } },
    });
    if (!s) throw new NotFoundException("Store not found");

    const history = await this.db.auditLog.findMany({
      where: { entityType: "Store", entityId: id, action: { startsWith: "store." } },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: { actor: { select: { name: true } } },
    });

    return {
      ...summary(s as unknown as Row),
      description: s.description,
      email: s.email,
      phone: s.phone,
      address: s.location?.address ?? null,
      statusReason: s.status === StoreStatus.ACTIVE ? null : s.statusReason,
      statusHistory: history.map((h) => ({
        status: ((h.after as { status?: string } | null)?.status ?? h.action.replace("store.", "")),
        reason: h.reason,
        by: h.actor?.name ?? "system",
        at: h.createdAt.toISOString(),
      })),
    };
  }

  // ─── Transitions ─────────────────────────────────────────

  /**
   * Moves a store between statuses atomically: the update only matches if the
   * store is still in one of the allowed starting states, so two admins (or a
   * double click) can't both apply, and an illegal jump can't happen.
   */
  private async transition(
    id: string,
    opts: {
      from: StoreStatus[];
      to: StoreStatus;
      action: string;
      reason: string | null;
      ctx: AuditContext;
      emailSubject: string;
      emailBody: string;
    },
  ) {
    const now = new Date();
    await this.db.$transaction(async (tx) => {
      const before = await tx.store.findUnique({ where: { id }, select: { status: true } });
      if (!before) throw new NotFoundException("Store not found");

      const res = await tx.store.updateMany({
        where: { id, status: { in: opts.from } },
        data: {
          status: opts.to,
          statusReason: opts.reason,
          statusChangedAt: now,
          suspendedViaOwner: false,
        },
      });
      if (res.count === 0) {
        throw new ConflictException(`This store is ${storeStatusOut(before.status)}, so it can't be changed this way`);
      }

      await this.audit.record(
        {
          action: opts.action,
          entityType: "Store",
          entityId: id,
          storeId: id,
          before: { status: storeStatusOut(before.status) },
          after: { status: storeStatusOut(opts.to) },
          reason: opts.reason,
        },
        opts.ctx,
        tx,
      );
    });

    await this.notifier.tellStoreOwners(id, opts.emailSubject, opts.emailBody);
    return this.detail(id);
  }

  approve(id: string, ctx: AuditContext) {
    return this.transition(id, {
      from: [StoreStatus.PENDING], to: StoreStatus.ACTIVE, action: "store.approve", reason: null, ctx,
      emailSubject: "Your Corisio store is approved",
      emailBody: "Good news: your store has been approved and is now visible to customers.",
    });
  }

  reject(id: string, reasonRaw: string, ctx: AuditContext) {
    const reason = requireReason(reasonRaw);
    return this.transition(id, {
      from: [StoreStatus.PENDING], to: StoreStatus.REJECTED, action: "store.reject", reason, ctx,
      emailSubject: "Your Corisio store application",
      emailBody: `We couldn't approve your store application yet. Reason: ${reason}`,
    });
  }

  setStatus(id: string, dto: StatusChangeDto, ctx: AuditContext) {
    if (dto.status === "suspended") {
      const reason = requireReason(dto.reason);
      return this.transition(id, {
        from: [StoreStatus.ACTIVE], to: StoreStatus.SUSPENDED, action: "store.suspend", reason, ctx,
        emailSubject: "Your Corisio store was suspended",
        emailBody: `Your store was suspended and is hidden from customers. Reason: ${reason}`,
      });
    }
    if (dto.status === "approved") {
      return this.transition(id, {
        from: [StoreStatus.SUSPENDED], to: StoreStatus.ACTIVE, action: "store.reactivate",
        reason: dto.reason?.trim() || null, ctx,
        emailSubject: "Your Corisio store is active again",
        emailBody: "Your store has been reactivated and is visible to customers again.",
      });
    }
    throw new BadRequestException("Status must be 'suspended' or 'approved' (use approve/reject for applications)");
  }
}
