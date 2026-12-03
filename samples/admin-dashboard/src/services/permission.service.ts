import { AppService, Model } from "@meghjs/core";
import type { PermissionForm } from "../dtos/permission.dto";
import { Permission } from "../models/permission.model";

@AppService
export class PermissionService {
  /** Every permission with the roles that grant it. */
  listWithRoles() {
    return Permission.with("roles").orderBy("slug").get();
  }

  all() {
    return Permission.query().orderBy("slug").get();
  }

  count() {
    return Permission.count();
  }

  find(id: number) {
    return Permission.findOrFail(id);
  }

  slugTaken(slug: string, exceptId?: number) {
    const q = Permission.where("slug", slug);
    if (exceptId) q.where("id", "!=", exceptId);
    return q.exists();
  }

  create(form: PermissionForm) {
    return Permission.create({ name: form.name, slug: form.slug, description: form.description ?? null });
  }

  async update(id: number, form: PermissionForm) {
    const permission = await Permission.findOrFail(id);
    return permission.fill({ name: form.name, slug: form.slug, description: form.description ?? null }).save();
  }

  /** Delete it and take it away from every role, in one transaction. */
  async delete(id: number) {
    const permission = await Permission.findOrFail(id);
    await Model.transaction(async () => {
      await permission.related("roles").detach();
      await permission.delete();
    });
  }
}
