/**
 * End-to-end: store verification, commission/earnings ledger, bank account, withdrawals and
 * the platform's payout review. Real guards, validation and Postgres; Paystack and private
 * file storage are faked. Runs only with SA_E2E_DATABASE_URL pointing at a LOCAL database.
 */
import { AdminOrdersService } from "../src/orders/admin-orders.service.js";
import { LedgerService } from "../src/finance/ledger.service.js";
import { bootE2E, e2eEnabled } from "./helpers/boot.js";

const PDF = Buffer.from("%PDF-1.4\n%fake pdf for tests, long enough\n");
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const TEXT = Buffer.from("this is just text pretending to be a pdf");
const ACCOUNT = "0123456789";

describe.skipIf(!e2eEnabled)("store verification, earnings and payouts (e2e)", () => {
  let h: Awaited<ReturnType<typeof bootE2E>>;
  const run = Date.now().toString(36);
  const sid: Record<string, string> = {};

  beforeAll(async () => {
    h = await bootE2E();
    const { db, ids, mkUser } = h;
    await db.platformSettings.deleteMany();

    for (const [k, r] of [
      ["superadmin", "SUPER_ADMIN"], ["admin", "ADMIN"], ["finance", "FINANCE"], ["finance2", "FINANCE"],
      ["support", "SUPPORT"], ["moderator", "MODERATOR"], ["owner", "HAS_STORE"], ["manager", "HAS_STORE"],
      ["stranger", "HAS_STORE"], ["customer", "CUSTOMER"],
    ] as const) await mkUser(k, r, run);

    const mkStore = async (key: string, status: "PENDING" | "ACTIVE") => {
      sid[key] = (await db.store.create({
        data: { slug: `e2e-${key}-${run}`, name: `E2E ${key} ${run}`, email: `${key}-${run}@s.test`, phone: "0800", status },
      })).id;
      await db.storeMember.create({ data: { storeId: sid[key], userId: ids.owner, role: "OWNER" } });
    };
    await mkStore("s1", "PENDING"); // goes through verification
    await mkStore("s2", "PENDING"); // rejected then resubmitted
    await mkStore("s3", "ACTIVE");  // ledger scenarios (hold, refund)
    await db.storeMember.create({ data: { storeId: sid.s1, userId: ids.manager, role: "OPERATIONS_MANAGER" } });
  });
  afterAll(async () => { await h?.app?.close(); });

  const upload = (who: string, store: string, type: string, buf: Buffer, name = "doc.pdf", mime = "application/pdf") =>
    h.api(who).post(`/stores/${sid[store]}/verification/documents`).field("type", type).attach("file", buf, { filename: name, contentType: mime });
  const getV = async (who: string, store: string) => (await h.api(who).get(`/stores/${sid[store]}/verification`).expect(200)).body.data;
  const uploadAll = async (store: string) => {
    await upload("owner", store, "cac_certificate", PDF).expect(201);
    await upload("owner", store, "owner_id", JPG, "id.jpg", "image/jpeg").expect(201);
    await upload("owner", store, "proof_of_address", PDF).expect(201);
  };

  // ─── Verification ────────────────────────────────────────

  describe("verification: owner", () => {
    it("only members can read, and only the owner can change", async () => {
      await h.api("stranger").get(`/stores/${sid.s1}/verification`).expect(403);
      await h.api("manager").get(`/stores/${sid.s1}/verification`).expect(200);
      await upload("manager", "s1", "cac_certificate", PDF).expect(403);
    });

    it("starts with three missing documents", async () => {
      const v = await getV("owner", "s1");
      expect(v).toMatchObject({ storeStatus: "pending", verification: "not_submitted", canSubmit: false });
      expect(v.documents.map((d: any) => [d.type, d.status])).toEqual([
        ["cac_certificate", "missing"], ["owner_id", "missing"], ["proof_of_address", "missing"],
      ]);
      expect(v.documents[0].url).toBeNull();
    });

    it("judges files by their content, not their name or declared type", async () => {
      await upload("owner", "s1", "cac_certificate", TEXT, "fake.pdf", "application/pdf").expect(400);
      await upload("owner", "s1", "passport", PDF).expect(400);
      await h.api("owner").post(`/stores/${sid.s1}/verification/documents`).field("type", "owner_id").expect(400);
    });

    it("uploads, replaces and removes documents; submit needs everything", async () => {
      const first = await upload("owner", "s1", "cac_certificate", PDF).expect(201);
      expect(first.body.data.documents[0]).toMatchObject({ status: "uploaded", mimeType: "application/pdf" });
      expect(first.body.data.documents[0].url).toMatch(/^https:\/\/files\.test\//);

      const oldKey = [...h.files.keys()][0];
      await upload("owner", "s1", "cac_certificate", PDF, "newer.pdf").expect(201);
      await new Promise((r) => setTimeout(r, 30));
      expect(h.files.has(oldKey)).toBe(false); // the replaced file was deleted

      await h.api("owner").post(`/stores/${sid.s1}/verification/submit`).expect(400); // not complete yet
      await upload("owner", "s1", "owner_id", JPG, "id.jpg", "image/jpeg").expect(201);
      await upload("owner", "s1", "proof_of_address", PDF).expect(201);
      expect((await getV("owner", "s1")).canSubmit).toBe(true);

      const removed = await h.api("owner").del(`/stores/${sid.s1}/verification/documents/proof_of_address`).expect(200);
      expect(removed.body.data.canSubmit).toBe(false);
      await upload("owner", "s1", "proof_of_address", PDF).expect(201);
    });

    it("sending for review locks the documents", async () => {
      const res = await h.api("owner").post(`/stores/${sid.s1}/verification/submit`).expect(201);
      expect(res.body.data).toMatchObject({ verification: "in_review", canSubmit: false });
      await upload("owner", "s1", "cac_certificate", PDF).expect(409);
      await h.api("owner").del(`/stores/${sid.s1}/verification/documents/owner_id`).expect(409);
      await h.api("owner").post(`/stores/${sid.s1}/verification/submit`).expect(400);
    });
  });

  describe("verification: platform review", () => {
    const review = (who: string, type: string, body: object) =>
      h.api(who).post(`/super-admin/stores/${sid.s1}/verification/documents/${type}/review`).send(body);

    it("only staff who can manage stores may review", async () => {
      await review("support", "cac_certificate", { decision: "approved" }).expect(403);
      await review("moderator", "cac_certificate", { decision: "approved" }).expect(403);
      await review("owner", "cac_certificate", { decision: "approved" }).expect(403);
    });

    it("a store can't be approved until every required document is", async () => {
      const res = await h.api("admin").post(`/super-admin/stores/${sid.s1}/approve`).expect(409);
      expect(res.body.errorDetails.message).toContain("Approve these documents first");
      await review("admin", "cac_certificate", { decision: "approved" }).expect(201);
      await h.api("admin").post(`/super-admin/stores/${sid.s1}/approve`).expect(409); // two still outstanding
    });

    it("flagging needs a reason, and the owner only hears when it is sent back", async () => {
      await review("admin", "owner_id", { decision: "changes_requested" }).expect(400);
      await review("admin", "owner_id", { decision: "changes_requested", note: "Photo is blurry" }).expect(201);
      await review("admin", "cac_certificate", { decision: "approved" }).expect(409); // already reviewed
      await h.api("admin").post(`/super-admin/stores/${sid.s1}/request-info`).send({ note: "x" }).expect(400);
      await h.api("admin").post(`/super-admin/stores/${sid.s1}/request-info`).send({ note: "Please resend your ID" }).expect(201);

      const v = await getV("owner", "s1");
      expect(v).toMatchObject({ verification: "needs_info", reviewNote: "Please resend your ID", canSubmit: false });
      expect(v.documents[1]).toMatchObject({ status: "changes_requested", note: "Photo is blurry" });
      await h.api("admin").post(`/super-admin/stores/${sid.s1}/request-info`).send({ note: "Again please" }).expect(409);
    });

    it("the owner fixes it and resubmits; then the store can be approved", async () => {
      await upload("owner", "s1", "owner_id", JPG, "id2.jpg", "image/jpeg").expect(201);
      const ready = await getV("owner", "s1");
      expect(ready.documents[1]).toMatchObject({ status: "uploaded", note: null });
      expect(ready.canSubmit).toBe(true);
      await h.api("owner").post(`/stores/${sid.s1}/verification/submit`).expect(201);

      await review("admin", "owner_id", { decision: "approved" }).expect(201);
      await review("admin", "proof_of_address", { decision: "approved" }).expect(201);
      const approved = await h.api("admin").post(`/super-admin/stores/${sid.s1}/approve`).expect(201);
      expect(approved.body.data.status).toBe("approved");
      expect(approved.body.data.verification).toMatchObject({ verification: "approved", reviewedBy: "E2E admin" });

      expect(await h.db.store.findUnique({ where: { id: sid.s1 } })).toMatchObject({ status: "ACTIVE", verificationState: "APPROVED" });
      await upload("owner", "s1", "cac_certificate", PDF).expect(409);
      await h.api("admin").post(`/super-admin/stores/${sid.s1}/approve`).expect(409);
    });

    it("a rejected store can be fixed and sent back into the queue", async () => {
      await uploadAll("s2");
      await h.api("owner").post(`/stores/${sid.s2}/verification/submit`).expect(201);
      await h.api("admin").post(`/super-admin/stores/${sid.s2}/reject`).send({ reason: "Documents don't match the store name" }).expect(201);

      const v = await getV("owner", "s2");
      expect(v).toMatchObject({ storeStatus: "rejected", statusReason: "Documents don't match the store name" });
      await upload("owner", "s2", "cac_certificate", PDF, "corrected.pdf").expect(201);
      const again = await h.api("owner").post(`/stores/${sid.s2}/verification/submit`).expect(201);
      expect(again.body.data).toMatchObject({ storeStatus: "pending", verification: "in_review", statusReason: null });
    });
  });

  // ─── Commission and the ledger ───────────────────────────

  describe("commission and earnings", () => {
    const money = async (store: string) => (await h.api("owner").get(`/stores/${sid[store]}/payouts/summary`).expect(200)).body.data;
    let orderA: string;

    const mkOrder = async (store: string, tag: string, o: { subtotal: number; status: string; paid: boolean; rate: number; commission: number }) => {
      const order = await h.db.order.create({
        data: {
          storeId: sid[store], orderNumber: `E2E-${tag}-${run}`, userId: h.ids.customer, subtotal: o.subtotal, total: o.subtotal,
          deliveryType: "PICKUP", receiverPhone: "0800", receiverName: "C", status: o.status as never,
          commissionRate: o.rate, commissionAmount: o.commission,
        },
      });
      if (o.paid) {
        await h.db.payment.create({
          data: { storeId: sid[store], orderId: order.id, userId: h.ids.customer, provider: "PAYSTACK", providerRef: `pay-${tag}-${run}`, amount: o.subtotal, status: "SUCCESS" },
        });
      }
      return order.id;
    };
    const deliver = (store: string, orderId: string) =>
      h.get(AdminOrdersService).updateStatus(sid[store], orderId, { status: "DELIVERED" } as never, h.ids.owner);

    it("platform rate and per-store override are applied in the right order", async () => {
      await h.api("superadmin").patch("/super-admin/settings").send({ commissionPercent: 10, reason: "Launch pricing" }).expect(200);
      const path = `/super-admin/stores/${sid.s1}/commission`;
      await h.api("admin").patch(path).send({ percent: 5, reason: "Special deal" }).expect(403); // super admin only
      await h.api("superadmin").patch(path).send({ percent: 150, reason: "too high" }).expect(400);
      await h.api("superadmin").patch(path).send({ reason: "no percent given" }).expect(400);
      await h.api("superadmin").patch(path).send({ percent: 5, reason: "x" }).expect(400);

      const set = await h.api("superadmin").patch(path).send({ percent: 5, reason: "Special deal" }).expect(200);
      expect(set.body.data.commission).toEqual({ platformPercent: 10, overridePercent: 5, effectivePercent: 5 });
      await h.api("superadmin").patch(path).send({ percent: 5, reason: "Same again" }).expect(400);
      const back = await h.api("superadmin").patch(path).send({ percent: null, reason: "Back to standard" }).expect(200);
      expect(back.body.data.commission).toEqual({ platformPercent: 10, overridePercent: null, effectivePercent: 10 });
      expect(await h.db.auditLog.findFirst({ where: { action: "store.commission_update", entityId: sid.s1 }, orderBy: { createdAt: "desc" } })).toMatchObject({ reason: "Back to standard" });
    });

    it("money in flight is 'clearing' and shows commission per order", async () => {
      orderA = await mkOrder("s1", "A", { subtotal: 5000, status: "OUT_FOR_DELIVERY", paid: true, rate: 10, commission: 500 });
      const s = await money("s1");
      expect(s).toMatchObject({ available: 0, pendingClearing: 4500, totalCommission: 0 });
      const e = (await h.api("owner").get(`/stores/${sid.s1}/payouts/earnings`).expect(200)).body.data;
      expect(e.items[0]).toMatchObject({ orderTotal: 5000, commissionPercent: 10, commission: 500, net: 4500, status: "pending" });
    });

    it("delivery books the sale and commission once; the balance becomes withdrawable", async () => {
      await deliver("s1", orderA);
      expect(await money("s1")).toMatchObject({ available: 4500, pendingClearing: 0, totalCommission: 500 });
      const e = (await h.api("owner").get(`/stores/${sid.s1}/payouts/earnings`).expect(200)).body.data;
      expect(e.items[0].status).toBe("available");

      // booking the same delivery again changes nothing
      await h.db.$transaction(async (tx) => {
        const order = await tx.order.findUniqueOrThrow({ where: { id: orderA } });
        await h.get(LedgerService).postOrderDelivered(tx, order, new Date());
      });
      expect(await h.db.ledgerEntry.count({ where: { orderId: orderA } })).toBe(2);
    });

    it("an unpaid order earns nothing", async () => {
      const unpaid = await mkOrder("s1", "U", { subtotal: 999, status: "OUT_FOR_DELIVERY", paid: false, rate: 10, commission: 100 });
      await deliver("s1", unpaid);
      expect((await money("s1")).available).toBe(4500);
    });

    it("the platform's hold period delays withdrawals, and refunds take the money back once", async () => {
      await h.db.platformSettings.update({ where: { id: "platform" }, data: { payoutHoldDays: 2 } });
      const held = await mkOrder("s3", "H", { subtotal: 2000, status: "OUT_FOR_DELIVERY", paid: true, rate: 10, commission: 200 });
      await deliver("s3", held);
      await h.db.platformSettings.update({ where: { id: "platform" }, data: { payoutHoldDays: 0 } });
      const s = (await h.api("owner").get(`/stores/${sid.s3}/payouts/summary`).expect(200)).body.data;
      expect(s).toMatchObject({ available: 0, pendingClearing: 1800 });

      const ledger = h.get(LedgerService);
      await h.db.ledgerEntry.updateMany({ where: { orderId: held }, data: { availableAt: new Date(Date.now() - 1000) } }); // time passes
      expect((await h.api("owner").get(`/stores/${sid.s3}/payouts/summary`).expect(200)).body.data.available).toBe(1800);

      for (let i = 0; i < 2; i++) await h.db.$transaction((tx) => ledger.reverseOrder(tx, held));
      expect((await h.api("owner").get(`/stores/${sid.s3}/payouts/summary`).expect(200)).body.data).toMatchObject({ available: 0, totalCommission: 0 });
      expect(await h.db.ledgerEntry.count({ where: { orderId: held } })).toBe(4); // sale, commission, refund, commission refund
    });
  });

  // ─── Bank account and withdrawals ────────────────────────

  describe("bank account and withdrawals", () => {
    const summary = async () => (await h.api("owner").get(`/stores/${sid.s1}/payouts/summary`).expect(200)).body.data;
    const withdraw = (who: string, amount: number, id: string) =>
      h.api(who).post(`/stores/${sid.s1}/payouts`).send({ amount, clientRequestId: id });
    const bank = (who: string, body: object = { bankCode: "058", accountNumber: ACCOUNT }) =>
      h.api(who).put(`/stores/${sid.s1}/payouts/bank-account`).send(body);
    let first: { id: string };

    it("can't withdraw before a bank account is added; managers can look but not touch", async () => {
      const s = await summary();
      expect(s).toMatchObject({ available: 4500, canWithdraw: false, cannotWithdrawReason: "Add a bank account first.", bankAccount: null });
      await h.api("manager").get(`/stores/${sid.s1}/payouts/summary`).expect(200);
      await h.api("stranger").get(`/stores/${sid.s1}/payouts/summary`).expect(403);
      await h.api("customer").get(`/stores/${sid.s1}/payouts/summary`).expect(403);
      await bank("manager").expect(403);
      await withdraw("manager", 1000, "mgr-request-1").expect(403);
    });

    it("looks the account up with the bank before saving, and never trusts a name from the browser", async () => {
      const banks = await h.api("owner").get("/payouts/banks").expect(200);
      expect(banks.body.data).toHaveLength(2);
      await h.api("owner").post(`/stores/${sid.s1}/payouts/bank-account/resolve`).send({ bankCode: "058", accountNumber: ACCOUNT }).expect(201)
        .then((r) => expect(r.body.data).toEqual({ accountName: "ADA OBI" }));

      await bank("owner", { bankCode: "058", accountNumber: "123" }).expect(400);
      await bank("owner", { bankCode: "058", accountNumber: ACCOUNT, accountName: "SOMEONE ELSE" }).expect(400); // extra field refused
      await bank("owner", { bankCode: "999", accountNumber: ACCOUNT }).expect(400); // not a real bank
      h.paystack.resolveAccount.mockResolvedValueOnce(null);
      await bank("owner").expect(400); // the bank doesn't know it

      const saved = await bank("owner").expect(200);
      expect(saved.body.data).toMatchObject({ bankName: "Test Bank", accountName: "ADA OBI", accountLast4: "6789" });
      expect(saved.body.data).not.toHaveProperty("accountNumber");
    });

    it("stores the account number encrypted", async () => {
      const row = await h.db.storeBankAccount.findUniqueOrThrow({ where: { storeId: sid.s1 } });
      expect(row.accountNumberEnc.startsWith("v1:")).toBe(true);
      expect(row.accountNumberEnc).not.toContain(ACCOUNT);
      expect(await summary()).toMatchObject({ canWithdraw: true, cannotWithdrawReason: null });
    });

    it("validates the amount against the minimum and the real balance", async () => {
      await h.db.platformSettings.update({ where: { id: "platform" }, data: { minWithdrawal: 1000 } });
      await withdraw("owner", 500, "too-small-1").expect(400).then((r) => expect(r.body.errorDetails.message).toContain("minimum"));
      await withdraw("owner", 99999, "too-big-001").expect(400).then((r) => expect(r.body.errorDetails.message).toContain("up to"));
      await withdraw("owner", 0, "zero-amount-1").expect(400);
      await withdraw("owner", 10.123, "decimals-0001").expect(400);
      await withdraw("owner", 1000, "short").expect(400);
      expect(await h.db.payout.count({ where: { storeId: sid.s1 } })).toBe(0);
    });

    it("a request sets money aside, and a repeat of the same request is not a second withdrawal", async () => {
      const a = await withdraw("owner", 2000, "attempt-0001").expect(201);
      first = a.body.data;
      expect(first).toMatchObject({ status: "requested", amount: 2000, bankLabel: "Test Bank ending 6789" });
      expect(await summary()).toMatchObject({ available: 2500, withdrawalInReview: 2000 });

      const again = await withdraw("owner", 2000, "attempt-0001").expect(201);
      expect(again.body.data.id).toBe(first.id);
      await withdraw("owner", 1500, "attempt-0001").expect(409);
      expect((await summary()).available).toBe(2500);
      expect(await h.db.payout.count({ where: { storeId: sid.s1 } })).toBe(1);
    });

    it("two withdrawals at the same moment can't spend the same money", async () => {
      const [x, y] = await Promise.all([withdraw("owner", 2000, "race-aaaa-1"), withdraw("owner", 2000, "race-bbbb-2")]);
      expect([x.status, y.status].sort()).toEqual([201, 400]);
      expect(await summary()).toMatchObject({ available: 500, withdrawalInReview: 4000 });
    });

    it("a changed bank account pauses withdrawals, and payouts already requested keep their original destination", async () => {
      process.env.BANK_ACCOUNT_COOLDOWN_HOURS = "24";
      await bank("owner", { bankCode: "044", accountNumber: "9876543210" }).expect(200);
      const s = await summary();
      expect(s).toMatchObject({ canWithdraw: false, bankAccount: { bankName: "Other Bank" } });
      expect(s.cannotWithdrawReason).toContain("changed your bank account");
      await withdraw("owner", 500, "cooling-0001").expect(400);
      process.env.BANK_ACCOUNT_COOLDOWN_HOURS = "0";
      await h.db.storeBankAccount.update({ where: { storeId: sid.s1 }, data: { withdrawalsAllowedAfter: new Date(Date.now() - 1000) } });

      const old = await h.db.payout.findUniqueOrThrow({ where: { id: first.id } });
      expect(old.bankName).toBe("Test Bank");
      expect(old.accountLast4).toBe("6789");
    });

    it("a store that isn't active can't withdraw", async () => {
      await h.db.store.update({ where: { id: sid.s1 }, data: { status: "SUSPENDED" } });
      await withdraw("owner", 500, "suspended-001").expect(400);
      await h.db.store.update({ where: { id: sid.s1 }, data: { status: "ACTIVE" } });
    });
  });

  // ─── Platform payout review ──────────────────────────────

  describe("platform payouts", () => {
    let payouts: any[];
    const act = (who: string, id: string, action: string, body: object = {}) =>
      h.api(who).post(`/super-admin/payouts/${id}/${action}`).send(body);

    beforeAll(async () => {
      payouts = (await h.api("finance").get(`/super-admin/payouts?search=${run}&perPage=50`).expect(200)).body.data.items;
    });

    it("is only for finance-type staff; admins can look but not act", async () => {
      for (const who of ["support", "moderator", "owner", "customer"]) await h.api(who).get("/super-admin/payouts").expect(403);
      await h.api("admin").get("/super-admin/payouts").expect(200);
      await act("admin", payouts[0].id, "approve").expect(403);
      await h.api("support").get("/super-admin/payouts/summary").expect(403);
    });

    it("lists payouts with the account number masked", async () => {
      expect(payouts.length).toBe(2); // the failed race request never existed
      expect(payouts[0].accountNumber).toBe("******6789");
      expect(JSON.stringify(payouts)).not.toContain(ACCOUNT);
      const s = (await h.api("finance").get("/super-admin/payouts/summary").expect(200)).body.data;
      expect(s.requested.count).toBeGreaterThanOrEqual(2);
    });

    it("the full number is only in the detail call, and every look is logged", async () => {
      const d = await h.api("finance").get(`/super-admin/payouts/${payouts[0].id}`).expect(200);
      expect(d.body.data.accountNumber).toBe(ACCOUNT);
      expect(await h.db.auditLog.count({ where: { action: "payout.view_account", entityId: payouts[0].id, actorId: h.ids.finance } })).toBe(1);
    });

    it("follows the state machine: nothing can be paid before it is approved", async () => {
      const [p1, p2] = [payouts.find((p) => p.amount === 2000 && p.id !== undefined)!, payouts.find((p) => p.id !== payouts[0].id) ?? payouts[1]];
      await act("finance", p1.id, "mark-paid", { transferReference: "TRF-0001" }).expect(409);
      await act("finance", p2.id, "reject", {}).expect(400);
      const before = (await h.api("owner").get(`/stores/${sid.s1}/payouts/summary`).expect(200)).body.data.available;
      const rej = await act("finance", p2.id, "reject", { reason: "Please verify your bank account first" }).expect(201);
      expect(rej.body.data.status).toBe("rejected");
      expect((await h.api("owner").get(`/stores/${sid.s1}/payouts/summary`).expect(200)).body.data.available).toBe(before + 2000); // money released
      await act("finance", p2.id, "approve").expect(409);
      payouts = [p1, p2];
    });

    it("above the threshold, the person who approved can't also mark it paid", async () => {
      const p1 = payouts[0];
      await act("finance", p1.id, "approve").expect(201);
      await h.db.platformSettings.update({ where: { id: "platform" }, data: { payoutDualControlAbove: 1000 } });

      await act("finance", p1.id, "mark-paid", { transferReference: "TRF-0001" }).expect(403);
      await act("finance2", p1.id, "mark-paid", { transferReference: "ab" }).expect(400);
      const paid = await act("finance2", p1.id, "mark-paid", { transferReference: "TRF-0001" }).expect(201);
      expect(paid.body.data).toMatchObject({ status: "paid", transferReference: "TRF-0001", reviewedBy: "E2E finance" });
      await act("finance2", p1.id, "mark-failed", { reason: "too late now" }).expect(409);

      expect(await h.api("owner").get(`/stores/${sid.s1}/payouts/summary`).expect(200).then((r) => r.body.data)).toMatchObject({ totalWithdrawn: 2000, withdrawalInReview: 0 });
    });

    it("a transfer that fails gives the money back", async () => {
      const before = (await h.api("owner").get(`/stores/${sid.s1}/payouts/summary`).expect(200)).body.data.available;
      const mk = await h.api("owner").post(`/stores/${sid.s1}/payouts`).send({ amount: 1000, clientRequestId: "fail-case-0001" }).expect(201);
      await act("finance", mk.body.data.id, "approve").expect(201);
      await act("finance", mk.body.data.id, "mark-failed", { reason: "Bank rejected the transfer" }).expect(201);
      expect((await h.api("owner").get(`/stores/${sid.s1}/payouts/summary`).expect(200)).body.data.available).toBe(before);
      const history = (await h.api("owner").get(`/stores/${sid.s1}/payouts`).expect(200)).body.data.items;
      expect(history.find((p: any) => p.id === mk.body.data.id)).toMatchObject({ status: "failed", reason: "Bank rejected the transfer" });
    });

    it("every step is in the activity log and the balance still adds up", async () => {
      const actions = (await h.db.auditLog.findMany({ where: { entityType: "Payout", storeId: sid.s1 }, select: { action: true } })).map((a) => a.action);
      for (const a of ["payout.request", "payout.approve", "payout.reject", "payout.mark_paid", "payout.mark_failed"]) expect(actions).toContain(a);

      const sum = await h.db.ledgerEntry.aggregate({ where: { storeId: sid.s1 }, _sum: { amount: true } });
      const s = (await h.api("owner").get(`/stores/${sid.s1}/payouts/summary`).expect(200)).body.data;
      expect(Number(sum._sum.amount)).toBe(s.available);
    });

    it("the overview and owner detail reflect it, and respect permissions", async () => {
      const ov = (await h.api("finance").get("/super-admin/overview").expect(200)).body.data;
      expect(typeof ov.kpis.pendingPayouts.value).toBe("number");
      expect((await h.api("support").get("/super-admin/overview").expect(200)).body.data.kpis.pendingPayouts).toBeNull();

      const d = (await h.api("support").get(`/super-admin/store-owners/${h.ids.owner}`).expect(200)).body.data;
      expect(d.stores.length).toBe(3);
      expect(d.stats).toMatchObject({ totalPaidOut: 2000, commissionPaid: 500 });
      expect(d.recentOrders.length).toBeGreaterThan(0);
      await h.api("finance").get(`/super-admin/store-owners/${h.ids.owner}`).expect(403);
    });
  });
});
