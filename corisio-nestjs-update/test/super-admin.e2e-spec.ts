/**
 * End-to-end tests for /api/super-admin/*: real guards, validation pipe, response
 * envelope and a real Postgres. Writes test rows, so it ONLY runs when
 * SA_E2E_DATABASE_URL points at a LOCAL database that already has the migrations:
 *
 *   SA_E2E_DATABASE_URL=postgresql://user:pw@localhost:5432/corisio_test npm run test:e2e
 */
import { Test } from "@nestjs/testing";
import { INestApplication, Logger, ValidationPipe } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import request from "supertest";

const url = process.env.SA_E2E_DATABASE_URL;
const local = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);

describe.skipIf(!local)("super-admin API (e2e)", () => {
  let app: INestApplication;
  let db: any;
  let jwt: JwtService;
  const run = Date.now().toString(36);
  const ids: Record<string, string> = {};
  const paystack = { verify: vi.fn(), confirmPayment: vi.fn() };

  const tokenFor = (key: string) =>
    jwt.sign({ id: ids[key], sid: null, role: "x", memberships: {} });
  const api = (key: string) => ({
    get: (p: string) => request(app.getHttpServer()).get(`/api${p}`).set("Authorization", `Bearer ${tokenFor(key)}`),
    post: (p: string) => request(app.getHttpServer()).post(`/api${p}`).set("Authorization", `Bearer ${tokenFor(key)}`),
    patch: (p: string) => request(app.getHttpServer()).patch(`/api${p}`).set("Authorization", `Bearer ${tokenFor(key)}`),
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.JWT_SECRET ||= "e2e-secret";
    process.env.PAYSTACK_SECRET_KEY ||= "sk_test_x";
    const { AppModule } = await import("../src/app.module.js");
    const { DatabaseService } = await import("../src/database/database.service.js");
    const { PaystackService } = await import("../src/payments/paystack.service.js");
    const { ResponseInterceptor } = await import("../src/common/interceptors/response.interceptor.js");
    const { HttpExceptionFilter } = await import("../src/common/filters/http-exception.filters.js");

    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PaystackService).useValue(paystack)
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix("api");
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new HttpExceptionFilter(new Logger()));
    await app.init();
    db = app.get(DatabaseService);
    jwt = app.get(JwtService);

    // Make the suite re-runnable on the same (throwaway, local) database.
    await db.platformSettings.deleteMany();
    await db.order.updateMany({ data: { commissionRate: null, commissionAmount: null } });

    const mk = async (key: string, role: string, extra: object = {}) => {
      ids[key] = (await db.user.create({
        data: { name: `E2E ${key}`, email: `${key}-${run}@e2e.test`, role, ...extra },
      })).id;
    };
    await mk("superadmin", "SUPER_ADMIN");
    await mk("admin", "ADMIN");
    await mk("finance", "FINANCE");
    await mk("support", "SUPPORT");
    await mk("moderator", "MODERATOR");
    await mk("storeuser", "HAS_STORE");
    await mk("customer", "CUSTOMER");
    await mk("customer2", "CUSTOMER");
    await mk("owner", "HAS_STORE");

    const cat = await db.category.create({ data: { name: `E2E Cat ${run}`, slug: `e2e-cat-${run}` } });
    ids.cat = cat.id;
    const store = await db.store.create({
      data: { slug: `e2e-store-${run}`, name: `E2E Store ${run}`, email: `s-${run}@e2e.test`, phone: "0800" },
    });
    ids.store = store.id;
    await db.storeMember.create({ data: { storeId: store.id, userId: ids.owner, role: "OWNER" } });
    const mkProduct = async (key: string, status: string) => {
      ids[key] = (await db.product.create({
        data: {
          storeId: store.id, code: `c-${key}-${run}`, name: `Product ${key}`, slug: `p-${key}-${run}`,
          categoryId: cat.id, sku: `sku-${key}-${run}`, unitType: "pc", unitPrice: 1000, images: [], status,
        },
      })).id;
    };
    await mkProduct("pPending", "PENDING_REVIEW");
    await mkProduct("pPending2", "PENDING_REVIEW");
    const order = await db.order.create({
      data: {
        storeId: store.id, orderNumber: `E2E-${run}`, userId: ids.customer, subtotal: 5000, total: 5000,
        deliveryType: "PICKUP", receiverPhone: "0800", receiverName: "Cust",
      },
    });
    ids.order = order.id;
    const mkPay = async (key: string) => {
      ids[key] = (await db.payment.create({
        data: { storeId: store.id, orderId: order.id, userId: ids.customer, provider: "PAYSTACK", providerRef: `ref-${key}-${run}`, amount: 5000 },
      })).id;
    };
    await mkPay("payMismatch");
    await mkPay("payFailed");
    await mkPay("payOk");
  });

  afterAll(async () => {
    await app?.close();
  });

  // ─── Access control ──────────────────────────────────────

  describe("access control", () => {
    it("rejects requests without a token", async () => {
      await request(app.getHttpServer()).get("/api/super-admin/users").expect(401);
    });

    it.each(["customer", "storeuser", "owner"])("refuses %s accounts on every area", async (who) => {
      for (const path of ["/super-admin/overview", "/super-admin/users", "/super-admin/stores", "/super-admin/settings", "/super-admin/activity-logs"]) {
        await api(who).get(path).expect(403);
      }
    });

    it("gives each staff role only its own permissions", async () => {
      await api("support").get("/super-admin/users").expect(200);
      await api("support").get("/super-admin/transactions").expect(403);
      await api("support").get("/super-admin/settings").expect(403);
      await api("finance").get("/super-admin/transactions").expect(200);
      await api("finance").get("/super-admin/users").expect(403);
      await api("moderator").get("/super-admin/products").expect(200);
      await api("moderator").get("/super-admin/transactions").expect(403);
      await api("admin").get("/super-admin/settings").expect(200);
    });

    it("blocks a write when the role only has the view permission", async () => {
      await api("support").patch(`/super-admin/users/${ids.customer2}/status`).send({ status: "suspended", reason: "testing perms" }).expect(403);
      await api("admin").patch("/super-admin/settings").send({ commissionPercent: 5, reason: "not allowed" }).expect(403);
    });

    it("locks out an admin the moment their account is deactivated", async () => {
      await db.user.update({ where: { id: ids.moderator }, data: { isActive: false } });
      await api("moderator").get("/super-admin/products").expect(401);
      await db.user.update({ where: { id: ids.moderator }, data: { isActive: true } });
    });
  });

  // ─── Users ───────────────────────────────────────────────

  describe("users", () => {
    it("lists customers only, paginated, with the standard envelope", async () => {
      const res = await api("support").get(`/super-admin/users?search=${run}&perPage=1&page=1`).expect(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({ page: 1, perPage: 1 });
      expect(res.body.data.total).toBe(2); // customer + customer2, never staff or owners
      expect(res.body.data.items).toHaveLength(1);
      expect(res.body.data.items[0]).not.toHaveProperty("passwordHash");
    });

    it("computes order stats for the page", async () => {
      const res = await api("support").get(`/super-admin/users?search=customer-${run}`).expect(200);
      const row = res.body.data.items.find((u: any) => u.id === ids.customer);
      expect(row).toMatchObject({ totalOrders: 1, totalSpent: 5000, status: "active" });
    });

    it("rejects an unknown status and bad paging", async () => {
      await api("support").get("/super-admin/users?status=nope").expect(400);
      await api("support").get("/super-admin/users?perPage=5000").expect(400);
      await api("support").get("/super-admin/users?bogus=1").expect(400);
    });

    it("suspending needs a reason, is audited, and is atomic", async () => {
      const path = `/super-admin/users/${ids.customer2}/status`;
      await api("admin").patch(path).send({ status: "suspended" }).expect(400);
      await api("admin").patch(path).send({ status: "suspended", reason: "abc" }).expect(400);
      await api("admin").patch(path).send({ status: "weird", reason: "long enough reason" }).expect(400);

      const ok = await api("admin").patch(path).send({ status: "suspended", reason: "Chargeback abuse" }).expect(200);
      expect(ok.body.data).toMatchObject({ status: "suspended", statusReason: "Chargeback abuse" });
      const u = await db.user.findUnique({ where: { id: ids.customer2 } });
      expect(u).toMatchObject({ customerStatus: "SUSPENDED", isActive: false });

      const log = await db.auditLog.findFirst({ where: { entityId: ids.customer2, action: "user.suspend" } });
      expect(log).toMatchObject({ actorId: ids.admin, reason: "Chargeback abuse" });

      await api("admin").patch(path).send({ status: "suspended", reason: "Chargeback abuse" }).expect(409);
      await api("admin").patch(path).send({ status: "active" }).expect(200);
      expect((await db.user.findUnique({ where: { id: ids.customer2 } })).isActive).toBe(true);
    });

    it("never lets staff or owners be changed through the customer endpoint", async () => {
      await api("admin").patch(`/super-admin/users/${ids.support}/status`).send({ status: "blocked", reason: "should not work" }).expect(404);
      await api("admin").patch(`/super-admin/users/${ids.owner}/status`).send({ status: "blocked", reason: "should not work" }).expect(404);
    });
  });

  // ─── Store owners and stores ─────────────────────────────

  describe("stores and owners", () => {
    it("lists owners with their store count", async () => {
      const res = await api("support").get(`/super-admin/store-owners?search=owner-${run}`).expect(200);
      expect(res.body.data.items[0]).toMatchObject({ id: ids.owner, storesCount: 1 });
    });

    it("moves a store through pending -> approved with checks on every step", async () => {
      await api("moderator").post(`/super-admin/stores/${ids.store}/approve`).expect(403);
      await api("admin").post(`/super-admin/stores/${ids.store}/reject`).send({}).expect(400);
      await api("admin").patch(`/super-admin/stores/${ids.store}/status`).send({ status: "suspended", reason: "too early to suspend" }).expect(409);

      // approval now needs every required document approved first
      await api("admin").post(`/super-admin/stores/${ids.store}/approve`).expect(409);
      for (const type of ["CAC_CERTIFICATE", "OWNER_ID", "PROOF_OF_ADDRESS"]) {
        await db.storeDocument.create({
          data: {
            storeId: ids.store, type, status: "APPROVED", fileName: "d.pdf", mimeType: "application/pdf", sizeBytes: 10,
            storageKey: `k-${type}-${run}`, storageResourceType: "image", uploadedById: ids.owner,
          },
        });
      }
      await db.store.update({ where: { id: ids.store }, data: { verificationState: "IN_REVIEW" } });
      const ok = await api("admin").post(`/super-admin/stores/${ids.store}/approve`).expect(201);
      expect(ok.body.data.status).toBe("approved");
      await api("admin").post(`/super-admin/stores/${ids.store}/approve`).expect(409);
      await api("admin").post(`/super-admin/stores/${ids.store}/reject`).send({ reason: "Already approved store" }).expect(409);
    });

    it("suspends and restores a store, keeping history", async () => {
      await api("admin").patch(`/super-admin/stores/${ids.store}/status`).send({ status: "suspended" }).expect(400);
      await api("admin").patch(`/super-admin/stores/${ids.store}/status`).send({ status: "suspended", reason: "Fake listings reported" }).expect(200);
      await api("admin").patch(`/super-admin/stores/${ids.store}/status`).send({ status: "approved" }).expect(200);
      const detail = await api("admin").get(`/super-admin/stores/${ids.store}`).expect(200);
      expect(detail.body.data.statusHistory.length).toBeGreaterThanOrEqual(3);
      expect(detail.body.data.statusHistory.some((h: any) => h.reason === "Fake listings reported")).toBe(true);
    });

    it("suspending an owner suspends their live stores, and reactivating restores them", async () => {
      const res = await api("admin").patch(`/super-admin/store-owners/${ids.owner}/status`).send({ status: "blocked", reason: "Fraud investigation" }).expect(200);
      expect(res.body.data.status).toBe("blocked");
      expect(await db.store.findUnique({ where: { id: ids.store } })).toMatchObject({ status: "SUSPENDED", suspendedViaOwner: true });

      await api("admin").patch(`/super-admin/store-owners/${ids.owner}/status`).send({ status: "active" }).expect(200);
      expect(await db.store.findUnique({ where: { id: ids.store } })).toMatchObject({ status: "ACTIVE", suspendedViaOwner: false });
    });
  });

  // ─── Products and categories ─────────────────────────────

  describe("products and categories", () => {
    it("approves and rejects pending products, with reasons and permissions", async () => {
      await api("finance").post(`/super-admin/products/${ids.pPending}/approve`).expect(403);
      const ok = await api("moderator").post(`/super-admin/products/${ids.pPending}/approve`).expect(201);
      expect(ok.body.data.status).toBe("published");
      await api("moderator").post(`/super-admin/products/${ids.pPending}/approve`).expect(409);

      await api("moderator").post(`/super-admin/products/${ids.pPending2}/reject`).send({}).expect(400);
      const rej = await api("moderator").post(`/super-admin/products/${ids.pPending2}/reject`).send({ reason: "Blurry photos" }).expect(201);
      expect(rej.body.data.status).toBe("rejected");
      expect((await db.product.findUnique({ where: { id: ids.pPending2 } })).moderationReason).toBe("Blurry photos");
    });

    it("never exposes non-live products through the public catalog", async () => {
      const res = await request(app.getHttpServer()).get(`/api/catalog/products?status=REJECTED&search=Product`);
      const all = JSON.stringify(res.body);
      expect(all).not.toContain(ids.pPending2);
    });

    it("creates categories, blocks duplicates and prevents cycles", async () => {
      const a = await api("moderator").post("/super-admin/categories").send({ name: `Parent ${run}` }).expect(201);
      const b = await api("moderator").post("/super-admin/categories").send({ name: `Child ${run}`, parentId: a.body.data.id }).expect(201);
      expect(b.body.data.parentId).toBe(a.body.data.id);
      await api("moderator").post("/super-admin/categories").send({ name: `Parent ${run}` }).expect(409);
      await api("moderator").patch(`/super-admin/categories/${a.body.data.id}`).send({ parentId: b.body.data.id }).expect(400);
      await api("moderator").patch(`/super-admin/categories/${a.body.data.id}`).send({ parentId: a.body.data.id }).expect(400);
      await api("support").post("/super-admin/categories").send({ name: "Nope" }).expect(403);
      const list = await api("moderator").get("/super-admin/categories").expect(200);
      expect(list.body.data.find((c: any) => c.id === a.body.data.id)).toMatchObject({ productsCount: 0, active: true });
    });
  });

  // ─── Orders and payments ─────────────────────────────────

  describe("orders and payments", () => {
    it("lists orders and shows detail with the commission snapshot", async () => {
      const list = await api("support").get(`/super-admin/orders?search=E2E-${run}`).expect(200);
      expect(list.body.data.items[0]).toMatchObject({ reference: `E2E-${run}`, paymentStatus: "pending", fulfilment: "pickup" });
      await api("support").get("/super-admin/orders?status=out_for_delivery").expect(200);
      await api("support").get("/super-admin/orders?status=garbage").expect(400);
      const d = await api("support").get(`/super-admin/orders/${ids.order}`).expect(200);
      expect(d.body.data).toMatchObject({ total: 5000, commissionRate: null });
    });

    it("verify: provider amount mismatch changes nothing", async () => {
      paystack.verify.mockResolvedValueOnce({ status: "success", amountKobo: 999, paidAt: null, channel: "card" });
      await api("finance").post(`/super-admin/transactions/${ids.payMismatch}/verify`).expect(409);
      expect((await db.payment.findUnique({ where: { id: ids.payMismatch } })).status).toBe("PENDING");
      expect(paystack.confirmPayment).not.toHaveBeenCalled();
    });

    it("verify: provider failure marks a pending payment failed", async () => {
      paystack.verify.mockResolvedValueOnce({ status: "abandoned", amountKobo: 500000, paidAt: null, channel: null });
      const res = await api("finance").post(`/super-admin/transactions/${ids.payFailed}/verify`).expect(201);
      expect(res.body.data.status).toBe("failed");
    });

    it("verify: provider success finalizes once, and a second verify is a no-op", async () => {
      paystack.verify.mockResolvedValue({ status: "success", amountKobo: 500000, paidAt: "2026-12-01T10:00:00Z", channel: "card" });
      paystack.confirmPayment.mockImplementation(async () => {
        await db.payment.update({ where: { id: ids.payOk }, data: { status: "SUCCESS" } });
      });
      const first = await api("finance").post(`/super-admin/transactions/${ids.payOk}/verify`).expect(201);
      expect(first.body.data).toMatchObject({ status: "success" });
      expect(first.body.data.verifiedAt).toBeTruthy();
      expect(paystack.confirmPayment).toHaveBeenCalledTimes(1);

      await api("finance").post(`/super-admin/transactions/${ids.payOk}/verify`).expect(201);
      expect(paystack.confirmPayment).toHaveBeenCalledTimes(1); // not called again
    });

    it("verify: a provider outage is reported, not hidden", async () => {
      await db.payment.update({ where: { id: ids.payFailed }, data: { status: "PENDING" } });
      paystack.verify.mockRejectedValueOnce(new Error("timeout"));
      await api("finance").post(`/super-admin/transactions/${ids.payFailed}/verify`).expect(502);
    });

    it("lists transactions with filters", async () => {
      const res = await api("finance").get(`/super-admin/transactions?search=ref-payOk-${run}&status=success`).expect(200);
      expect(res.body.data.items[0]).toMatchObject({ amount: 5000, status: "success", orderReference: `E2E-${run}` });
    });
  });

  // ─── Settings and activity ───────────────────────────────

  describe("settings and activity logs", () => {
    it("reads defaults, validates, and audits every change", async () => {
      const get = await api("superadmin").get("/super-admin/settings").expect(200);
      expect(get.body.data).toMatchObject({ productModeration: "immediate", currency: "NGN" });

      const path = "/super-admin/settings";
      await api("superadmin").patch(path).send({ commissionPercent: 7.5 }).expect(400); // no reason
      await api("superadmin").patch(path).send({ commissionPercent: 150, reason: "way too high" }).expect(400);
      await api("superadmin").patch(path).send({ commissionPercent: 1.234, reason: "too many decimals" }).expect(400);
      await api("superadmin").patch(path).send({ fulfilmentMethods: [], reason: "no methods at all" }).expect(400);
      await api("superadmin").patch(path).send({ currency: "USD", reason: "unsupported currency" }).expect(400);

      const ok = await api("superadmin").patch(path).send({ commissionPercent: 7.5, productModeration: "moderated", minWithdrawal: 2000, reason: "Q1 pricing" }).expect(200);
      expect(ok.body.data).toMatchObject({ commissionPercent: 7.5, productModeration: "moderated", minWithdrawal: 2000 });
      await api("superadmin").patch(path).send({ commissionPercent: 7.5, reason: "no actual change" }).expect(400);

      const log = await db.auditLog.findFirst({ where: { action: "settings.update" }, orderBy: { createdAt: "desc" } });
      expect(log.reason).toBe("Q1 pricing");
      expect(log.before.commissionPercent).toBe(0);
      expect(log.after.commissionPercent).toBe(7.5);

      await api("superadmin").patch(path).send({ productModeration: "immediate", minWithdrawal: null, reason: "Reset after test" }).expect(200);
    });

    it("lists the activity log, newest first, readable only with audit.view", async () => {
      const res = await api("admin").get("/super-admin/activity-logs?perPage=5").expect(200);
      expect(res.body.data.items.length).toBeGreaterThan(0);
      expect(res.body.data.items[0]).toHaveProperty("actor");
      await api("support").get("/super-admin/activity-logs").expect(403);
    });
  });

  // ─── Overview ────────────────────────────────────────────

  describe("overview", () => {
    it("returns the contract shape with honest nulls", async () => {
      const res = await api("admin").get("/super-admin/overview?period=7d").expect(200);
      const d = res.body.data;
      expect(d.trend).toHaveLength(7);
      expect(d.kpis.totalOrders.value).toBeGreaterThanOrEqual(1);
      expect(d.kpis.gmv.value).toBeGreaterThanOrEqual(5000);
      expect(typeof d.kpis.pendingPayouts.value).toBe("number"); // admins can see payouts
      expect(d.kpis.openTickets).toBeNull();
      expect(d.kpis.platformCommission).toBeNull(); // no order has a commission snapshot yet
      expect(d.queues).toMatchObject({ refundRequests: null });
      expect(typeof d.queues.pendingPayouts).toBe("number");
      expect(d.recentActivity.length).toBeGreaterThan(0);
    });

    it("hides money from roles without payments.view and the feed without audit.view", async () => {
      const d = (await api("support").get("/super-admin/overview").expect(200)).body.data;
      expect(d.kpis.gmv).toBeNull();
      expect(d.recentActivity).toEqual([]);
      const f = (await api("finance").get("/super-admin/overview").expect(200)).body.data;
      expect(f.kpis.gmv.value).toBeGreaterThan(0);
    });

    it("reports commission only from stored snapshots", async () => {
      await db.order.update({ where: { id: ids.order }, data: { commissionRate: 10, commissionAmount: 500 } });
      const d = (await api("admin").get("/super-admin/overview?period=today").expect(200)).body.data;
      expect(d.kpis.platformCommission.value).toBe(500);
    });

    it("validates custom ranges", async () => {
      await api("admin").get("/super-admin/overview?period=custom").expect(400);
      await api("admin").get("/super-admin/overview?period=custom&from=2026-12-10&to=2026-12-01").expect(400);
      await api("admin").get("/super-admin/overview?period=custom&from=2020-01-01&to=2026-12-01").expect(400);
      const ok = await api("admin").get("/super-admin/overview?period=custom&from=2026-12-01&to=2026-12-03").expect(200);
      expect(ok.body.data.trend).toHaveLength(3);
      await api("admin").get("/super-admin/overview?period=nope").expect(400);
    });
  });
});
