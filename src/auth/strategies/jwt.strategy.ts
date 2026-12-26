import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { AuthService } from "../auth.service.js";
import { AuthUserWithStores } from "../auth.types.js";
import type { Request } from "express";
import { isUploadRequest, UPLOAD_TICKET_USE } from "../upload-ticket.js";

export interface JwtPayload {
  sub: string;
  email: string;
  sid: string | null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private auth: AuthService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: process.env.JWT_SECRET!,
      ignoreExpiration: false,
      passReqToCallback: true,
    });
  }

  
  async validate(req: Request, payload: AuthUserWithStores & { use?: string }) {
    if (!payload?.id) throw new UnauthorizedException();
    if (
      payload.use === UPLOAD_TICKET_USE &&
      !isUploadRequest(req.method, req.path, req.headers["content-type"])
    ) {
      throw new UnauthorizedException();
    }

    const user = await this.auth.validate({
      id: payload.id,
      sid: payload.sid ?? null,
      memberships: payload.memberships ?? {},
    });
    return {...user};
  }
}