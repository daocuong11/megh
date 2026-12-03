import { AppService, IRequest, MeghAuthentication, currentSession } from "@meghjs/core";
import { User } from "../models/user.model";
import type { CurrentUser } from "./current-user";

/**
 * Who is logged in: the user whose id the session holds. Runs on every
 * request, so `@AuthUser()`, `@auth` and the gates all see the same user.
 */
@AppService
export class SessionAuthentication extends MeghAuthentication<CurrentUser> {
  async authenticate(_request: IRequest): Promise<CurrentUser | null> {
    const session = currentSession();
    const id = session?.get<number>("userId");
    if (!id) return null;

    const user = await User.with("roles.permissions").where("id", id).first();
    // Deleted or deactivated since they logged in: end the session.
    if (!user || !user.is_active) {
      session!.destroy();
      return null;
    }
    return user as CurrentUser;
  }
}
