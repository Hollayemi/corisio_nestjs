import { Prisma } from "../generated/prisma/client.js";
import { detectFile } from "../verification/file-signature.util.js";
import {
  calculateCommission,
  calculateOrderCommission,
  commissionBasis,
  effectiveCommissionPercent,
  lineCommissionPercent,
} from "./commission.js";
import { decryptSecret, encryptSecret, maskAccount } from "./crypto.util.js";
import { RateLimiter } from "./rate-limit.util.js";

describe("commission", () => {
  it("charges on goods after discounts, never on delivery", () => {
    expect(commissionBasis(5000, 1000).toString()).toBe("4000");
    expect(commissionBasis(500, 900).toString()).toBe("0"); // a discount can't make it negative
    expect(calculateCommission(5000, 1000, 10).amount.toString()).toBe("400");
  });
  it("rounds to kobo, half up", () => {
    expect(calculateCommission(333.33, 0, 7.5).amount.toString()).toBe("25"); // 24.99975
    expect(calculateCommission(100.05, 0, 5).amount.toString()).toBe("5"); // 5.0025
    expect(calculateCommission(0.1, 0, 50).amount.toString()).toBe("0.05");
  });
  it("is zero at a zero rate", () => {
    expect(calculateCommission(9999, 0, 0).amount.toString()).toBe("0");
  });
  it("a store's own rate beats the platform's, and 0 is a real override", async () => {
    const db = { platformSettings: { findUnique: async () => ({ commissionPercent: new Prisma.Decimal(10) }) } };
    expect((await effectiveCommissionPercent(db as never, { commissionRate: null })).toString()).toBe("10");
    expect((await effectiveCommissionPercent(db as never, { commissionRate: new Prisma.Decimal(5) })).toString()).toBe("5");
    expect((await effectiveCommissionPercent(db as never, { commissionRate: new Prisma.Decimal(0) })).toString()).toBe("0");
  });
  it("falls back to 0 when no settings exist yet", async () => {
    const db = { platformSettings: { findUnique: async () => null } };
    expect((await effectiveCommissionPercent(db as never, { commissionRate: null })).toString()).toBe("0");
  });
});

describe("account number encryption", () => {
  const original = process.env.PAYOUT_ENCRYPTION_KEY;
  beforeEach(() => { process.env.PAYOUT_ENCRYPTION_KEY = "ab".repeat(32); });
  afterAll(() => { process.env.PAYOUT_ENCRYPTION_KEY = original; });

  it("round-trips and never contains the plain number", () => {
    const enc = encryptSecret("0123456789");
    expect(enc).not.toContain("0123456789");
    expect(decryptSecret(enc)).toBe("0123456789");
  });
  it("uses a fresh nonce each time", () => {
    expect(encryptSecret("0123456789")).not.toBe(encryptSecret("0123456789"));
  });
  it("detects tampering and the wrong key", () => {
    const enc = encryptSecret("0123456789");
    const parts = enc.split(":");
    parts[3] = Buffer.from("tampered!!").toString("base64");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
    process.env.PAYOUT_ENCRYPTION_KEY = "cd".repeat(32);
    expect(() => decryptSecret(enc)).toThrow();
  });
  it("refuses to run without a valid key instead of storing in clear", () => {
    delete process.env.PAYOUT_ENCRYPTION_KEY;
    expect(() => encryptSecret("0123456789")).toThrow(/aren't configured/);
    process.env.PAYOUT_ENCRYPTION_KEY = "tooshort";
    expect(() => encryptSecret("0123456789")).toThrow(/configured/);
  });
  it("masks for display", () => expect(maskAccount("6789")).toBe("******6789"));
});

describe("rate limiter", () => {
  it("allows a burst up to the limit, then blocks until the window passes", () => {
    const r = new RateLimiter(3, 1000);
    expect([r.allow("a", 0), r.allow("a", 1), r.allow("a", 2), r.allow("a", 3)]).toEqual([true, true, true, false]);
    expect(r.allow("b", 3)).toBe(true); // other keys are separate
    expect(r.allow("a", 1500)).toBe(true);
  });
});

describe("uploaded file detection", () => {
  const pad = (b: number[]) => Buffer.concat([Buffer.from(b), Buffer.alloc(20)]);
  it("recognises the four allowed types by content", () => {
    expect(detectFile(Buffer.from("%PDF-1.7 rest of file here"))?.mime).toBe("application/pdf");
    expect(detectFile(pad([0xff, 0xd8, 0xff]))?.mime).toBe("image/jpeg");
    expect(detectFile(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mime).toBe("image/png");
    expect(detectFile(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(8)]))?.mime).toBe("image/webp");
  });
  it("rejects everything else, however it is named", () => {
    expect(detectFile(Buffer.from("MZ executable pretending to be a pdf....."))).toBeNull();
    expect(detectFile(Buffer.from("<svg onload=alert(1)></svg> padding padding"))).toBeNull();
    expect(detectFile(Buffer.from("tiny"))).toBeNull();
  });
});

describe("commission by category", () => {
  const d = (n: number) => new Prisma.Decimal(n);

  it("takes the store override, then sub-category, parent and platform rates", () => {
    const rate = (store: number | null, category: number | null, parent: number | null) =>
      lineCommissionPercent(
        { store: store === null ? null : d(store), category: category === null ? null : d(category), parent: parent === null ? null : d(parent) },
        10,
      ).toNumber();
    expect(rate(2, 5, 7)).toBe(2);
    expect(rate(null, 5, 7)).toBe(5);
    expect(rate(null, null, 7)).toBe(7);
    expect(rate(null, null, null)).toBe(10);
    expect(rate(null, 0, 7)).toBe(0);
  });

  it("charges each line at its own rate, after that line's discount", () => {
    const result = calculateOrderCommission([
      { lineTotal: 1000, discount: 200, rate: d(10) }, // 80
      { lineTotal: 2000, discount: 0, rate: d(2.5) }, // 50
    ]);
    expect(result.amount.toString()).toBe("130");
    expect(result.rate.toString()).toBe("4.64"); // 130 of 2800
  });
});
