import { AppService, Model } from "@meghjs/core";
import type { RoleForm } from "../dtos/role.dto";
import { Role } from "../models/role.model";

@AppService
export class RoleService {
  /** Every role, with `users_count` and `permissions_count`. */
  listWithCounts() {
    return Role.withCount("users").withCount("permissions").orderBy("name").get();
  }

  all() {
    return Role.query().orderBy("name").get();
  }

  /** A role with the permissions it grants. */
  find(id: number) {
    return Role.with("permissions").where("id", id).firstOrFail();
  }

  slugTaken(slug: string, exceptId?: number) {
    const q = Role.where("slug", slug);
    if (exceptId) q.where("id", "!=", exceptId);
    return q.exists();
  }

  /** Create a role and grant it permissions, in one transaction. */
  create(form: RoleForm, permissionIds: number[]) {
    return Model.transaction(async () => {
      const role = await Role.create({ name: form.name, slug: form.slug, description: form.description ?? null });
      await role.related("permissions").sync(permissionIds);
      return role;
    });
  }

  /** Save the details and make the granted permissions exactly `permissionIds`. */
  update(id: number, form: RoleForm, permissionIds: number[]) {
    return Model.transaction(async () => {
      const role = await Role.findOrFail(id);
      await role.fill({ name: form.name, slug: form.slug, description: form.description ?? null }).save();
      await role.related("permissions").sync(permissionIds);
      return role;
    });
  }

  async delete(id: number) {
    const role = await Role.findOrFail(id);
    await Model.transaction(async () => {
      await role.related("users").detach();
      await role.related("permissions").detach();
      await role.delete();
    });
  }
}
