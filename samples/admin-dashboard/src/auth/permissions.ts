/**
 * The permissions the code checks. The seeder writes them to the
 * `permissions` table, and roles grant them. Each one is also a gate of the
 * same name (src/auth/gates.ts), so views use `@can('users.create')` and
 * routes use `@Authorized({ permissions: ['users.create'] })`.
 *
 * These can't be deleted or have their slug changed in the UI. Admins can
 * add more (e.g. for a feature you're about to build) and grant them.
 */
export const PERMISSIONS = [
  { slug: "users.view", name: "View users", description: "See the user list." },
  { slug: "users.create", name: "Create users", description: "Add users and set their roles." },
  { slug: "users.update", name: "Edit users", description: "Change users' details, roles and status." },
  { slug: "users.delete", name: "Delete users", description: "Remove users." },
  { slug: "roles.manage", name: "Manage roles", description: "Create, edit and delete roles, and grant them permissions." },
  { slug: "permissions.manage", name: "Manage permissions", description: "Create, edit and delete permissions." },
] as const;

export type PermissionSlug = (typeof PERMISSIONS)[number]["slug"];

export const SYSTEM_PERMISSIONS: readonly string[] = PERMISSIONS.map((p) => p.slug);
