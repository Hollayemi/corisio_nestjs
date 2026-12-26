import { ExecutionContext, Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import type { Request } from "express";
import { clientIp, fromTrustedProxy } from "../utils/client-ip.js";

/** Rate limits per visitor, including visitors who arrive through the website's proxy. */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return clientIp(req as Request) ?? "unknown";
  }

  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    // The website's own server-side rendering (no visitor address attached).
    return fromTrustedProxy(req) && !req.headers["x-client-ip"];
  }
}
