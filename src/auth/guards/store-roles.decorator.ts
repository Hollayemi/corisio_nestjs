import { SetMetadata } from "@nestjs/common";
import type { StoreMemberRole } from "../../generated/prisma/enums.js";

export const STORE_ROLES_KEY = "storeRoles";
/** Which store roles may call this route. Without it, any active member may. */
export const StoreRoles = (...roles: StoreMemberRole[]) => SetMetadata(STORE_ROLES_KEY, roles);
