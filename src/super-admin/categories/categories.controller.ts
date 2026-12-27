import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard.js";
import { Audit, type AuditContext } from "../decorators/audit-context.decorator.js";
import { RequirePermission } from "../decorators/require-permission.decorator.js";
import { PermissionsGuard } from "../guards/permissions.guard.js";
import { PERMISSIONS } from "../permissions.js";
import { CreateSACategoryDto, UpdateSACategoryDto } from "./categories.dto.js";
import { SACategoriesService } from "./categories.service.js";

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("super-admin/categories")
export class SACategoriesController {
  constructor(private categories: SACategoriesService) {}

  @Get()
  @RequirePermission(PERMISSIONS.productsView)
  async list() {
    return { message: "OK", data: await this.categories.list() };
  }

  @Post()
  @RequirePermission(PERMISSIONS.categoriesManage)
  async create(@Body() dto: CreateSACategoryDto, @Audit() ctx: AuditContext) {
    return { message: "Category created", data: await this.categories.create(dto, ctx) };
  }

  @Delete(":id")
  @RequirePermission(PERMISSIONS.categoriesManage)
  async remove(@Param("id") id: string, @Audit() ctx: AuditContext) {
    return { message: "Category deleted", data: await this.categories.remove(id, ctx) };
  }

  @Patch(":id")
  @RequirePermission(PERMISSIONS.categoriesManage)
  async update(@Param("id") id: string, @Body() dto: UpdateSACategoryDto, @Audit() ctx: AuditContext) {
    return { message: "Category updated", data: await this.categories.update(id, dto, ctx) };
  }
}
