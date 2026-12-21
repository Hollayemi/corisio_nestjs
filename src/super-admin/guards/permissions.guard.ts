import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PERMISSION_KEY } from "../decorators/require-permission.decorator.js";
import { isPlatformStaff, roleHasPermission, type Permission } from "../permissions.js";

/**
 * Runs after JwtAuthGuard. `req.user` is loaded fresh from the database on every
 * request (and the session checked), so a demoted, suspended or signed-out admin
 * loses access immediately.
 *
 * Deny by default: a route with no declared permission is refused, so a new
 * endpoint can never be open by accident.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const user = context.switchToHttp().getRequest().user;
    if (!user) throw new UnauthorizedException();

    if (!isPlatformStaff(user.role)) {
      throw new ForbiddenException("Platform admin access required");
    }

    const required = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) throw new ForbiddenException("This route has no permission configured");

    if (!roleHasPermission(user.role, required)) {
      throw new ForbiddenException("You don't have permission to do this");
    }
    return true;
  }
}
