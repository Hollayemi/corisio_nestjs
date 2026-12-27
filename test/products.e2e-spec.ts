import { Test } from "@nestjs/testing";
import { ValidationPipe } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { CloudinaryService } from "../src/cloudinary/cloudinary.js";
import { DatabaseService } from "../src/database/database.service.js";
import { EmailZohoAdapter } from "../src/notification/channels/email-zoho.adapter.js";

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
    .overrideProvider(EmailZohoAdapter)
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
