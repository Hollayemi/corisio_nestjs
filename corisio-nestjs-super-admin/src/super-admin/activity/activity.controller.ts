import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAListQueryDto } from "../common/list-query.dto.js";
import { SAActivityService } from "./activity.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/activity-logs")
export class SAActivityController {
  constructor(private activity: SAActivityService) {}

  @Get()
  @RequirePermission(PERMISSIONS.auditView)
  async list(@Query() q: SAListQueryDto) {
    return { message: "OK", data: await this.activity.list(q) };
  }
}
