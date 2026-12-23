import { Body, Controller, Get, Param, Patch, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { StatusChangeDto } from "../common/status.dto.js";
import { SAStoreOwnersService } from "./store-owners.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/store-owners")
export class SAStoreOwnersController {
  constructor(private owners: SAStoreOwnersService) {}

  @Get()
  @RequirePermission(PERMISSIONS.storeOwnersView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.owners.list(q) };
  }

  @Get(":id")
  @RequirePermission(PERMISSIONS.storeOwnersView)
  async detail(@Param("id") id: string, @Req() req: { user: { role: string } }) {
    return { message: "OK", data: await this.owners.detail(id, req.user.role) };
  }

  @Patch(":id/status")
  @RequirePermission(PERMISSIONS.storeOwnersManage)
  async status(@Param("id") id: string, @Body() dto: StatusChangeDto, @Audit() ctx: AuditContext) {
    return { message: "Store owner status updated", data: await this.owners.changeStatus(id, dto, ctx) };
  }
}
