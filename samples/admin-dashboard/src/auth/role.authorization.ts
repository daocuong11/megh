import { CanAuthorize, HttpExceptions, IRequest } from "@meghjs/core";
import { hasPermission, hasRole, type CurrentUser } from "./current-user";

export interface AccessOptions {
  /** Any one of these roles. */
  roles?: string[];
  /** Any one of these permissions (the admin role has them all). */
  permissions?: string[];
}

/**
 * The check behind `@Authorized(...)`: a logged-in user (else 401, which
 * `loginPath` turns into a redirect to /login), then the options (else 403):
 *
 *   @Authorized({ permissions: ["users.create"] })
 *   @Authorized({ roles: ["admin"] })
 */
@CanAuthorize
export class RoleAuthorization {
  authorize(req: IRequest, options?: AccessOptions) {
    const user = req.user as CurrentUser | undefined;
    if (!user) throw HttpExceptions.unauthorized("Please log in.");
    if (options?.roles?.length && !hasRole(user, ...options.roles)) return false;
    if (options?.permissions?.length && !hasPermission(user, ...options.permissions)) return false;
  }
}
