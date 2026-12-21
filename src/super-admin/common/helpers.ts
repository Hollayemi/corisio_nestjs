import { BadRequestException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";

/** Nigeria has no daylight saving: Africa/Lagos is always UTC+1. */
const LAGOS_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const startOfLagosDay = (d: Date) =>
  new Date(Math.floor((d.getTime() + LAGOS_MS) / DAY_MS) * DAY_MS - LAGOS_MS);

export const endOfLagosDay = (d: Date) => new Date(startOfLagosDay(d).getTime() + DAY_MS - 1);

/** "2026-12-20" for the Lagos calendar day containing `d`. */
export const lagosDateKey = (d: Date) => new Date(d.getTime() + LAGOS_MS).toISOString().slice(0, 10);

export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** `from`/`to` query values -> a Prisma date filter. Date-only values cover whole Lagos days. */
export function dateRange(from?: string, to?: string): { gte?: Date; lte?: Date } | undefined {
  const out: { gte?: Date; lte?: Date } = {};
  if (from) {
    const d = new Date(DATE_ONLY.test(from) ? `${from}T00:00:00+01:00` : from);
    if (Number.isNaN(d.getTime())) throw new BadRequestException("Invalid 'from' date");
    out.gte = d;
  }
  if (to) {
    const d = new Date(DATE_ONLY.test(to) ? `${to}T23:59:59.999+01:00` : to);
    if (Number.isNaN(d.getTime())) throw new BadRequestException("Invalid 'to' date");
    out.lte = d;
  }
  if (out.gte && out.lte && out.gte > out.lte) {
    throw new BadRequestException("'from' must be on or before 'to'");
  }
  return out.gte || out.lte ? out : undefined;
}

export type Paged<T> = { items: T[]; total: number; page: number; perPage: number };

export const pageArgs = (page = 1, perPage = 20) => ({
  skip: (page - 1) * perPage,
  take: perPage,
});

export const paged = <T>(items: T[], total: number, page = 1, perPage = 20): Paged<T> => ({
  items,
  total,
  page,
  perPage,
});

/** "-createdAt" -> { createdAt: "desc" } when the field is on the allow-list, else the default. */
export function parseSort<K extends string>(
  sort: string | undefined,
  allowed: readonly K[],
  fallback: Record<string, "asc" | "desc">,
): Record<string, "asc" | "desc"> {
  if (!sort) return fallback;
  const desc = sort.startsWith("-");
  const field = (desc ? sort.slice(1) : sort) as K;
  return allowed.includes(field) ? { [field]: desc ? "desc" : "asc" } : fallback;
}

export const num = (d: Prisma.Decimal | number | null | undefined): number =>
  d === null || d === undefined ? 0 : Number(d);

export const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export const lower = (s: string) => s.toLowerCase();

/** At least 5 real characters, otherwise the audit trail would hold useless reasons like "x". */
export function requireReason(reason: string | undefined | null): string {
  const r = reason?.trim() ?? "";
  if (r.length < 5) throw new BadRequestException("A reason of at least 5 characters is required");
  return r;
}
