import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { resolveStoreProductStatus } from "../products/products.service.js";
import { dateRange, endOfLagosDay, lagosDateKey, parseSort, requireReason, startOfLagosDay } from "./common/helpers.js";
import { SAOverviewService } from "./overview/overview.service.js";

describe("store product status rules (moderation)", () => {
  it("stores can never set platform-only statuses", () => {
    for (const s of ["PENDING_REVIEW", "REJECTED", "SUSPENDED"] as const) {
      expect(() => resolveStoreProductStatus(s, "DRAFT", false)).toThrow(BadRequestException);
    }
  });
  it("a suspended product can't be touched by the store", () => {
    expect(() => resolveStoreProductStatus("ACTIVE", "SUSPENDED", false)).toThrow(ForbiddenException);
    expect(() => resolveStoreProductStatus("DRAFT", "SUSPENDED", false)).toThrow(ForbiddenException);
    expect(resolveStoreProductStatus(undefined, "SUSPENDED", false)).toBeUndefined(); // other edits stay suspended
  });
  it("with moderation on, going live means review first", () => {
    expect(resolveStoreProductStatus("ACTIVE", null, true)).toBe("PENDING_REVIEW"); // new product
    expect(resolveStoreProductStatus("ACTIVE", "DRAFT", true)).toBe("PENDING_REVIEW"); // publishing a draft
    expect(resolveStoreProductStatus("ACTIVE", "REJECTED", true)).toBe("PENDING_REVIEW"); // resubmitting
  });
  it("editing an already-live product does not send it back to review", () => {
    expect(resolveStoreProductStatus("ACTIVE", "ACTIVE", true)).toBe("ACTIVE");
    expect(resolveStoreProductStatus(undefined, "ACTIVE", true)).toBeUndefined();
  });
  it("with moderation off, behaviour is unchanged", () => {
    expect(resolveStoreProductStatus("ACTIVE", null, false)).toBe("ACTIVE");
    expect(resolveStoreProductStatus("DRAFT", "ACTIVE", false)).toBe("DRAFT");
  });
});

describe("Lagos date helpers", () => {
  it("buckets by Lagos day (UTC+1), not UTC day", () => {
    const lateUtc = new Date("2026-12-20T23:30:00Z"); // 00:30 on the 21st in Lagos
    expect(lagosDateKey(lateUtc)).toBe("2026-12-21");
    expect(startOfLagosDay(lateUtc).toISOString()).toBe("2026-12-20T23:00:00.000Z");
    expect(endOfLagosDay(lateUtc).toISOString()).toBe("2026-12-21T22:59:59.999Z");
  });
  it("date-only filters cover whole Lagos days and reject nonsense", () => {
    const r = dateRange("2026-12-01", "2026-12-01")!;
    expect(r.gte!.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(r.lte!.toISOString()).toBe("2026-12-01T22:59:59.999Z");
    expect(() => dateRange("2026-12-05", "2026-12-01")).toThrow(BadRequestException);
    expect(() => dateRange("not-a-date")).toThrow(BadRequestException);
    expect(dateRange()).toBeUndefined();
  });
});

describe("list helpers", () => {
  it("only sorts by allow-listed fields", () => {
    expect(parseSort("-createdAt", ["createdAt"], { x: "asc" })).toEqual({ createdAt: "desc" });
    expect(parseSort("name", ["createdAt", "name"], { x: "asc" })).toEqual({ name: "asc" });
    expect(parseSort("passwordHash", ["createdAt"], { createdAt: "desc" })).toEqual({ createdAt: "desc" });
    expect(parseSort(undefined, ["createdAt"], { createdAt: "desc" })).toEqual({ createdAt: "desc" });
  });
  it("requires a meaningful reason", () => {
    expect(() => requireReason(undefined)).toThrow(BadRequestException);
    expect(() => requireReason("   ok  ")).toThrow(BadRequestException);
    expect(requireReason("  Chargeback abuse ")).toBe("Chargeback abuse");
  });
});

describe("overview date ranges", () => {
  const svc = new SAOverviewService(null as never);
  const now = new Date("2026-12-21T10:00:00Z");

  it("7d is seven Lagos days including today, compared with the seven before", () => {
    const { period, comparison } = svc.resolveRange({ period: "7d" }, now);
    expect(period.from.toISOString()).toBe("2026-12-14T23:00:00.000Z");
    expect(period.to).toEqual(now);
    expect(comparison.to.getTime()).toBe(period.from.getTime() - 1);
    expect(comparison.to.getTime() - comparison.from.getTime()).toBe(period.to.getTime() - period.from.getTime());
  });
  it("year starts on 1 January Lagos time", () => {
    expect(svc.resolveRange({ period: "year" }, now).period.from.toISOString()).toBe("2025-12-31T23:00:00.000Z");
  });
  it("custom needs both ends, ordered, within a year", () => {
    expect(() => svc.resolveRange({ period: "custom" }, now)).toThrow(BadRequestException);
    expect(() => svc.resolveRange({ period: "custom", from: "2026-12-10", to: "2026-12-01" }, now)).toThrow(BadRequestException);
    expect(() => svc.resolveRange({ period: "custom", from: "2024-01-01", to: "2026-12-01" }, now)).toThrow(BadRequestException);
    const ok = svc.resolveRange({ period: "custom", from: "2026-12-01", to: "2026-12-03" }, now);
    expect(ok.period.from.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(ok.period.to.toISOString()).toBe("2026-12-03T22:59:59.999Z");
  });
});
