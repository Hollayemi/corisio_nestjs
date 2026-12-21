import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DatabaseService } from "../../database/database.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { dateRange, pageArgs, paged, parseSort } from "../common/helpers.js";
import type { SAListQueryDto } from "../common/list-query.dto.js";
import type { StatusChangeDto } from "../common/status.dto.js";
import { accountStatusFilter, accountStatusOut } from "../common/status-maps.js";
import { SAUsersService } from "../users/users.service.js";

/** A store owner is a user who is OWNER of one or more stores. */
@Injectable()
export class SAStoreOwnersService {
  constructor(
    private db: DatabaseService,
    private users: SAUsersService,
  ) {}

  async list(q: SAListQueryDto) {
    const and: Prisma.UserWhereInput[] = [{ storeMemberships: { some: { role: "OWNER" } } }];

    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({
        OR: [
          { id: s },
          { name: { contains: s, mode: "insensitive" } },
          { email: { contains: s, mode: "insensitive" } },
          { phone: { contains: s } },
        ],
      });
    }
    if (q.status) {
      const set = accountStatusFilter(q.status);
      if (!set) throw new BadRequestException("Unknown status");
      and.push({ customerStatus: { in: set } });
    }
    const range = dateRange(q.from, q.to);
    if (range) and.push({ createdAt: range });
    const where: Prisma.UserWhereInput = { AND: and };

    const { skip, take } = pageArgs(q.page, q.perPage);
    const [rows, total] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: parseSort(q.sort, ["createdAt", "name"], { createdAt: "desc" }),
        skip,
        take,
        select: {
          id: true, name: true, email: true, phone: true, createdAt: true, customerStatus: true,
          storeMemberships: { where: { role: "OWNER" }, select: { storeId: true } },
        },
      }),
      this.db.user.count({ where }),
    ]);

    return paged(
      rows.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        createdAt: u.createdAt.toISOString(),
        storesCount: u.storeMemberships.length,
        status: accountStatusOut(u.customerStatus),
      })),
      total,
      q.page,
      q.perPage,
    );
  }

  changeStatus(id: string, dto: StatusChangeDto, ctx: AuditContext) {
    return this.users.changeStatus(id, dto, ctx, "owner");
  }
}
