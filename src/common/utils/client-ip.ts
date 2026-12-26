import { createHash, timingSafeEqual } from "node:crypto";
import type { Request } from "express";

/**
 * The website (Next.js) calls the API on the visitor's behalf. It proves who it is with
 * FRONT_PROXY_SECRET and passes the visitor's address in X-Client-IP. Without the secret
 * those headers are ignored, so nobody else can choose their own address.
 */
export function fromTrustedProxy(req: Request): boolean {
  const secret = process.env.FRONT_PROXY_SECRET;
  const given = req.headers["x-proxy-secret"];
  if (!secret || typeof given !== "string") return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(given), digest(secret));
}

export function clientIp(req: Request): string | undefined {
  const forwarded = req.headers["x-client-ip"];
  if (fromTrustedProxy(req) && typeof forwarded === "string" && forwarded) return forwarded;
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}
