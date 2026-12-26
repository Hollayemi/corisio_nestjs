/**
 * The security rules, end to end. Needs a migrated, disposable Postgres in DATABASE_URL:
 * it creates its own users and stores and leaves them there.
 */
import { createHash, randomBytes } from "node:crypto";
import { Test } from "@nestjs/testing";
import { ValidationPipe } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { OrderAlertsService } from "../src/order-alerts/order-alerts.service.js";
import { DatabaseService } from "../src/database/database.service.js";
import { EmailZohoAdapter } from "../src/notification/channels/email-zoho.adapter.js";

const PASSWORD = "Passw0rd!";
const PROXY_SECRET = "e2e-proxy-secret-e2e-proxy-secret";
const run = randomBytes(4).toString("hex");
const mail: { to: string; body: string; url?: string }[] = [];

let app: NestExpressApplication;
let db: DatabaseService;
let nextIp = 0;

/** Every request comes from a new visitor unless a test pins one, so limits don't bleed between tests. */
function api(method: "get" | "post" | "patch" | "delete", path: string, token?: string, ip?: string) {
  const r = request(app.getHttpServer())[method](`/api${path}`)
    .set("x-proxy-secret", PROXY_SECRET)
    .set("x-client-ip", ip ?? `198.51.${Math.floor(++nextIp / 250)}.${nextIp % 250}`);
  return token ? r.set("Authorization", `Bearer ${token}`) : r;
}

async function register(name: string) {
  const email = `${name}-${run}@example.com`;
  const res = await api("post", "/auth/register")
    .send({ name: `${name} Test`, email, password: PASSWORD, accountType: "CUSTOMER" })
    .expect(201);
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  return { email, id: user.id, token: res.body.data.accessToken as string };
}

async function login(email: string, password = PASSWORD) {
  return api("post", "/auth/login").send({ email, password });
}

async function makeStore(ownerToken: string, name: string) {
  const res = await api("post", "/auth/stores", ownerToken)
    .send({ name: `${name} ${run}`, email: "s@example.com", phone: "08012345678", address: "1 Road", region: "Abuja", latitude: 9, longitude: 7 })
    .expect(201);
  return res.body.data as { accessToken: string; store: { id: string } };
}

const inviteToken = () => new URL(mail.at(-1)!.url!).searchParams.get("token")!;

beforeAll(async () => {
  process.env.JWT_SECRET ??= "e2e-jwt-secret";
  process.env.FRONT_PROXY_SECRET = PROXY_SECRET;
  process.env.FRONTEND_URL = "http://localhost:4000";

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(EmailZohoAdapter)
    .useValue({
      kind: "EMAIL",
      isConfigured: () => true,
      send: async (p: any) => (mail.push(p), { ok: true }),
    })
    .compile();

  app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
  app.setGlobalPrefix("api");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  db = app.get(DatabaseService);
});

afterAll(async () => {
  await app?.close();
});

it("reports healthy", async () => {
  await api("get", "/health").expect(200);
});

it("limits password guessing per visitor", async () => {
  const codes: number[] = [];
  for (let i = 0; i < 12; i++) {
    codes.push((await api("post", "/auth/login", undefined, "203.0.113.9").send({ email: "nobody@example.com", password: "x" })).status);
  }
  expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
  expect(codes.slice(10)).toEqual([429, 429]);
});

it("does not let a reset token verify an email, or re-enable a disabled account", async () => {
  const u = await register("banned");
  await db.user.update({ where: { id: u.id }, data: { isActive: false } });
  await api("post", "/auth/forgot-password").send({ email: u.email }).expect(201);
  const reset = await db.passwordResetToken.findFirstOrThrow({ where: { userId: u.id, purpose: "PASSWORD_RESET" } });

  const res = await api("get", `/auth/verify-email?token=${reset.token}`).expect(302);
  expect(res.headers.location).toContain("verified=0");
  expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).isActive).toBe(false);
});

it("signs out every session on password reset", async () => {
  const u = await register("reset");
  await api("get", "/users/me", u.token).expect(200);
  await api("post", "/auth/forgot-password").send({ email: u.email }).expect(201);
  const { token } = await db.passwordResetToken.findFirstOrThrow({ where: { userId: u.id, purpose: "PASSWORD_RESET" } });

  await api("post", "/auth/reset-password").send({ token, password: "N3wPassword", confirmPassword: "N3wPassword" }).expect(201);
  await api("get", "/users/me", u.token).expect(401);
});

it("asks for the emailed code when two-factor is on, and caps guesses", async () => {
  const u = await register("twofa");
  await api("patch", "/admin/settings/security/two-factor", u.token).send({ enabled: true }).expect(200);

  const first = await login(u.email);
  expect(first.body.data.twoFactorRequired).toBe(true);
  expect(first.body.data.accessToken).toBeUndefined();
  const code = mail.at(-1)!.body.match(/\b\d{6}\b/)![0];
  const wrong = code === "000000" ? "111111" : "000000";
  const { challenge } = first.body.data;

  for (let i = 0; i < 5; i++) await api("post", "/auth/two-factor").send({ challenge, code: wrong }).expect(401);
  await api("post", "/auth/two-factor").send({ challenge, code }).expect(401); // used up

  const again = await login(u.email);
  const fresh = mail.filter((m) => m.to === u.email && /sign-in code/.test(m.body)).at(-1)!.body.match(/\b\d{6}\b/)![0];
  const ok = await api("post", "/auth/two-factor").send({ challenge: again.body.data.challenge, code: fresh }).expect(201);
  await api("get", "/users/me", ok.body.data.accessToken).expect(200);
});

describe("store team", () => {
  let owner: Awaited<ReturnType<typeof register>>;
  let storeId: string;
  let ownerToken: string;
  let supportToken: string;
  let managerToken: string;

  async function invite(role: string, name: string) {
    const email = `${name}-${run}@example.com`;
    await api("post", "/admin/settings/team/invite", ownerToken).send({ email, role }).expect(201);
    const token = inviteToken();
    const info = await api("get", `/admin/invitations/verify?token=${token}`).expect(200);
    expect(info.body.data).toMatchObject({ email, role });
    const res = await api("post", "/admin/invitations/accept").send({ token, name, password: PASSWORD }).expect(201);
    await api("post", "/admin/invitations/accept").send({ token, name, password: PASSWORD }).expect(409);
    return res.body.data.accessToken as string;
  }

  beforeAll(async () => {
    owner = await register("owner");
    const created = await makeStore(owner.token, "Shop"); // used to crash after saving the store
    storeId = created.store.id;
    ownerToken = created.accessToken;
    supportToken = await invite("SUPPORT", "support");
    managerToken = await invite("OPERATIONS_MANAGER", "manager");
  });

  it("keeps staff away from team management and catalogue changes", async () => {
    await api("get", "/admin/settings/team", supportToken).expect(403);
    await api("post", "/admin/settings/team/invite", supportToken).send({ email: "x@example.com", role: "OPERATIONS_MANAGER" }).expect(403);
    await api("delete", "/admin/inventory/anything", supportToken).expect(403);
    await api("delete", "/admin/promotions/anything", supportToken).expect(403);
    await api("get", "/admin/orders", supportToken).expect(200);
  });

  it("offers the roles the invite form lists", async () => {
    const res = await api("get", "/admin/settings/roles", ownerToken).expect(200);
    expect(res.body.data.items.map((r: { value: string }) => r.value)).toContain("operations_manager");
  });

  it("lets a manager invite staff but not another manager", async () => {
    await api("post", "/admin/settings/team/invite", managerToken).send({ email: `inv1-${run}@example.com`, role: "SUPPORT" }).expect(201);
    await api("post", "/admin/settings/team/invite", managerToken).send({ email: `inv2-${run}@example.com`, role: "OPERATIONS_MANAGER" }).expect(403);
  });

  it("shows a store only its own customers and lets it suspend nobody", async () => {
    const outsider = await register("outsider");
    const list = await api("get", "/admin/customers", ownerToken).expect(200);
    expect(list.body.data.items).toEqual([]);
    await api("get", `/admin/customers/${outsider.id}`, ownerToken).expect(404);
    await api("patch", `/admin/customers/${outsider.id}/status`, ownerToken).send({ status: "SUSPENDED" }).expect(403);
  });

  it("freezes a suspended store", async () => {
    await db.store.update({ where: { id: storeId }, data: { status: "SUSPENDED" } });
    await api("get", "/admin/orders", ownerToken).expect(200);
    await api("delete", "/admin/promotions/anything", ownerToken).expect(403);
    await api("patch", `/stores/${storeId}/profile`, ownerToken).send({}).expect(403);
  });

  it("locks out whoever pre-registered an invited address", async () => {
    await db.store.update({ where: { id: storeId }, data: { status: "ACTIVE" } });
    const squatter = await register("invitee"); // never verified
    await api("post", "/admin/settings/team/invite", ownerToken).send({ email: squatter.email, role: "SUPPORT" }).expect(201);
    await api("post", "/admin/invitations/accept").send({ token: inviteToken(), name: "Real Person", password: "TheirOwn1" }).expect(201);

    await api("get", "/users/me", squatter.token).expect(401);
    expect((await login(squatter.email)).status).toBe(401);
    expect((await login(squatter.email, "TheirOwn1")).status).toBe(201);
  });
});

it("keeps file deletion for platform admins", async () => {
  const u = await register("deleter");
  await api("delete", "/upload/anything", u.token).expect(403);
});

it("issues upload tickets that only work for uploading", async () => {
  const user = await register("ticket");
  const res = await api("post", "/auth/upload-ticket", user.token).expect(201);
  const ticket = res.body.data.ticket as string;

  await api("get", "/auth/me", ticket).expect(401);
  await api("post", "/auth/logout", ticket).expect(401);
  // Multipart alone doesn't open other routes
  await api("post", "/auth/upload-ticket", ticket).attach("file", Buffer.from("x"), "x.png").expect(401);
  // The upload route lets the ticket in; the file itself is then rejected as not an image
  await api("post", "/upload", ticket).attach("file", Buffer.from("x"), "x.png").expect(400);
});

describe("notifications", () => {
  it("rings platform admins, and only shows people their own", async () => {
    const admin = await register("bell-admin");
    const other = await register("bell-other");
    await db.user.update({ where: { email: `bell-admin-${run}@example.com` }, data: { role: "SUPER_ADMIN" } });
    const owner = await register("bell-owner");
    const { store } = await makeStore(owner.token, "Bell");

    await app.get(OrderAlertsService).verificationSubmitted(store.id);

    const list = await api("get", "/notifications", admin.token).expect(200);
    const [item] = list.body.data.items;
    expect(item).toMatchObject({ subject: "Store waiting for review", link: `/super-admin/stores/${store.id}`, isOpened: false });
    expect((await api("get", "/notifications", other.token)).body.data.items.map((n: { id: string }) => n.id)).not.toContain(item.id);

    await api("post", `/notifications/${item.id}/opened`, other.token).expect(201);
    expect((await api("get", "/notifications/unread-count", admin.token)).body.data.count).toBeGreaterThanOrEqual(1);
    await api("post", "/notifications/mark-all-opened", admin.token).expect(201);
    expect((await api("get", "/notifications/unread-count", admin.token)).body.data.count).toBe(0);
  });

  it("accepts only the browsers' push services", async () => {
    const user = await register("push");
    const keys = { p256dh: "a", auth: "b" };
    await api("post", "/notifications/push/subscribe", user.token).send({ endpoint: "https://169.254.169.254/x", keys }).expect(400);
    await api("post", "/notifications/push/subscribe", user.token).send({ endpoint: `https://fcm.googleapis.com/fcm/send/${run}`, keys }).expect(201);
  });

  it("gives non-store staff a profile the settings page can save", async () => {
    const rider = await register("settings-rider");
    await db.user.update({ where: { email: `settings-rider-${run}@example.com` }, data: { role: "RIDER" } });
    const res = await api("get", "/admin/settings/profile", rider.token).expect(200);
    expect(res.body.data).toMatchObject({ role: "rider", roleLabel: "Rider", canChangeRole: false });
    await api("patch", "/admin/settings/profile", rider.token).send({ name: "New Name" }).expect(200);
    await api("get", "/admin/settings/security", rider.token).expect(200);
  });
});
