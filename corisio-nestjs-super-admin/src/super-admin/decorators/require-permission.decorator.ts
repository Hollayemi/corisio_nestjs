import { SetMetadata } from "@nestjs/common";
import type { Permission } from "../permissions.js";

export const PERMISSION_KEY = "super_admin_permission";

/** Every /super-admin handler must declare the permission it needs. */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(PERMISSION_KEY, permission);
