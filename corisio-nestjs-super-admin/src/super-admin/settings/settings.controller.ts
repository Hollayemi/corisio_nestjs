import { Body, Controller, Get, Patch, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { UpdateSASettingsDto } from "./settings.dto.js";
import { SASettingsService } from "./settings.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/settings")
export class SASettingsController {
  constructor(private settings: SASettingsService) {}

  @Get()
  @RequirePermission(PERMISSIONS.settingsView)
  async get() {
    return { message: "OK", data: await this.settings.get() };
  }

  @Patch()
  @RequirePermission(PERMISSIONS.settingsManage)
  async update(@Body() dto: UpdateSASettingsDto, @Audit() ctx: AuditContext) {
    return { message: "Settings saved", data: await this.settings.update(dto, ctx) };
  }
}
