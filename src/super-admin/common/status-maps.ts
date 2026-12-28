import { CustomerStatus, ProductStatus, StoreStatus } from "../../generated/prisma/enums.js";

/**
 * The admin frontend speaks lowercase words; the database speaks enums. These
 * maps are the ONLY place they meet, so an unknown value is a 400, never an
 * invalid-enum 500.
 */

/** Customers and store owners. Staff can set these three; INACTIVE is derived and shows as active. */
export const ACCOUNT_STATUS_IN = {
  active: CustomerStatus.ACTIVE,
  suspended: CustomerStatus.SUSPENDED,
  blocked: CustomerStatus.BLOCKED,
} as const;
export type AccountStatusWord = keyof typeof ACCOUNT_STATUS_IN;

export const accountStatusOut = (s: CustomerStatus): AccountStatusWord =>
  s === CustomerStatus.BLOCKED ? "blocked" : s === CustomerStatus.SUSPENDED ? "suspended" : "active";

/** Filter: "active" also matches INACTIVE (a derived state staff don't manage). */
export const accountStatusFilter = (word: string): CustomerStatus[] | null => {
  if (word === "active") return [CustomerStatus.ACTIVE, CustomerStatus.INACTIVE];
  if (word in ACCOUNT_STATUS_IN) return [ACCOUNT_STATUS_IN[word as AccountStatusWord]];
  return null;
};

export const STORE_STATUS_IN = {
  pending: StoreStatus.PENDING,
  approved: StoreStatus.ACTIVE,
  rejected: StoreStatus.REJECTED,
  suspended: StoreStatus.SUSPENDED,
  closed: StoreStatus.CLOSED,
} as const;
export const storeStatusOut = (s: StoreStatus) =>
  (Object.keys(STORE_STATUS_IN) as (keyof typeof STORE_STATUS_IN)[]).find((k) => STORE_STATUS_IN[k] === s)!;

export const PRODUCT_STATUS_IN = {
  pending: [ProductStatus.PENDING_REVIEW],
  published: [ProductStatus.ACTIVE, ProductStatus.UNCONFIRMED],
  rejected: [ProductStatus.REJECTED],
  suspended: [ProductStatus.SUSPENDED],
  draft: [ProductStatus.DRAFT, ProductStatus.INACTIVE],
} as const;
export const productStatusOut = (s: ProductStatus) =>
  s === ProductStatus.PENDING_REVIEW ? "pending"
  : s === ProductStatus.ACTIVE || s === ProductStatus.UNCONFIRMED ? "published"
  : s === ProductStatus.REJECTED ? "rejected"
  : s === ProductStatus.SUSPENDED ? "suspended"
  : "draft";
