import { Model, belongsToMany } from "@meghjs/core";
import { Permission } from "./permission.model";
import { User } from "./user.model";

// Columns read from 20261202100000_create_roles_table.ts.
export class Role extends Model {
  static readonly table = "roles";
  static readonly timestamps = true;

  id!: number;
  name!: string;
  slug!: string;
  description!: string | null;
  created_at!: Date;
  updated_at!: Date;

  users = belongsToMany(() => User); // pivot table role_user
  permissions = belongsToMany(() => Permission); // pivot table permission_role
}

/** Roles the app relies on. They can be renamed but not deleted. */
export const SYSTEM_ROLES: readonly string[] = ["admin", "user"];

/** Has every permission, whatever is ticked, so nobody can lock admins out. */
export const SUPER_ROLE = "admin";

/** The role every new sign-up gets. */
export const DEFAULT_ROLE = "user";
