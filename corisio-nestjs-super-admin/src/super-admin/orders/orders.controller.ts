import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { SAOrdersService } from "./orders.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/orders")
export class SAOrdersController {
  constructor(private orders: SAOrdersService) {}

  @Get()
  @RequirePermission(PERMISSIONS.ordersView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.orders.list(q) };
  }

  @Get(":id")
  @RequirePermission(PERMISSIONS.ordersView)
  async detail(@Param("id") id: string) {
    return { message: "OK", data: await this.orders.detail(id) };
  }
}
