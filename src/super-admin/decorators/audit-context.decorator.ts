import { createParamDecorator, ExecutionContext } from "@nestjs/common";

/** Who is acting and from where. Passed to services that write audit entries. */
export type AuditContext = {
  actorId: string;
  actorName: string;
  actorRole: string;
  ip: string | null;
  userAgent: string | null;
};

export const Audit = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuditContext => {
  const req = ctx.switchToHttp().getRequest();
  return {
    actorId: req.user.id,
    actorName: req.user.name,
    actorRole: req.user.role,
    ip: req.ip ?? null,
    userAgent: (req.headers?.["user-agent"] as string | undefined)?.slice(0, 300) ?? null,
  };
});
