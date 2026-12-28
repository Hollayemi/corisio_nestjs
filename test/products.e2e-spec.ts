import { Test } from "@nestjs/testing";
import { ValidationPipe } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { CloudinaryService } from "../src/cloudinary/cloudinary.js";
import { DatabaseService } from "../src/database/database.service.js";
import { EmailSender } from "../src/notification/email/email-sender.js";
import { PaystackService } from "../src/payments/paystack.service.js";
import { OrderAlertsService } from "../src/order-alerts/order-alerts.service.js";

const run = Date.now().toString(36);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let app: NestExpressApplication;
let db: DatabaseService;
let token: string;
let storeId: string;
let parentId: string;
let childId: string;

beforeAll(async () => {
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CloudinaryService)
    .useValue({ upload: async () => "https://img.test/a.png", uploadMany: async (f: unknown[]) => f.map(() => "https://img.test/a.png") })
    .overrideProvider(PaystackService)
    .useValue({
      verify: async () => {
        throw Object.assign(new Error("no such transaction"), { isAxiosError: true, response: { status: 404 } });
      },
      initialize: async (p: { reference: string }) => ({ authorizationUrl: "https://pay.test", accessCode: "a", reference: p.reference }),
    })
    .overrideProvider(EmailSender)
    .useValue({ isConfigured: () => false, send: async () => ({ ok: true }) })
    .compile();
  app = module.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  await app.init();
  db = app.get(DatabaseService);

  const email = `products-${run}@example.com`;
  const reg = await api("post", "/auth/register").send({ name: "Owner P", email, password: "Passw0rd!", accountType: "CUSTOMER" }).expect(201);
  token = reg.body.data.accessToken;
  const made = await api("post", "/auth/stores")
    .send({ name: `Products ${run}`, email: "s@example.com", phone: "08012345678", address: "1 Road", region: "Abuja", latitude: 9, longitude: 7 })
    .expect(201);
  token = made.body.data?.accessToken ?? token;
  storeId = (await db.storeMember.findFirstOrThrow({ where: { user: { email } } })).storeId;

  const parent = await db.category.create({ data: { name: `Meat ${run}`, slug: `meat-${run}` } });
  parentId = parent.id;
  childId = (await db.category.create({ data: { name: `Beef ${run}`, slug: `beef-${run}`, parentId } })).id;
});

afterAll(() => app?.close());

function api(method: "get" | "post" | "patch" | "delete", path: string) {
  const r = request(app.getHttpServer())[method](`/api${path}`);
  return token ? r.set("authorization", `Bearer ${token}`) : r;
}

/** The fields the product form sends, as multipart text. */
function create(name: string, categoryId: string, tags: string[] = []) {
  let r = api("post", "/admin/inventory")
    .field("variantOption", "NONE")
    .field("name", name)
    .field("categoryId", categoryId)
    .field("unitType", "kg")
    .field("unitPrice", "1500")
    .field("weight", "1.5")
    .field("reorderLevel", "0")
    .field("status", "ACTIVE")
    .field("stock", "10");
  for (const t of tags) r = r.field("tags", t);
  return r.attach("images", PNG, "a.png");
}

describe("store products", () => {
  it("can be created in a platform sub-category without any setup", async () => {
    const res = await create("Fresh beef", childId, ["Chilled"]);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ categoryId: childId, unitPrice: 1500, stock: 10, tags: ["Chilled"] });
  });

  it("must go in the sub-category when a category has them", async () => {
    const res = await create("Loose meat", parentId).expect(400);
    expect(JSON.stringify(res.body)).toContain("sub-categories");
  });

  it("can be found under the parent category, and edited with a new picture", async () => {
    const list = await api("get", `/admin/inventory?category=meat-${run}`).expect(200);
    const [product] = list.body.data.items;
    expect(product.name).toBe("Fresh beef");
    const res = await api("patch", `/admin/inventory/${product.id}`)
      .field("name", "Prime beef")
      .field("unitPrice", "2000")
      .field("tags", "Frozen")
      .attach("images", PNG, "b.png")
      .expect(200);
    expect(res.body.data).toMatchObject({ name: "Prime beef", unitPrice: 2000, tags: ["Frozen"] });
  });

  it("leaves category management to the platform", async () => {
    await api("post", "/super-admin/categories").send({ name: "Mine" }).expect(403);
    await api("post", "/admin/inventory/categories").send({ name: "Mine" }).expect(404);
    const names = (await api("get", "/catalog/categories").expect(200)).body.data;
    expect(names.find((c: { id: string }) => c.id === childId)).toMatchObject({ parentId });
    expect(names.find((c: { id: string }) => c.id === parentId).productCount).toBe(1);

    await db.user.update({ where: { email: `products-${run}@example.com` }, data: { role: "SUPER_ADMIN" } });
    await api("post", "/super-admin/categories").send({ name: `Deep ${run}`, parentId: childId }).expect(400);
    await api("delete", `/super-admin/categories/${parentId}`).expect(400);
    const spare = await api("post", "/super-admin/categories").send({ name: `Spare ${run}` }).expect(201);
    await api("delete", `/super-admin/categories/${spare.body.data.id}`).expect(200);
  });

  it("lets two products share a name", async () => {
    await create("Same name", childId).expect(201);
    await create("Same name", childId).expect(201);
  });
});

describe("commission, selling out and bulk import", () => {
  let n = 0;
  const csv = (text: string, dryRun = false, extra: Record<string, string> = {}) => {
    let r = api("post", "/admin/inventory/import").field("dryRun", String(dryRun));
    for (const [k, v] of Object.entries(extra)) r = r.field(k, v);
    return r.attach("file", Buffer.from(text), "stock.csv");
  };
  const product = async (stock: number, categoryId = childId) => {
    const res = await create(`Stocked ${run} ${++n}`, categoryId).expect(201);
    const id = res.body.data.id as string;
    await db.product.update({ where: { id }, data: { stock, status: "ACTIVE" } });
    return id;
  };
  const buy = (productId: string, quantity: number) =>
    api("post", "/orders").send({ storeId, items: [{ productId, quantity }], phone: "08012345678", deliveryMethod: "PICKUP" });

  beforeAll(async () => {
    await db.store.update({ where: { id: storeId }, data: { status: "ACTIVE", commissionRate: null } });
  });

  it("charges each line at its category's rate unless the store has its own", async () => {
    await db.category.update({ where: { id: parentId }, data: { commissionRate: 8 } });
    const other = await db.category.create({ data: { name: `Grain ${run}`, slug: `grain-${run}`, commissionRate: 2 } });
    const meat = await product(10);
    const grain = await product(10, other.id);

    const res = await api("post", "/orders")
      .send({ storeId, items: [{ productId: meat, quantity: 1 }, { productId: grain, quantity: 1 }], phone: "08012345678", deliveryMethod: "PICKUP" })
      .expect(201);
    const order = await db.order.findUniqueOrThrow({ where: { id: res.body.data.id }, include: { items: true } });
    expect(order.items.map((i) => Number(i.commissionRate)).sort()).toEqual([2, 8]);
    expect(Number(order.commissionRate)).toBe(5);
    expect(Number(order.commissionAmount)).toBeCloseTo(Number(order.subtotal) * 0.05, 2);

    await db.store.update({ where: { id: storeId }, data: { commissionRate: 1 } });
    const again = await buy(meat, 1).expect(201);
    expect(Number((await db.order.findUniqueOrThrow({ where: { id: again.body.data.id } })).commissionRate)).toBe(1);
  });

  it("parks a sold-out product as Unconfirmed until the store decides", async () => {
    const id = await product(2);
    await buy(id, 2).expect(201);
    const row = () => db.product.findUniqueOrThrow({ where: { id } });
    expect((await row()).status).toBe("UNCONFIRMED");
    await api("get", `/catalog/products/${(await row()).slug}`).expect(404);

    await app.get(OrderAlertsService).stockDropped([{ productId: id, taken: 2 }]);
    const bell = await db.notification.findFirst({
      where: { channel: "IN_APP", subject: { startsWith: "Out of stock" }, metadata: { path: ["productId"], equals: id } },
    });
    expect(bell).not.toBeNull();

    await api("patch", `/admin/inventory/${id}`).field("status", "UNCONFIRMED").expect(200);
    await api("post", `/admin/inventory/${id}/stock`).send({ delta: 1.5, reason: "restock" }).expect(400);
    const restocked = await api("post", `/admin/inventory/${id}/stock`).send({ delta: 5, reason: "restock" }).expect(201);
    expect(restocked.body.data).toMatchObject({ stock: 5, status: "ACTIVE" });
    await api("patch", `/admin/inventory/${id}`).field("status", "UNCONFIRMED").expect(400);
  });

  it("goes back on sale when the unpaid order that emptied it is replaced", async () => {
    const id = await product(1);
    await buy(id, 1).expect(201);
    await db.order.updateMany({ where: { storeId, status: "PENDING" }, data: { placedAt: new Date(Date.now() - 120_000) } });
    const other = await product(5);
    await buy(other, 1).expect(201);
    expect(await db.product.findUniqueOrThrow({ where: { id } })).toMatchObject({ stock: 1, status: "ACTIVE" });
  });

  const header = "Name,Category,Subcategory,Price,Qty,SKU,Image URL\n";

  it("previews an import without saving, then creates and updates by SKU", async () => {
    const file =
      header +
      `Goat leg ${run},Meat ${run},Beef ${run},"₦1,500",10,GOAT-${run},https://example.com/g.jpg\n` +
      `Ox tail ${run},,Beef ${run},900,0,,\n` +
      `Broken ${run},Meat ${run},,abc,1.5,,\n`;
    const before = await db.product.count({ where: { storeId } });
    const preview = await csv(file, true).expect(201);
    expect(preview.body.data).toMatchObject({ total: 3, toCreate: 2, toUpdate: 0, drafts: 1 });
    expect(preview.body.data.errors).toHaveLength(1);
    expect(preview.body.data.errors[0]).toMatchObject({ row: 4 });
    expect(await db.product.count({ where: { storeId } })).toBe(before);

    await csv(file).expect(201);
    const goat = await db.product.findFirstOrThrow({ where: { storeId, sku: `GOAT-${run}` } });
    expect(goat).toMatchObject({ stock: 10, status: "ACTIVE", categoryId: childId });
    expect(Number(goat.unitPrice)).toBe(1500);
    expect((await db.product.findFirstOrThrow({ where: { storeId, name: `Ox tail ${run}` } })).status).toBe("DRAFT");

    await csv(`sku,stock\nGOAT-${run},0\n`).expect(201);
    expect(await db.product.findUniqueOrThrow({ where: { id: goat.id } })).toMatchObject({
      name: `Goat leg ${run}`, stock: 0, status: "UNCONFIRMED",
    });
  });

  it("refuses files it can't read", async () => {
    await api("post", "/admin/inventory/import").attach("file", Buffer.from("x"), "stock.pdf").expect(400);
    await csv("price\n5\n").expect(400);
  });
});
