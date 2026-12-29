import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DatabaseService } from "../../database/database.service.js";
import { slugify } from "../../common/utils/slug.util.js";
import { AuditService } from "../audit/audit.service.js";
import { PERMISSIONS, roleHasPermission } from "../permissions.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import type { CreateSACategoryDto, UpdateSACategoryDto } from "./categories.dto.js";

type Row = Prisma.CategoryGetPayload<{ include: { _count: { select: { products: true } } } }>;

const out = (c: Row) => ({
  id: c.id,
  name: c.name,
  slug: c.slug,
  parentId: c.parentId,
  image: c.image,
  commissionRate: c.commissionRate === null ? null : Number(c.commissionRate),
  productsCount: c._count.products,
  active: c.status === "ACTIVE",
});

const COUNT = { _count: { select: { products: true } } } as const;

@Injectable()
export class SACategoriesService {
  constructor(
    private db: DatabaseService,
    private audit: AuditService,
  ) {}

  /** Flat list with parentId; the tree is small, so no pagination. */
  async list() {
    const rows = await this.db.category.findMany({
      include: COUNT,
      orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
    });
    return rows.map(out);
  }

  async create(dto: CreateSACategoryDto, ctx: AuditContext) {
    const name = dto.name.trim();
    const slug = slugify(name);
    if (!slug) throw new BadRequestException("Name must contain letters or numbers");
    if (dto.commissionRate != null) this.assertCanSetCommission(ctx);
    if (dto.parentId) await this.assertParent(dto.parentId);

    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.category.create({
          data: {
            name,
            slug,
            parentId: dto.parentId || null,
            image: dto.image ?? null,
            commissionRate: dto.commissionRate ?? null,
            status: dto.active === false ? "INACTIVE" : "ACTIVE",
          },
          include: COUNT,
        });
        await this.audit.record(
          { action: "category.create", entityType: "Category", entityId: row.id, after: out(row) },
          ctx,
          tx,
        );
        return out(row);
      });
    } catch (e) {
      this.rethrowDuplicate(e);
    }
  }

  async update(id: string, dto: UpdateSACategoryDto, ctx: AuditContext) {
    const existing = await this.db.category.findUnique({ where: { id }, include: COUNT });
    if (!existing) throw new NotFoundException("Category not found");

    const data: Prisma.CategoryUncheckedUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!slugify(name)) throw new BadRequestException("Name must contain letters or numbers");
      data.name = name; // the slug stays put so existing links keep working
    }
    if (dto.active !== undefined) data.status = dto.active ? "ACTIVE" : "INACTIVE";
    if (dto.parentId !== undefined) {
      if (dto.parentId) await this.assertParent(dto.parentId, id);
      data.parentId = dto.parentId || null;
    }
    if (dto.image !== undefined) data.image = dto.image;
    const currentRate = existing.commissionRate === null ? null : Number(existing.commissionRate);
    if (dto.commissionRate !== undefined && dto.commissionRate !== currentRate) {
      this.assertCanSetCommission(ctx);
      data.commissionRate = dto.commissionRate;
    }
    if (Object.keys(data).length === 0 && dto.commissionRate === undefined) throw new BadRequestException("Nothing to change");

    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.category.update({ where: { id }, data, include: COUNT });
        await this.audit.record(
          { action: "category.update", entityType: "Category", entityId: id, before: out(existing), after: out(row) },
          ctx,
          tx,
        );
        return out(row);
      });
    } catch (e) {
      this.rethrowDuplicate(e);
    }
  }

  /** Only categories with nothing in or under them can go; hide the rest instead. */
  async remove(id: string, ctx: AuditContext) {
    const existing = await this.db.category.findUnique({
      where: { id },
      include: { _count: { select: { products: true, children: true, promotions: true } } },
    });
    if (!existing) throw new NotFoundException("Category not found");
    const { products, children, promotions } = existing._count;
    if (products || children || promotions) {
      throw new BadRequestException(
        `This category still has ${children} sub-categories, ${products} products and ${promotions} promotions. Hide it instead.`,
      );
    }
    await this.db.$transaction(async (tx) => {
      await tx.category.delete({ where: { id } });
      await this.audit.record({ action: "category.delete", entityType: "Category", entityId: id, before: { name: existing.name } }, ctx, tx);
    });
    return { id };
  }

  /** Rates are money settings, so managing categories alone isn't enough. */
  private assertCanSetCommission(ctx: AuditContext) {
    if (!roleHasPermission(ctx.actorRole, PERMISSIONS.settingsManage)) {
      throw new ForbiddenException("You don't have permission to change commission rates");
    }
  }

  /** Two levels only: a parent must be top level, and a category with children stays there. */
  private async assertParent(parentId: string, id?: string) {
    if (parentId === id) throw new BadRequestException("A category can't be placed under itself");
    const parent = await this.db.category.findUnique({ where: { id: parentId }, select: { parentId: true } });
    if (!parent) throw new BadRequestException("Parent category not found");
    if (parent.parentId) throw new BadRequestException("Choose a top-level category as the parent");
    if (id && (await this.db.category.count({ where: { parentId: id } })) > 0) {
      throw new BadRequestException("This category has sub-categories, so it must stay at the top level");
    }
  }

  private rethrowDuplicate(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new ConflictException("A category with this name already exists");
    }
    throw e;
  }
}
