import {
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { StoreContextGuard, StoreMemberGuard } from "../auth/guards/store-context.guard.js";
import { AdminOverviewService } from "./admin-overview.service.js";
import { GetTopProductsDto } from "./dto/get-top-products.dto.js";
import { GetOverviewDto } from "./dto/get-overview.dto.js";

@UseGuards(JwtAuthGuard, StoreContextGuard, StoreMemberGuard)
@Controller("admin/overview")
export class AdminOverviewController {
  constructor(private svc: AdminOverviewService) {}

  @Get()
  async summary(@Req() req: any, @Query() dto: GetOverviewDto) {
    return {
      message: "OK",
      data: await this.svc.summary(req.storeId, dto.period),
    };
  }

  @Get("top-products")
  async topProducts(@Req() req: any, @Query() dto: GetTopProductsDto) {
    return {
      message: "OK",
      data: await this.svc.topProducts(req.storeId, dto),
    };
  }
}