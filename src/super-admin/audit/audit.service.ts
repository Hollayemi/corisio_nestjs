import { Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DatabaseService } from "../../database/database.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";

export type AuditEntry = {
  action: string; // "store.approve", "user.suspend", "settings.update"
  entityType: string; // "Store", "User", "Product", "Category", "Payment", "PlatformSettings"
  entityId?: string | null;
  storeId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
};

/**
 * Writes the immutable activity log. There is deliberately no update or delete
 * method: entries are append-only. Pass the transaction client so the entry is
 * committed (or rolled back) together with the change it describes.
 */
@Injectable()
export class AuditService {
  constructor(private db: DatabaseService) {}

  record(entry: AuditEntry, ctx: AuditContext, client: Prisma.TransactionClient | DatabaseService = this.db) {
    return client.auditLog.create({
      data: {
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        storeId: entry.storeId ?? null,
        actorId: ctx.actorId,
        reason: entry.reason ?? null,
        before: (entry.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (entry.after ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      },
    });
  }
}
