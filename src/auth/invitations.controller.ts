import { Body, Controller, Get, Headers, Post, Query, Req } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { clientIp } from "../common/utils/client-ip.js";
import { AuthService } from "./auth.service.js";
import { AcceptInvitationDto } from "./dto/register.dto.js";

/** Public: the token in the invitation email is the credential. */
@Throttle({ default: { limit: 10, ttl: 60_000 } })
@Controller("admin/invitations")
export class InvitationsController {
  constructor(private auth: AuthService) {}

  @Get("verify")
  verify(@Query("token") token: string) {
    return this.auth.verifyInvite(token);
  }

  @Post("accept")
  accept(
    @Body() dto: AcceptInvitationDto,
    @Headers("user-agent") userAgent: string | undefined,
    @Req() req: Request,
  ) {
    return this.auth.acceptInvite(dto.token, dto, userAgent, clientIp(req));
  }
}
