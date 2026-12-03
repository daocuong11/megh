import { Model, belongsToMany } from "@meghjs/core";
import { Role } from "./role.model";

// Columns read from 20261202100001_create_users_table.ts.
export class User extends Model {
  static readonly table = "users";
  static readonly generated = ["id", "is_active", "last_login_at"] as const;
  static readonly timestamps = true;
  static readonly casts = {
    is_active: "boolean",
    last_login_at: "datetime",
  } as const;
  /** Never in toJSON(), so the hash can't leak into a response. */
  static readonly hidden = ["password"];

  id!: number;
  name!: string;
  email!: string;
  password!: string;
  is_active!: boolean;
  last_login_at!: Date | null;
  created_at!: Date;
  updated_at!: Date;

  roles = belongsToMany(() => Role); // pivot table role_user
}
