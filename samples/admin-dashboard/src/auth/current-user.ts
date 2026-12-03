import type { Row } from "@meghjs/core";
import type { Permission } from "../models/permission.model";
import { SUPER_ROLE, type Role } from "../models/role.model";
import type { User } from "../models/user.model";

/**
 * The logged-in user as SessionAuthentication loads it: with their roles,
 * and each role's permissions (`User.with("roles.permissions")`).
 */
export type CurrentUser = Row<User> & { roles: (Row<Role> & { permissions: Row<Permission>[] })[] };

export function roleSlugs(user: CurrentUser | null | undefined): string[] {
  return user?.roles?.map((r) => r.slug) ?? [];
}

export function hasRole(user: CurrentUser | null | undefined, ...slugs: string[]): boolean {
  const mine = roleSlugs(user);
  return slugs.some((s) => mine.includes(s));
}

export function isSuperAdmin(user: CurrentUser | null | undefined): boolean {
  return hasRole(user, SUPER_ROLE);
}

/** Every permission slug the user's roles grant. */
export function permissionSlugs(user: CurrentUser | null | undefined): string[] {
  const slugs = new Set<string>();
  for (const role of user?.roles ?? []) for (const p of role.permissions ?? []) slugs.add(p.slug);
  return [...slugs].sort();
}

/**
 * Whether the user has any of these permissions. The admin role has them
 * all, so removing permissions from it can't lock anyone out.
 */
export function hasPermission(user: CurrentUser | null | undefined, ...slugs: string[]): boolean {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  const mine = permissionSlugs(user);
  return slugs.some((s) => mine.includes(s));
}
