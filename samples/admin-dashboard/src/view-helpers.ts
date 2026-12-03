import { currentSession, requestContext, type MeghApplication } from "@meghjs/core";
import { hasPermission, hasRole, isSuperAdmin, permissionSlugs, type CurrentUser } from "./auth/current-user";
import type { FormErrors } from "./forms";
import { groupPermissions } from "./models/permission.model";

/**
 * Helpers every view can use. `share()` data is the same object for every
 * request, so these are getters and functions that read the *current*
 * request when the view renders, never values captured at boot.
 *
 *   {{ auth.user.name }}            the logged-in user
 *   @if(auth.is('admin')) … @endif  role check
 *   {{ form.old('email') }}         what was typed before a failed submit
 *   {{ form.error('email') }}       its error message, if any
 */
export function shareViewHelpers(app: MeghApplication) {
  const views = app.getViews();

  views.share("appName", "Megh Admin");

  views.share("auth", {
    get user() {
      return requestContext.getUser<CurrentUser>() ?? null;
    },
    is(...roles: string[]) {
      return hasRole(requestContext.getUser<CurrentUser>(), ...roles);
    },
    /** Has any of these permissions: `auth.can('users.view', 'roles.manage')`. */
    can(...slugs: string[]) {
      return hasPermission(requestContext.getUser<CurrentUser>(), ...slugs);
    },
    /** Every permission slug the user's roles grant. */
    get permissions() {
      return permissionSlugs(requestContext.getUser<CurrentUser>());
    },
    get isSuperAdmin() {
      return isSuperAdmin(requestContext.getUser<CurrentUser>());
    },
  });

  /** Permissions grouped by the part before the dot, for the checkbox grids. */
  views.share("groupPermissions", groupPermissions);

  views.share("form", {
    error(field: string): string | undefined {
      return currentSession()?.get<FormErrors>("errors")?.[field];
    },
    /** Bulma's `is-danger` when the field failed validation. */
    invalid(field: string): string {
      return this.error(field) ? "is-danger" : "";
    },
    old(field: string, fallback: unknown = ""): unknown {
      const old = currentSession()?.get<Record<string, unknown>>("old");
      return old && field in old ? old[field] : fallback;
    },
  });

  views.share("formatDate", (value: Date | string | null | undefined) =>
    value ? new Date(value).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" }) : "—",
  );

  views.share("initials", (name: string) =>
    name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join(""),
  );
}
