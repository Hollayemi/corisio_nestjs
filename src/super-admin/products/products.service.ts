import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { ProductStatus } from "../../generated/prisma/enums.js";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { dateRange, num, pageArgs, paged, parseSort, requireReason } from "../common/helpers.js";
import { SANotifier } from "../common/notifier.service.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";
import type { StatusChangeDto } from "../common/status.dto.js";
import { PRODUCT_STATUS_IN, productStatusOut } from "../common/status-maps.js";

const INCLUDE = {
  store: { select: { id: true, name: true } },
  category: { select: { name: true } },
} satisfies Prisma.ProductInclude;

type Row = Prisma.ProductGetPayload<{ include: typeof INCLUDE }>;

const summary = (p: Row) => ({
  id: p.id,
  name: p.name,
  image: p.images[0] ?? null,
  storeId: p.store.id,
  storeName: p.store.name,
  categoryName: p.category?.name ?? null,
  price: num(p.unitPrice),
  stock: p.stock,
  createdAt: p.createdAt.toISOString(),
  status: productStatusOut(p.status),
});

@Injectable()
export class SAProductsService {
  constructor(
    private db: DatabaseService,
    private audit: AuditService,
    private notifier: SANotifier,
  ) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.ProductWhereInput[] = [];
    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { id: s },
          { name: { contains: s, mode: "insensitive" } },
          { sku: { contains: s, mode: "insensitive" } },
          { store: { name: { contains: s, mode: "insensitive" } } },
        ],
      });
    }
    if (q.status) {
      const set = PRODUCT_STATUS_IN[q.status as keyof typeof PRODUCT_STATUS_IN];
      if (!set) throw new BadRequestException("Unknown status");
      and.push({ status: { in: [...set] } });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ createdAt: range });
    const where: Prisma.ProductWhereInput = and.length ? { AND: and } : {};

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.product.findMany({
        where,
        include: INCLUDE,
        orderBy: parseSort(q.sort, ["createdAt", "name"], { createdAt: "desc" }),
        skip,
        take,
      }),
      this.db.product.count({ where }),
    ]);
    return paged(rows.map(summary), total, q.page, q.perPage);
  }

  /** Atomic status move; only matches if the product is still in an allowed starting state. */
  private async transition(
    id: string,
    opts: {
      from: ProductStatus[];
      to: ProductStatus;
      action: string;
      reason: string | null;
      ctx: AuditContext;
      emailSubject: string;
      emailBody: (name: string) => string;
    },
  ) {
    const now = new Date();
    const storeId = await this.db.$transaction(async (tx) => {
      const before = await tx.product.findUnique({
        where: { id },
        select: { status: true, storeId: true, name: true },
      });
      if (!before) throw new NotFoundException("Product not found");

      const res = await tx.product.updateMany({
        where: { id, status: { in: opts.from } },
        data: { status: opts.to, moderationReason: opts.reason, updatedAt: now },
      });
      if (res.count === 0) {
        throw new ConflictException(`This product is ${productStatusOut(before.status)}, so it can't be changed this way`);
      }

      await this.audit.record(
        {
          action: opts.action,
          entityType: "Product",
          entityId: id,
          storeId: before.storeId,
          before: { status: productStatusOut(before.status), name: before.name },
          after: { status: productStatusOut(opts.to) },
          reason: opts.reason,
        },
        opts.ctx,
        tx,
      );
      return { storeId: before.storeId, name: before.name };
    });

    await this.notifier.tellStoreOwners(storeId.storeId, opts.emailSubject, opts.emailBody(storeId.name));
    const row = await this.db.product.findUniqueOrThrow({ where: { id }, include: INCLUDE });
    return summary(row);
  }

  approve(id: string, ctx: AuditContext) {
    return this.transition(id, {
      from: [ProductStatus.PENDING_REVIEW], to: ProductStatus.ACTIVE, action: "product.approve", reason: null, ctx,
      emailSubject: "Your product is live",
      emailBody: (n) => `"${n}" was approved and is now visible to customers.`,
    });
  }

  reject(id: string, reasonRaw: string, ctx: AuditContext) {
    const reason = requireReason(reasonRaw);
    return this.transition(id, {
      from: [ProductStatus.PENDING_REVIEW], to: ProductStatus.REJECTED, action: "product.reject", reason, ctx,
      emailSubject: "Your product wasn't approved",
      emailBody: (n) => `"${n}" wasn't approved. Reason: ${reason}`,
    });
  }

  setStatus(id: string, dto: StatusChangeDto, ctx: AuditContext) {
    if (dto.status === "suspended") {
      const reason = requireReason(dto.reason);
      return this.transition(id, {
        from: [ProductStatus.ACTIVE, ProductStatus.UNCONFIRMED], to: ProductStatus.SUSPENDED, action: "product.suspend", reason, ctx,
        emailSubject: "A product was suspended",
        emailBody: (n) => `"${n}" was suspended and is hidden from customers. Reason: ${reason}`,
      });
    }
    if (dto.status === "published") {
      return this.transition(id, {
        from: [ProductStatus.SUSPENDED], to: ProductStatus.ACTIVE, action: "product.restore",
        reason: dto.reason?.trim() || null, ctx,
        emailSubject: "A product is visible again",
        emailBody: (n) => `"${n}" was restored and is visible to customers again.`,
      });
    }
    throw new BadRequestException("Status must be 'suspended' or 'published' (use approve/reject for pending products)");
  }
}
