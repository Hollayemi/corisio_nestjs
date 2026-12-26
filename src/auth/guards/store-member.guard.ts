import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { DatabaseService } from "../../database/database.service.js";
import type { StoreMemberRole } from "../../generated/prisma/enums.js";
import { STORE_ROLES_KEY } from "./store-roles.decorator.js";

@Injectable()
export class StoreMemberGuard implements CanActivate {
  constructor(private db: DatabaseService, private reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const user = req.user;
    const storeId = req.storeId;
    if (!storeId) throw new ForbiddenException("Missing store context");

    // Super admins bypass membership
    if (user.role === "SUPER_ADMIN") {
      req.storeRole = "OWNER";
      return true;
    }

    const member = await this.db.storeMember.findFirst({
      where: { userId: user.id, storeId, status: "ACTIVE" },
    });
    if (!member) throw new ForbiddenException("Not a member of this store");

    const allowed = this.reflector.getAllAndOverride<StoreMemberRole[]>(STORE_ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (allowed?.length && !allowed.includes(member.role)) {
      throw new ForbiddenException("Your role in this store doesn't allow this");
    }

    req.storeRole = member.role;
    return true;
  }
}
