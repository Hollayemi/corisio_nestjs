/**
 * Boots the whole app against a LOCAL Postgres for end-to-end tests: real guards, validation
 * pipe, response envelope and database. Only the outside world is faked (Paystack, file storage).
 */
import { Test } from "@nestjs/testing";
import { INestApplication, Logger, ValidationPipe } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import request from "supertest";

export const e2eUrl = process.env.SA_E2E_DATABASE_URL;
export const e2eEnabled = !!e2eUrl && /@(localhost|127\.0\.0\.1)[:/]/.test(e2eUrl);

export type FakePaystack = {
  verify: ReturnType<typeof vi.fn>;
  confirmPayment: ReturnType<typeof vi.fn>;
  listBanks: ReturnType<typeof vi.fn>;
  resolveAccount: ReturnType<typeof vi.fn>;
};

export async function bootE2E() {
  process.env.DATABASE_URL = e2eUrl;
  process.env.JWT_SECRET ||= "e2e-secret";
  process.env.PAYSTACK_SECRET_KEY ||= "sk_test_x";
  process.env.PAYOUT_ENCRYPTION_KEY ||= "a".repeat(64);
  process.env.BANK_ACCOUNT_COOLDOWN_HOURS = "0";

  const { AppModule } = await import("../../src/app.module.js");
  const { DatabaseService } = await import("../../src/database/database.service.js");
  const { PaystackService } = await import("../../src/payments/paystack.service.js");
  const { DocumentStorageService } = await import("../../src/verification/document-storage.service.js");
  const { ResponseInterceptor } = await import("../../src/common/interceptors/response.interceptor.js");
  const { HttpExceptionFilter } = await import("../../src/common/filters/http-exception.filters.js");

  const paystack: FakePaystack = {
    verify: vi.fn(),
    confirmPayment: vi.fn(),
    listBanks: vi.fn().mockResolvedValue([{ code: "058", name: "Test Bank" }, { code: "044", name: "Other Bank" }]),
    resolveAccount: vi.fn().mockResolvedValue({ accountName: "ADA OBI" }),
  };
  // In-memory stand-in for private file storage
  const files = new Map<string, Buffer>();
  const storage = {
    upload: vi.fn(async (buf: Buffer, folder: string) => {
      const key = `${folder}/${files.size + 1}-${Math.random().toString(36).slice(2, 8)}`;
      files.set(key, buf);
      return { key, resourceType: "image", format: "pdf" };
    }),
    signedUrl: vi.fn((d: { key: string }) => `https://files.test/${d.key}?sig=1`),
    delete: vi.fn(async (d: { key: string }) => void files.delete(d.key)),
  };

  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PaystackService).useValue(paystack)
    .overrideProvider(DocumentStorageService).useValue(storage)
    .compile();
  const app: INestApplication = mod.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalInterceptors(new ResponseInterceptor());
  app.useGlobalFilters(new HttpExceptionFilter(new Logger()));
  await app.init();

  const db = app.get(DatabaseService);
  const jwt = app.get(JwtService);
  const ids: Record<string, string> = {};
  const tokenFor = (key: string) => jwt.sign({ id: ids[key], sid: null, role: "x", memberships: {} });
  const api = (key: string) => {
    const t = tokenFor(key);
    const auth = (r: request.Test) => r.set("Authorization", `Bearer ${t}`);
    return {
      get: (p: string) => auth(request(app.getHttpServer()).get(`/api${p}`)),
      post: (p: string) => auth(request(app.getHttpServer()).post(`/api${p}`)),
      put: (p: string) => auth(request(app.getHttpServer()).put(`/api${p}`)),
      patch: (p: string) => auth(request(app.getHttpServer()).patch(`/api${p}`)),
      del: (p: string) => auth(request(app.getHttpServer()).delete(`/api${p}`)),
    };
  };
  const mkUser = async (key: string, role: string, run: string) => {
    ids[key] = (await db.user.create({ data: { name: `E2E ${key}`, email: `${key}-${run}@e2e.test`, role: role as never } })).id;
  };
  return { app, db, ids, api, mkUser, paystack, storage, files, get: <T>(t: new (...a: never[]) => T) => app.get(t) };
}
