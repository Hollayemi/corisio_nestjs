import { Role } from "../generated/prisma/enums.js";

/**
 * Platform admin permissions. The keys are the SAME strings the admin
 * frontend (corisio_abuja, lib/auth/superAdmin.ts) uses, so keep both in sync.
 *
 * Access is decided here, on the server, on every request. Hiding a button in
 * the UI is not access control.
 */
export const PERMISSIONS = {
  overviewView: "overview.view",
  usersView: "users.view",
  usersManage: "users.manage",
  storeOwnersView: "store_owners.view",
  storeOwnersManage: "store_owners.manage",
  storesView: "stores.view",
  storesManage: "stores.manage",
  productsView: "products.view",
  productsModerate: "products.moderate",
  categoriesManage: "categories.manage",
  ordersView: "orders.view",
  paymentsView: "payments.view",
  paymentsVerify: "payments.verify",
  payoutsView: "payouts.view",
  payoutsManage: "payouts.manage",
  refundsView: "refunds.view",
  refundsManage: "refunds.manage",
  settingsView: "settings.view",
  settingsManage: "settings.manage",
  auditView: "audit.view",
  dispatchView: "dispatch.view",
  dispatchManage: "dispatch.manage",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const ALL = Object.values(PERMISSIONS) as Permission[];

/** Roles that may use /super-admin at all. Customers and store staff never can. */
export const PLATFORM_STAFF_ROLES = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.FINANCE,
  Role.SUPPORT,
  Role.MODERATOR,
] as const;

const P = PERMISSIONS;

/**
 * What each platform role may do. SUPER_ADMIN holds everything; the rest are
 * deliberately narrow (least privilege). A role missing from this map has NO
 * permissions.
 */
export const ROLE_PERMISSIONS: Partial<Record<Role, readonly Permission[]>> = {
  [Role.SUPER_ADMIN]: ALL,
  [Role.ADMIN]: [
    P.overviewView, P.usersView, P.usersManage, P.storeOwnersView, P.storeOwnersManage,
    P.storesView, P.storesManage, P.productsView, P.productsModerate, P.categoriesManage,
    P.ordersView, P.paymentsView, P.payoutsView, P.refundsView, P.settingsView, P.auditView,
    P.dispatchView, P.dispatchManage,
  ],
  [Role.FINANCE]: [
    P.overviewView, P.ordersView, P.paymentsView, P.paymentsVerify, P.payoutsView, P.payoutsManage,
    P.refundsView, P.refundsManage, P.dispatchView,
  ],
  [Role.SUPPORT]: [P.overviewView, P.usersView, P.storeOwnersView, P.storesView, P.ordersView],
  [Role.MODERATOR]: [
    P.overviewView, P.storeOwnersView, P.storesView, P.productsView, P.productsModerate,
    P.categoriesManage,
  ],
};

export function isPlatformStaff(role: Role | string | null | undefined): boolean {
  return !!role && (PLATFORM_STAFF_ROLES as readonly string[]).includes(role);
}

export function permissionsForRole(role: Role | string | null | undefined): Permission[] {
  if (!role) return [];
  return [...(ROLE_PERMISSIONS[role as Role] ?? [])];
}

export function roleHasPermission(role: Role | string | null | undefined, permission: Permission) {
  return isPlatformStaff(role) && permissionsForRole(role).includes(permission);
}
