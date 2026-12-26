import { isImage } from "./utils/image-signature.js";
import { clientIp } from "./utils/client-ip.js";
import { validateEnv } from "./config/env.validation.js";
import { assertStoreWritable } from "../auth/guards/store-status.js";

describe("uploads", () => {
  it("accepts real image bytes and rejects anything else, whatever it claims to be", () => {
    expect(isImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(true);
    expect(isImage(Buffer.from("<svg onload=alert(1)></svg>"))).toBe(false);
    expect(isImage(Buffer.from("%PDF-1.7 0000000"))).toBe(false);
  });
});

describe("clientIp", () => {
  const req = (headers: Record<string, string>) => ({ headers, ip: "10.0.0.1" }) as any;
  afterEach(() => delete process.env.FRONT_PROXY_SECRET);

  it("believes X-Client-IP only with the right proxy secret", () => {
    process.env.FRONT_PROXY_SECRET = "s".repeat(32);
    expect(clientIp(req({ "x-client-ip": "1.2.3.4" }))).toBe("10.0.0.1");
    expect(clientIp(req({ "x-client-ip": "1.2.3.4", "x-proxy-secret": "wrong" }))).toBe("10.0.0.1");
    expect(clientIp(req({ "x-client-ip": "1.2.3.4", "x-proxy-secret": "s".repeat(32) }))).toBe("1.2.3.4");
  });
});

describe("suspended stores", () => {
  it("can read but not change", () => {
    expect(() => assertStoreWritable("SUSPENDED", "GET")).not.toThrow();
    expect(() => assertStoreWritable("SUSPENDED", "POST")).toThrow();
    expect(() => assertStoreWritable("CLOSED", "DELETE")).toThrow();
    expect(() => assertStoreWritable("PENDING", "POST")).not.toThrow();
  });
});

describe("validateEnv", () => {
  it("names every missing production setting", () => {
    expect(() => validateEnv({ NODE_ENV: "production" })).toThrow(/JWT_SECRET[\s\S]*FRONT_PROXY_SECRET/);
    expect(() => validateEnv({ DATABASE_URL: "postgres://x", JWT_SECRET: "dev" })).not.toThrow();
  });
});
