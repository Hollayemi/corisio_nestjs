import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { DatabaseService } from "../../database/database.service.js";
import { assertStoreWritable } from "./store-status.js";

export { StoreMemberGuard } from "./store-member.guard.js";

@Injectable()
export class StoreContextGuard implements CanActivate {
  constructor(private db: DatabaseService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const user = req.user;
    if (!user) throw new ForbiddenException("Not authenticated");

    // Read from the database, not the token: memberships change while a token lives.
    // An owner who closed a store and opened another must land on the open one.
    const memberships = await this.db.storeMember.findMany({
      where: { userId: user.id, status: "ACTIVE" },
      orderBy: { createdAt: "asc" },
      include: { store: true },
    });
    const membership = memberships.find((m) => m.store.status !== "CLOSED") ?? memberships[0];
    if (!membership) throw new ForbiddenException("Missing store context");

    assertStoreWritable(membership.store.status, req.method);

    req.store = membership.store;
    req.storeId = membership.storeId;
    return true;
  }
}
