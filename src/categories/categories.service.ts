import {
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { DatabaseService } from "../database/database.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { serializeCategory } from "../products/serializer/products.serializer.js";

@Injectable()
export class CategoriesService {
  constructor(private db: DatabaseService) { }

  private include = {
    _count: { select: { products: true } },
  } satisfies Prisma.CategoryInclude;

  // ─── Public: list active categories ─────────────────────────

  async listPublic() {
    const rows = await this.db.category.findMany({
      where: { status: "ACTIVE" },
      include: this.include,
      orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
    });
    const visible = new Set(rows.map((c) => c.id));
    const shown = rows.filter((c) => !c.parentId || visible.has(c.parentId));
    return shown.map((c) => ({
      ...serializeCategory(c),
      productCount:
        c._count.products +
        shown.filter((child) => child.parentId === c.id).reduce((n, child) => n + child._count.products, 0),
    }));
  }

  // ─── Public: find one ───────────────────────────────────────

  async findBySlug(slug: string) {
    const cat = await this.db.category.findUnique({
      where: { slug },
      include: this.include,
    });
    if (!cat || cat.status !== "ACTIVE")
      throw new NotFoundException("Category not found");
    return serializeCategory(cat);
  }
}
