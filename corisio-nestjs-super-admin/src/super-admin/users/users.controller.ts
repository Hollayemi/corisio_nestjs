import { Body, Controller, Get, Param, Patch, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { StatusChangeDto } from "../common/status.dto.js";
import { SAUsersService } from "./users.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/users")
export class SAUsersController {
  constructor(private users: SAUsersService) {}

  @Get()
  @RequirePermission(PERMISSIONS.usersView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.users.list(q) };
  }

  @Get(":id")
  @RequirePermission(PERMISSIONS.usersView)
  async detail(@Param("id") id: string) {
    return { message: "OK", data: await this.users.detail(id) };
  }

  @Patch(":id/status")
  @RequirePermission(PERMISSIONS.usersManage)
  async status(@Param("id") id: string, @Body() dto: StatusChangeDto, @Audit() ctx: AuditContext) {
    return { message: "User status updated", data: await this.users.changeStatus(id, dto, ctx, "customer") };
  }
}
