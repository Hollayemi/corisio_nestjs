import { Body, Controller, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { RouteRequestDto } from "./maps.dto.js";
import { MapsService } from "./maps.service.js";

@Controller("maps")
@UseGuards(JwtAuthGuard)
export class MapsController {
  constructor(private readonly maps: MapsService) {}

  @Post("route")
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async route(@Req() req: any, @Body() dto: RouteRequestDto) {
    return { data: await this.maps.route(req.user.id, dto) };
  }
}
