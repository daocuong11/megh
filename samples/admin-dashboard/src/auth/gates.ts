import type { MeghApplication, Row } from "@meghjs/core";
import { SYSTEM_ROLES, type Role } from "../models/role.model";
import type { Permission } from "../models/permission.model";
import { hasPermission, type CurrentUser } from "./current-user";
import { PERMISSIONS, SYSTEM_PERMISSIONS } from "./permissions";

/**
 * Named checks for `@can(...)` in views and `gate.authorize(...)` in code.
 * Guests are denied before these run.
 *
 * Every permission is a gate of the same name: `@can('users.create')`.
 * A few more add a rule about the record itself.
 */
export function defineGates(app: MeghApplication) {
  for (const { slug } of PERMISSIONS) {
    app.defineGate(slug, (user: CurrentUser) => hasPermission(user, slug));
  }

  // Nobody deletes themselves: they'd lock themselves out.
  app.defineGate("delete-user", (user: CurrentUser, target: { id: number }) =>
    hasPermission(user, "users.delete") && user.id !== target.id,
  );

  // The roles the app depends on stay.
  app.defineGate("delete-role", (user: CurrentUser, role: Row<Role>) =>
    hasPermission(user, "roles.manage") && !SYSTEM_ROLES.includes(role.slug),
  );

  // The permissions the code checks stay.
  app.defineGate("delete-permission", (user: CurrentUser, permission: Row<Permission>) =>
    hasPermission(user, "permissions.manage") && !SYSTEM_PERMISSIONS.includes(permission.slug),
  );
}
