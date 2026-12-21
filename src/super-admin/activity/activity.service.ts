import { Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DatabaseService } from "../../database/database.service.js";
import { dateRange, pageArgs, paged, parseSort } from "../common/helpers.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";

/** Read-only. Nothing in the platform admin can edit or delete an audit entry. */
@Injectable()
export class SAActivityService {
  constructor(private db: DatabaseService) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.AuditLogWhereInput[] = [];
    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { action: { contains: s, mode: "insensitive" } },
          { entityId: s },
          { reason: { contains: s, mode: "insensitive" } },
          { actor: { name: { contains: s, mode: "insensitive" } } },
        ],
      });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ createdAt: range });
    const where: Prisma.AuditLogWhereInput = and.length ? { AND: and } : {};

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.auditLog.findMany({
        where,
        include: { actor: { select: { name: true, role: true } } },
        orderBy: parseSort(q.sort, ["createdAt"], { createdAt: "desc" }),
        skip,
        take,
      }),
      this.db.auditLog.count({ where }),
    ]);

    return paged(
      rows.map((l) => ({
        id: l.id,
        action: l.action,
        actor: l.actor?.name ?? "system",
        actorRole: l.actor?.role ?? null,
        target: l.entityId ? `${l.entityType} ${l.entityId}` : l.entityType,
        reason: l.reason,
        ip: l.ip,
        requestId: null as string | null,
        createdAt: l.createdAt.toISOString(),
      })),
      total,
      q.page,
      q.perPage,
    );
  }
}
