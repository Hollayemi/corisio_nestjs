import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { DatabaseService } from "../../database/database.service.js";
import { assertStoreWritable } from "./store-status.js";

/** For routes that name the store in the URL (/stores/:storeId/...). Membership is checked by the service. */
@Injectable()
export class StoreWritableGuard implements CanActivate {
  constructor(private db: DatabaseService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const storeId: string | undefined = req.params?.storeId;
    if (!storeId) return true;
    const store = await this.db.store.findUnique({ where: { id: storeId }, select: { status: true } });
    if (store) assertStoreWritable(store.status, req.method);
    return true;
  }
}
