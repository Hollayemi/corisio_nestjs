import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { DeliveryType, ProductModeration } from "../../generated/prisma/enums.js";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuditContext } from "../decorators/audit-context.decorator.js";
import { num } from "../common/helpers.js";
import type { UpdateSASettingsDto } from "./settings.dto.js";

type Row = Prisma.PlatformSettingsGetPayload<object>;

const out = (s: Row) => ({
  commissionPercent: num(s.commissionPercent),
  dispatchCommissionPercent: num(s.dispatchCommissionPercent),
  productModeration: s.productModeration.toLowerCase() as "immediate" | "moderated",
  fulfilmentMethods: s.fulfilmentMethods.map((m) => m.toLowerCase()) as ("pickup" | "delivery")[],
  minWithdrawal: s.minWithdrawal === null ? null : num(s.minWithdrawal),
  currency: s.currency,
});

/** The platform's policy lives in one row, not in code. */
@Injectable()
export class SASettingsService {
  constructor(
    private db: DatabaseService,
    private audit: AuditService,
  ) {}

  private current() {
    return this.db.platformSettings.upsert({ where: { id: "platform" }, update: {}, create: { id: "platform" } });
  }

  async get() {
    return out(await this.current());
  }

  async update(dto: UpdateSASettingsDto, ctx: AuditContext) {
    const before = await this.current();
    const data: Prisma.PlatformSettingsUncheckedUpdateInput = { updatedById: ctx.actorId };
    let changed = false;

    if (dto.commissionPercent !== undefined && dto.commissionPercent !== num(before.commissionPercent)) {
      data.commissionPercent = new Prisma.Decimal(dto.commissionPercent);
      changed = true;
    }
    if (dto.dispatchCommissionPercent !== undefined && dto.dispatchCommissionPercent !== num(before.dispatchCommissionPercent)) {
      data.dispatchCommissionPercent = new Prisma.Decimal(dto.dispatchCommissionPercent);
      changed = true;
    }
    if (dto.productModeration !== undefined) {
      const v = dto.productModeration.toUpperCase() as ProductModeration;
      if (v !== before.productModeration) {
        data.productModeration = v;
        changed = true;
      }
    }
    if (dto.fulfilmentMethods !== undefined) {
      const v = dto.fulfilmentMethods.map((m) => m.toUpperCase() as DeliveryType).sort();
      if (JSON.stringify(v) !== JSON.stringify([...before.fulfilmentMethods].sort())) {
        data.fulfilmentMethods = v;
        changed = true;
      }
    }
    if (dto.minWithdrawal !== undefined) {
      const prev = before.minWithdrawal === null ? null : num(before.minWithdrawal);
      if (dto.minWithdrawal !== prev) {
        data.minWithdrawal = dto.minWithdrawal === null ? null : new Prisma.Decimal(dto.minWithdrawal);
        changed = true;
      }
    }
    if (!changed) throw new BadRequestException("Nothing to change");

    return this.db.$transaction(async (tx) => {
      const after = await tx.platformSettings.update({ where: { id: "platform" }, data });
      await this.audit.record(
        {
          action: "settings.update",
          entityType: "PlatformSettings",
          entityId: "platform",
          before: out(before),
          after: out(after),
          reason: dto.reason.trim(),
        },
        ctx,
        tx,
      );
      return out(after);
    });
  }
}
