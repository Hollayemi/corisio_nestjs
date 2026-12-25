import { applyDecorators, CanActivate, ExecutionContext, ForbiddenException, Injectable, mixin, Type, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { Role } from "../generated/prisma/enums.js";

/** The role is read from the database on every request, so a removed rider loses access at once. */
function hasRole(...roles: Role[]): Type<CanActivate> {
  @Injectable()
  class RoleGuard implements CanActivate {
    canActivate(context: ExecutionContext) {
      const user = context.switchToHttp().getRequest().user;
      if (!user || !roles.includes(user.role)) {
        throw new ForbiddenException("You don't have access to dispatch");
      }
      return true;
    }
  }
  return mixin(RoleGuard);
}

/** The dispatch desk. Super admins may enter too, to set up the first dispatcher. */
export const DeskOnly = () => applyDecorators(UseGuards(JwtAuthGuard, hasRole(Role.DISPATCHER, Role.SUPER_ADMIN)));
export const RiderOnly = () => applyDecorators(UseGuards(JwtAuthGuard, hasRole(Role.RIDER)));
export const DispatcherOnly = () => applyDecorators(UseGuards(JwtAuthGuard, hasRole(Role.DISPATCHER)));
