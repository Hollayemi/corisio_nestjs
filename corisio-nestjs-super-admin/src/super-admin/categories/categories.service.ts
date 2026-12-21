import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DatabaseService } from "../../database/database.service.js";
import { slugify } from "../../common/utils/slug.util.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import type { CreateSACategoryDto, UpdateSACategoryDto } from "./categories.dto.js";

type Row = Prisma.CategoryGetPayload<{ include: { _count: { select: { products: true } } } }>;

const out = (c: Row) => ({
  id: c.id,
  name: c.name,
  slug: c.slug,
  parentId: c.parentId,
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
    if (dto.parentId) await this.mustExist(dto.parentId);

    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.category.create({
          data: {
            name,
            slug,
            parentId: dto.parentId || null,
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
      if (dto.parentId) await this.assertNoCycle(id, dto.parentId);
      data.parentId = dto.parentId || null;
    }
    if (Object.keys(data).length === 0) throw new BadRequestException("Nothing to change");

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

  private async mustExist(id: string) {
    const c = await this.db.category.findUnique({ where: { id }, select: { id: true } });
    if (!c) throw new BadRequestException("Parent category not found");
  }

  /** A category can't sit under itself or one of its own descendants. */
  private async assertNoCycle(id: string, parentId: string) {
    let cursor: string | null = parentId;
    for (let depth = 0; cursor && depth < 20; depth++) {
      if (cursor === id) throw new BadRequestException("A category can't be placed under itself or its own sub-categories");
      const parent: { parentId: string | null } | null = await this.db.category.findUnique({
        where: { id: cursor },
        select: { parentId: true },
      });
      if (!parent) throw new BadRequestException("Parent category not found");
      cursor = parent.parentId;
    }
  }

  private rethrowDuplicate(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new ConflictException("A category with this name already exists");
    }
    throw e;
  }
}
