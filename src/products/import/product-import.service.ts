import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "crypto";
import { DatabaseService } from "../../database/database.service.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { ProductStatus } from "../../generated/prisma/enums.js";
import { slugify } from "../../common/utils/slug.util.js";
import { resolveStoreProductStatus } from "../products.service.js";
import { parseAmount, parseImportFile, type ImportRow } from "./parse.js";

export type ImportOptions = { dryRun: boolean; publishWithoutImages: boolean };

type Item = {
  line: number;
  name: string;
  existingId?: string;
  categoryId?: string;
  price?: number;
  stock?: number;
  unit?: string;
  sku?: string;
  description?: string;
  reorderLevel?: number;
  weight?: number;
  tags?: string[];
  image?: string;
};

type Existing = {
  id: string;
  sku: string;
  name: string;
  status: ProductStatus;
  stock: number;
  variantOption: string;
};

const MAX_PRICE = 100_000_000;

@Injectable()
export class ProductImportService {
  constructor(
    private db: DatabaseService,
    private config: ConfigService,
  ) {}

  /**
   * Creates and updates many products from a spreadsheet. A row whose SKU is already in the
   * store updates that product (only the cells that are filled in); any other row is a new
   * product. Rows with problems are reported and left out. With `dryRun` nothing is saved.
   */
  async run(storeId: string, file: { buffer: Buffer; originalname: string }, options: ImportOptions) {
    const rows = await parseImportFile(file.buffer, file.originalname);
    const { items, errors, existing } = await this.check(storeId, rows);

    const toCreate = items.filter((i) => !i.existingId);
    const toUpdate = items.filter((i) => i.existingId);
    const report = {
      dryRun: options.dryRun,
      total: rows.length,
      toCreate: toCreate.length,
      toUpdate: toUpdate.length,
      // New products with no picture wait as drafts unless the store says otherwise
      drafts: options.publishWithoutImages ? 0 : toCreate.filter((i) => !i.image).length,
      errors,
    };
    if (!options.dryRun && items.length) {
      await this.save(storeId, toCreate, toUpdate, existing, options);
    }
    return report;
  }

  private async check(storeId: string, rows: ImportRow[]) {
    const [categories, products] = await Promise.all([
      this.db.category.findMany({ select: { id: true, name: true, slug: true, parentId: true, status: true } }),
      this.db.product.findMany({
        where: { storeId },
        select: { id: true, sku: true, name: true, status: true, stock: true, variantOption: true },
      }),
    ]);

    const byId = new Map(categories.map((c) => [c.id, c]));
    const byName = new Map(categories.flatMap((c) => [[c.name.toLowerCase(), c], [c.slug, c]]));
    const hasChildren = new Set(categories.filter((c) => c.status === "ACTIVE").map((c) => c.parentId));
    const bySku = new Map(products.map((p) => [p.sku.toLowerCase(), p]));
    const skuByName = new Map(products.map((p) => [p.name.toLowerCase(), p.sku]));

    const items: Item[] = [];
    const errors: { row: number; name: string; messages: string[] }[] = [];
    const seenSkus = new Map<string, number>();

    for (const { line, values } of rows) {
      const problems: string[] = [];
      const old = values.sku ? bySku.get(values.sku.toLowerCase()) : undefined;
      const item: Item = { line, name: values.name ?? old?.name ?? "", existingId: old?.id };

      if (values.sku) {
        const first = seenSkus.get(values.sku.toLowerCase());
        if (first) problems.push(`SKU "${values.sku}" is already on row ${first}`);
        else seenSkus.set(values.sku.toLowerCase(), line);
        if (values.sku.length > 60) problems.push("SKU is longer than 60 characters");
        item.sku = values.sku;
      }
      if (!old && item.name.length < 2) problems.push("Name is required (at least 2 characters)");
      if (item.name.length > 200) problems.push("Name is longer than 200 characters");
      if (!values.sku && values.name && skuByName.has(values.name.toLowerCase())) {
        problems.push(`You already sell this. To update it, put its SKU (${skuByName.get(values.name.toLowerCase())}) in the sku column`);
      }

      const wanted = values.subcategory ?? values.category;
      if (wanted) {
        const category = byName.get(wanted.toLowerCase());
        const parent = category?.parentId ? byId.get(category.parentId) : undefined;
        if (!category || category.status !== "ACTIVE" || (parent && parent.status !== "ACTIVE")) {
          problems.push(`There is no category called "${wanted}"`);
        } else if (hasChildren.has(category.id)) {
          problems.push(`Put one of the sub-categories of ${category.name} in the subcategory column`);
        } else if (values.subcategory && values.category) {
          if (parent && byName.get(values.category.toLowerCase())?.id === parent.id) item.categoryId = category.id;
          else problems.push(`"${values.subcategory}" is not a sub-category of "${values.category}"`);
        } else {
          item.categoryId = category.id;
        }
      } else if (!old) {
        problems.push("Category is required");
      }

      if (values.price !== undefined) {
        const price = parseAmount(values.price);
        if (!(price > 0 && price <= MAX_PRICE)) problems.push(`Price "${values.price}" is not a valid amount`);
        else item.price = Math.round(price * 100) / 100;
      } else if (!old) {
        problems.push("Price is required");
      }

      const whole = (text: string | undefined, label: string) => {
        if (text === undefined) return undefined;
        const n = parseAmount(text);
        if (Number.isInteger(n) && n <= 1_000_000) return n;
        problems.push(`${label} "${text}" must be a whole number`);
        return undefined;
      };
      item.stock = whole(values.stock, "Stock");
      item.reorderLevel = whole(values.reorder_level, "Reorder level");

      if (values.weight !== undefined) {
        const weight = parseAmount(values.weight);
        if (!(weight >= 0 && weight <= 1_000_000)) problems.push(`Weight "${values.weight}" is not a number`);
        else item.weight = weight;
      }
      if (old && old.variantOption === "PARENT" && (item.price !== undefined || item.stock !== undefined)) {
        problems.push("This product has variants. Change their price and stock on the product itself");
      }

      item.unit = values.unit?.slice(0, 30);
      item.description = values.description?.slice(0, 5000);
      item.tags = values.tags?.split(/[;,]/).map((t) => t.trim()).filter(Boolean).slice(0, 20);
      if (values.image_url) {
        const image = this.hostedImage(values.image_url);
        if (image) item.image = image;
        else problems.push("image_url must be a full https:// link to a picture");
      }

      if (problems.length) errors.push({ row: line, name: item.name, messages: problems });
      else items.push(item);
    }

    return { items, errors, existing: new Map<string, Existing>(products.map((p) => [p.id, p])) };
  }

  /**
   * The website only shows pictures served by Cloudinary, so other links are delivered
   * through Cloudinary's fetch URL, which copies the picture the first time it's viewed.
   */
  private hostedImage(link: string): string | null {
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" || link.length > 1000) return null;
    const cloud = this.config.get<string>("CLOUDINARY_CLOUD_NAME");
    if (!cloud || url.hostname === "res.cloudinary.com") return url.href;
    return `https://res.cloudinary.com/${cloud}/image/fetch/f_auto,q_auto/${encodeURIComponent(url.href)}`;
  }

  private async save(
    storeId: string,
    toCreate: Item[],
    toUpdate: Item[],
    existing: Map<string, Existing>,
    options: ImportOptions,
  ) {
    const settings = await this.db.platformSettings.findUnique({
      where: { id: "platform" },
      select: { productModeration: true },
    });
    const liveStatus = resolveStoreProductStatus("ACTIVE", null, settings?.productModeration === "MODERATED")!;
    const price = (n: number) => new Prisma.Decimal(n);

    // Product links are unique across the marketplace
    const bases = toCreate.map((i) => slugify(i.name) || "product");
    const taken = new Set(
      (await this.db.product.findMany({ where: { slug: { in: bases } }, select: { slug: true } })).map((p) => p.slug),
    );
    const skus = new Set([...existing.values()].map((p) => p.sku.toLowerCase()));
    for (const i of toCreate) if (i.sku) skus.add(i.sku.toLowerCase());

    // All or nothing, so a failed import can simply be run again
    await this.db.$transaction(
      async (tx) => {
        const movements: Prisma.StockMovementCreateManyInput[] = [];
        const reserve = async (name: string, by: number) => {
          const counter = await tx.counter.upsert({
            where: { storeId_name: { storeId, name } },
            create: { storeId, name, value: by },
            update: { value: { increment: by } },
          });
          return counter.value - by + 1;
        };

        if (toCreate.length) {
          let code = await reserve("product_code", toCreate.length);
          let skuNumber = await reserve("product_sku", toCreate.length);
          const data = toCreate.map((item, n) => {
            let slug = bases[n];
            if (taken.has(slug)) slug = `${slug}-${randomBytes(4).toString("hex")}`;
            taken.add(slug);

            let sku = item.sku;
            while (!sku) {
              const next = `SKU-${String(skuNumber++).padStart(6, "0")}`;
              if (!skus.has(next.toLowerCase())) sku = next;
            }

            const stock = item.stock ?? 0;
            let status: ProductStatus = item.image || options.publishWithoutImages ? liveStatus : "DRAFT";
            if (status === "ACTIVE" && stock === 0) status = "UNCONFIRMED";

            return {
              storeId,
              code: `PRD-${String(code++).padStart(4, "0")}`,
              name: item.name,
              slug,
              sku,
              categoryId: item.categoryId!,
              unitType: item.unit ?? "piece",
              unitPrice: price(item.price!),
              stock,
              reorderLevel: item.reorderLevel ?? 5,
              weight: item.weight != null ? price(item.weight) : null,
              description: item.description ?? null,
              tags: item.tags ?? [],
              images: item.image ? [item.image] : [],
              status,
            };
          });
          const created = await tx.product.createManyAndReturn({ data, select: { id: true, stock: true } });
          for (const p of created) {
            if (p.stock) movements.push({ storeId, productId: p.id, delta: p.stock, reason: "import" });
          }
        }

        for (const item of toUpdate) {
          const old = existing.get(item.existingId!)!;
          let status: ProductStatus | undefined;
          if (item.stock !== undefined && item.stock !== old.stock) {
            movements.push({ storeId, productId: old.id, delta: item.stock - old.stock, reason: "import" });
            if (old.status === "ACTIVE" && item.stock === 0) status = "UNCONFIRMED";
            if (old.status === "UNCONFIRMED" && item.stock > 0) status = "ACTIVE";
          }
          await tx.product.update({
            where: { id: old.id },
            data: {
              // The link (slug) stays, so shared links keep working
              name: item.name || undefined,
              categoryId: item.categoryId,
              unitType: item.unit,
              unitPrice: item.price !== undefined ? price(item.price) : undefined,
              stock: item.stock,
              reorderLevel: item.reorderLevel,
              weight: item.weight !== undefined ? price(item.weight) : undefined,
              description: item.description,
              tags: item.tags,
              images: item.image ? [item.image] : undefined,
              status,
            },
          });
        }

        if (movements.length) await tx.stockMovement.createMany({ data: movements });
        const categoryIds = new Set([...toCreate, ...toUpdate].flatMap((i) => (i.categoryId ? [i.categoryId] : [])));
        await tx.storeCategory.createMany({
          data: [...categoryIds].map((categoryId) => ({ storeId, categoryId })),
          skipDuplicates: true,
        });
      },
      { timeout: 25_000 },
    );
  }
}
