import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { IsString, MaxLength } from "class-validator";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { ReasonDto } from "../common/status.dto.js";
import { SAPayoutsService } from "./payouts.service.js";

class MarkPaidDto {
  @IsString() @MaxLength(100)
  transferReference: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/payouts")
export class SAPayoutsController {
  constructor(private payouts: SAPayoutsService) {}

  @Get()
  @RequirePermission(PERMISSIONS.payoutsView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.payouts.list(q) };
  }

  // declared before ":id" so "summary" isn't read as an id
  @Get("summary")
  @RequirePermission(PERMISSIONS.payoutsView)
  async summary() {
    return { message: "OK", data: await this.payouts.summary() };
  }

  @Get(":id")
  @RequirePermission(PERMISSIONS.payoutsView)
  async detail(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "OK", data: await this.payouts.detail(id, ctx) };
  }

  @Post(":id/approve")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async approve(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "Payout approved", data: await this.payouts.approve(id, ctx) };
  }

  @Post(":id/reject")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async reject(@Param("id") id: string, @Body() dto: ReasonDto, @Audit() ctx: AuditContext) {
    return { message: "Payout rejected", data: await this.payouts.reject(id, dto.reason, ctx) };
  }

  @Post(":id/mark-paid")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async paid(@Param("id") id: string, @Body() dto: MarkPaidDto, @Audit() ctx: AuditContext) {
    return { message: "Payout marked as paid", data: await this.payouts.markPaid(id, dto.transferReference, ctx) };
  }

  @Post(":id/mark-failed")
  @RequirePermission(PERMISSIONS.payoutsManage)
  async failed(@Param("id") id: string, @Body() dto: ReasonDto, @Audit() ctx: AuditContext) {
    return { message: "Payout marked as failed", data: await this.payouts.markFailed(id, dto.reason, ctx) };
  }
}
