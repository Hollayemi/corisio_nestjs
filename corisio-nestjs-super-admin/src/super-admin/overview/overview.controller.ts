import { Controller, Get, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { SAOverviewQueryDto } from "./overview.dto.js";
import { SAOverviewService } from "./overview.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/overview")
export class SAOverviewController {
  constructor(private overview: SAOverviewService) {}

  @Get()
  @RequirePermission(PERMISSIONS.overviewView)
  async get(@Query() q: SAOverviewQueryDto, @Req() req: { user: { role: string } }) {
    return { message: "OK", data: await this.overview.get(q, req.user.role) };
  }
}
