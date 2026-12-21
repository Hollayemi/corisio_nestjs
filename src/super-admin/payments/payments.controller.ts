import { Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { SAPaymentsService } from "./payments.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/transactions")
export class SAPaymentsController {
  constructor(private payments: SAPaymentsService) {}

  @Get()
  @RequirePermission(PERMISSIONS.paymentsView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.payments.list(q) };
  }

  @Get(":id")
  @RequirePermission(PERMISSIONS.paymentsView)
  async detail(@Param("id") id: string) {
    return { message: "OK", data: await this.payments.detail(id) };
  }

  @Post(":id/verify")
  @RequirePermission(PERMISSIONS.paymentsVerify)
  async verify(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "Payment checked with the provider", data: await this.payments.verify(id, ctx) };
  }
}
