import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../src/app.module.js";
import { EmailZohoAdapter } from "../src/notification/channels/email-zoho.adapter.js";
import { DatabaseService } from "../src/database/database.service.js";

describe("maps routes", () => {
  let app: INestApplication;
  let token: string;
  const run = Date.now();
  const google = vi.fn(async () =>
    new Response(JSON.stringify({ routes: [{ distanceMeters: 1200, duration: "300s", polyline: { encodedPolyline: "_p~iF~ps|U" } }] })),
  );
  const ask = (lat: number) =>
    request(app.getHttpServer())
      .post("/maps/route")
      .set("Authorization", `Bearer ${token}`)
      .send({ origin: { lat, lng: 7.4 }, destination: { lat: 9.1, lng: 7.5 } });

  beforeAll(async () => {
    process.env.GOOGLE_MAPS_SERVER_KEY = "test-key";
    process.env.MAPS_ROUTE_USER_DAILY_LIMIT = "2";
    vi.stubGlobal("fetch", google);
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmailZohoAdapter).useValue({ isConfigured: () => false, send: async () => ({ ok: true }) })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    await app.get(DatabaseService).mapsUsage.deleteMany({ where: { key: "all" } });
    const res = await request(app.getHttpServer())
      .post("/auth/register")
      .send({ name: "Rider", email: `maps-${run}@example.com`, password: "Passw0rd!", accountType: "CUSTOMER" });
    token = res.body.data.accessToken;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await app.close();
  });

  it("needs a signed-in user", async () => {
    await request(app.getHttpServer()).post("/maps/route").send({}).expect(401);
  });

  it("reuses a nearby answer and stops at the daily limit", async () => {
    const first = await ask(9.0001).expect(200);
    expect(first.body.data).toEqual({ distanceMeters: 1200, durationSeconds: 300, polyline: "_p~iF~ps|U" });
    await ask(9.00012).expect(200); // same trip: not paid for again
    expect(google).toHaveBeenCalledTimes(1);
    await ask(9.01).expect(200);
    await ask(9.02).expect(429);
    expect(google).toHaveBeenCalledTimes(2);
  });

  it("rejects nonsense", async () => {
    await ask(999).expect(400);
  });
});
