import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { ReasonDto, StatusChangeDto } from "../common/status.dto.js";
import { SAProductsService } from "./products.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/products")
export class SAProductsController {
  constructor(private products: SAProductsService) {}

  @Get()
  @RequirePermission(PERMISSIONS.productsView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.products.list(q) };
  }

  @Post(":id/approve")
  @RequirePermission(PERMISSIONS.productsModerate)
  async approve(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "Product approved", data: await this.products.approve(id, ctx) };
  }

  @Post(":id/reject")
  @RequirePermission(PERMISSIONS.productsModerate)
  async reject(@Param("id") id: string, @Body() dto: ReasonDto, @Audit() ctx: AuditContext) {
    return { message: "Product rejected", data: await this.products.reject(id, dto.reason, ctx) };
  }

  @Patch(":id/status")
  @RequirePermission(PERMISSIONS.productsModerate)
  async status(@Param("id") id: string, @Body() dto: StatusChangeDto, @Audit() ctx: AuditContext) {
    return { message: "Product status updated", data: await this.products.setStatus(id, dto, ctx) };
  }
}
