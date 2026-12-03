import { Model, belongsToMany } from "@meghjs/core";
import { Role } from "./role.model";

// Columns read from 20261202120000_create_permissions_table.ts.
export class Permission extends Model {
  static readonly table = "permissions";
  static readonly timestamps = true;

  id!: number;
  name!: string;
  slug!: string;
  description!: string | null;
  created_at!: Date;
  updated_at!: Date;

  roles = belongsToMany(() => Role); // pivot table permission_role
}

/** "users.create" → "users": the heading a permission is listed under. */
export function permissionGroup(slug: string): string {
  return slug.includes(".") ? slug.split(".")[0] : "other";
}

/** Permissions by group, in order: [["permissions", [...]], ["roles", [...]], ...]. */
export function groupPermissions<P extends { slug: string }>(permissions: P[]): [string, P[]][] {
  const groups = new Map<string, P[]>();
  for (const p of [...permissions].sort((a, b) => a.slug.localeCompare(b.slug))) {
    const key = permissionGroup(p.slug);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.entries()];
}
