import {
  Controller,
  Authorized,
  Body,
  Delete,
  Get,
  MeghSession,
  Param,
  Post,
  Put,
  Results,
  Session,
  gate,
} from "@meghjs/core";
import { SYSTEM_PERMISSIONS } from "../auth/permissions";
import { PermissionForm } from "../dtos/permission.dto";
import { backWithErrors, validateForm } from "../forms";
import { groupPermissions } from "../models/permission.model";
import { PermissionService } from "../services/permission.service";

/**
 * The permission list: needs `permissions.manage`. Which roles grant a
 * permission is set on the role's edit page.
 */
@Authorized({ permissions: ["permissions.manage"] })
@Controller("/permissions")
export class PermissionController {
  constructor(private readonly permissions: PermissionService) {}

  @Get()
  async index() {
    const groups = groupPermissions(await this.permissions.listWithRoles());
    return Results.View("permissions.index", { active: "permissions", groups, system: SYSTEM_PERMISSIONS });
  }

  @Get("/create")
  create() {
    return Results.View("permissions.form", { active: "permissions", permission: null, isSystem: false });
  }

  @Post()
  async store(@Body() body: Record<string, unknown>, @Session() session: MeghSession) {
    const { value, errors } = validateForm(PermissionForm, body);
    const problems = { ...errors };
    if (!errors?.slug && (await this.permissions.slugTaken(value.slug))) problems.slug = "That slug is taken.";
    if (Object.keys(problems).length) return backWithErrors(session, "/permissions/create", problems, body);

    const permission = await this.permissions.create(value);
    session.flash("success", `Created the ${permission.name} permission. Grant it to roles on their edit page.`);
    return Results.Redirect("/permissions", 303);
  }

  @Get("/:id/edit")
  async edit(@Param("id") id: number) {
    const permission = await this.permissions.find(Number(id));
    const isSystem = SYSTEM_PERMISSIONS.includes(permission.slug);
    return Results.View("permissions.form", { active: "permissions", permission, isSystem });
  }

  @Put("/:id")
  async update(@Param("id") id: number, @Body() body: Record<string, unknown>, @Session() session: MeghSession) {
    const permissionId = Number(id);
    const back = `/permissions/${permissionId}/edit`;
    const current = await this.permissions.find(permissionId);
    const { value, errors } = validateForm(PermissionForm, body);
    const problems = { ...errors };
    if (!errors?.slug && (await this.permissions.slugTaken(value.slug, permissionId))) problems.slug = "That slug is taken.";
    // The code checks these by slug.
    if (!errors?.slug && SYSTEM_PERMISSIONS.includes(current.slug) && value.slug !== current.slug) {
      problems.slug = "The app checks this permission by its slug, so it can't change.";
    }
    if (Object.keys(problems).length) return backWithErrors(session, back, problems, body);

    const permission = await this.permissions.update(permissionId, value);
    session.flash("success", `Saved the ${permission.name} permission.`);
    return Results.Redirect("/permissions", 303);
  }

  @Delete("/:id")
  async destroy(@Param("id") id: number, @Session() session: MeghSession) {
    const permission = await this.permissions.find(Number(id));
    gate.authorize("delete-permission", permission); // 403 for the ones the code uses
    await this.permissions.delete(permission.id);
    session.flash("success", `Deleted the ${permission.name} permission.`);
    return Results.Redirect("/permissions", 303);
  }
}
