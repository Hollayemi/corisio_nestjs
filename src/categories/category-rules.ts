import { BadRequestException } from "@nestjs/common";
import type { DatabaseService } from "../database/database.service.js";

/**
 * Categories belong to the platform and are two levels deep: a parent ("Meat") and the
 * sub-categories under it ("Beef"). Stores only choose from them.
 */
export async function assertCategoryForProduct(db: DatabaseService, categoryId: string) {
  const category = await db.category.findUnique({
    where: { id: categoryId },
    include: { parent: true, children: { where: { status: "ACTIVE" }, select: { id: true } } },
  });
  if (!category || category.status !== "ACTIVE" || (category.parent && category.parent.status !== "ACTIVE")) {
    throw new BadRequestException("Choose an available category");
  }
  if (category.children.length > 0) {
    throw new BadRequestException(`Choose one of the sub-categories of ${category.name}`);
  }
}

/** Records that a store sells in this category, which the "stores by category" filter uses. */
export function linkStoreCategory(db: DatabaseService, storeId: string, categoryId: string) {
  return db.storeCategory.upsert({
    where: { storeId_categoryId: { storeId, categoryId } },
    create: { storeId, categoryId },
    update: {},
  });
}
