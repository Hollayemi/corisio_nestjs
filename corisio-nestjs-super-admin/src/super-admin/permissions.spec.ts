import { ExecutionContext, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PERMISSION_KEY } from "./decorators/require-permission.decorator.js";
import { PermissionsGuard } from "./guards/permissions.guard.js";
import { PERMISSIONS, isPlatformStaff, permissionsForRole, roleHasPermission } from "./permissions.js";

describe("platform permissions", () => {
  it("only the five platform roles count as staff", () => {
    for (const r of ["SUPER_ADMIN", "ADMIN", "FINANCE", "SUPPORT", "MODERATOR"]) expect(isPlatformStaff(r)).toBe(true);
    for (const r of ["CUSTOMER", "HAS_STORE", "", null, undefined, "super_admin"]) expect(isPlatformStaff(r as string)).toBe(false);
  });

  it("SUPER_ADMIN holds every permission", () => {
    for (const p of Object.values(PERMISSIONS)) expect(roleHasPermission("SUPER_ADMIN", p)).toBe(true);
  });

  it("customers and store owners hold none, even for view permissions", () => {
    for (const p of Object.values(PERMISSIONS)) {
      expect(roleHasPermission("CUSTOMER", p)).toBe(false);
      expect(roleHasPermission("HAS_STORE", p)).toBe(false);
    }
    expect(permissionsForRole("CUSTOMER")).toEqual([]);
  });

  it("keeps each role least-privilege", () => {
    expect(roleHasPermission("SUPPORT", PERMISSIONS.usersManage)).toBe(false);
    expect(roleHasPermission("SUPPORT", PERMISSIONS.paymentsView)).toBe(false);
    expect(roleHasPermission("FINANCE", PERMISSIONS.usersView)).toBe(false);
    expect(roleHasPermission("FINANCE", PERMISSIONS.paymentsVerify)).toBe(true);
    expect(roleHasPermission("MODERATOR", PERMISSIONS.productsModerate)).toBe(true);
    expect(roleHasPermission("MODERATOR", PERMISSIONS.storesManage)).toBe(false);
    expect(roleHasPermission("ADMIN", PERMISSIONS.settingsManage)).toBe(false);
    expect(roleHasPermission("ADMIN", PERMISSIONS.settingsView)).toBe(true);
  });

  it("returns a copy so callers can't mutate the role table", () => {
    const list = permissionsForRole("ADMIN");
    list.length = 0;
    expect(permissionsForRole("ADMIN").length).toBeGreaterThan(0);
  });
});

describe("PermissionsGuard", () => {
  const guardFor = (required: string | undefined, user: unknown) => {
    const reflector = { getAllAndOverride: (key: string) => (key === PERMISSION_KEY ? required : undefined) } as unknown as Reflector;
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => null,
      getClass: () => null,
    } as unknown as ExecutionContext;
    return () => new PermissionsGuard(reflector).canActivate(ctx);
  };

  it("401 without a user", () => {
    expect(guardFor(PERMISSIONS.usersView, undefined)).toThrow(UnauthorizedException);
  });
  it("403 for non-staff, whatever the route needs", () => {
    expect(guardFor(PERMISSIONS.usersView, { role: "CUSTOMER" })).toThrow(ForbiddenException);
    expect(guardFor(PERMISSIONS.usersView, { role: "HAS_STORE" })).toThrow(ForbiddenException);
  });
  it("403 when the route declares no permission (deny by default), even for a super admin", () => {
    expect(guardFor(undefined, { role: "SUPER_ADMIN" })).toThrow(ForbiddenException);
  });
  it("403 when staff lack the permission, passes when they have it", () => {
    expect(guardFor(PERMISSIONS.usersManage, { role: "SUPPORT" })).toThrow(ForbiddenException);
    expect(guardFor(PERMISSIONS.usersView, { role: "SUPPORT" })()).toBe(true);
    expect(guardFor(PERMISSIONS.settingsManage, { role: "SUPER_ADMIN" })()).toBe(true);
  });
});
