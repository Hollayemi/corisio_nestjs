import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { ReasonDto, StatusChangeDto } from "../common/status.dto.js";
import { SAStoresService } from "./stores.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/stores")
export class SAStoresController {
  constructor(private stores: SAStoresService) {}

  @Get()
  @RequirePermission(PERMISSIONS.storesView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.stores.list(q) };
  }

  @Get(":id")
  @RequirePermission(PERMISSIONS.storesView)
  async detail(@Param("id") id: string) {
    return { message: "OK", data: await this.stores.detail(id) };
  }

  @Post(":id/approve")
  @RequirePermission(PERMISSIONS.storesManage)
  async approve(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "Store approved", data: await this.stores.approve(id, ctx) };
  }

  @Post(":id/reject")
  @RequirePermission(PERMISSIONS.storesManage)
  async reject(@Param("id") id: string, @Body() dto: ReasonDto, @Audit() ctx: AuditContext) {
    return { message: "Store rejected", data: await this.stores.reject(id, dto.reason, ctx) };
  }

  @Patch(":id/status")
  @RequirePermission(PERMISSIONS.storesManage)
  async status(@Param("id") id: string, @Body() dto: StatusChangeDto, @Audit() ctx: AuditContext) {
    return { message: "Store status updated", data: await this.stores.setStatus(id, dto, ctx) };
  }
}
