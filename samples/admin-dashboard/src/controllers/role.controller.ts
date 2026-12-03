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
import { RoleForm } from "../dtos/role.dto";
import { backWithErrors, idList, validateForm } from "../forms";
import { SUPER_ROLE, SYSTEM_ROLES } from "../models/role.model";
import { PermissionService } from "../services/permission.service";
import { RoleService } from "../services/role.service";

/** Roles and the permissions they grant: needs `roles.manage`, for every route. */
@Authorized({ permissions: ["roles.manage"] })
@Controller("/roles")
export class RoleController {
  constructor(
    private readonly roles: RoleService,
    private readonly permissions: PermissionService,
  ) {}

  @Get()
  async index() {
    const [roles, permissionCount] = await Promise.all([this.roles.listWithCounts(), this.permissions.count()]);
    return Results.View("roles.index", { active: "roles", roles, permissionCount, superRole: SUPER_ROLE });
  }

  @Get("/create")
  async create() {
    const permissions = await this.permissions.all();
    return Results.View("roles.form", { active: "roles", role: null, permissions, granted: [], superRole: SUPER_ROLE });
  }

  @Post()
  async store(@Body() body: Record<string, unknown>, @Session() session: MeghSession) {
    const { value, errors } = validateForm(RoleForm, body);
    const problems = { ...errors };
    if (!errors?.slug && (await this.roles.slugTaken(value.slug))) problems.slug = "That slug is taken.";
    if (Object.keys(problems).length) return backWithErrors(session, "/roles/create", problems, body);

    const role = await this.roles.create(value, idList(body.permissions));
    session.flash("success", `Created the ${role.name} role.`);
    return Results.Redirect("/roles", 303);
  }

  @Get("/:id/edit")
  async edit(@Param("id") id: number) {
    const [role, permissions] = await Promise.all([this.roles.find(Number(id)), this.permissions.all()]);
    const granted = role.permissions.map((p) => p.id);
    return Results.View("roles.form", { active: "roles", role, permissions, granted, superRole: SUPER_ROLE });
  }

  @Put("/:id")
  async update(@Param("id") id: number, @Body() body: Record<string, unknown>, @Session() session: MeghSession) {
    const roleId = Number(id);
    const back = `/roles/${roleId}/edit`;
    const current = await this.roles.find(roleId);
    const { value, errors } = validateForm(RoleForm, body);
    const problems = { ...errors };
    if (!errors?.slug && (await this.roles.slugTaken(value.slug, roleId))) problems.slug = "That slug is taken.";
    // The app looks roles up by slug, so a system role keeps its slug.
    if (!errors?.slug && SYSTEM_ROLES.includes(current.slug) && value.slug !== current.slug) {
      problems.slug = "This is a system role; its slug can't change.";
    }
    if (Object.keys(problems).length) return backWithErrors(session, back, problems, body);

    // The admin role has every permission whatever is ticked; keep them all ticked.
    const permissionIds =
      current.slug === SUPER_ROLE ? (await this.permissions.all()).map((p) => p.id) : idList(body.permissions);
    const role = await this.roles.update(roleId, value, permissionIds);
    session.flash("success", `Saved the ${role.name} role.`);
    return Results.Redirect("/roles", 303);
  }

  @Delete("/:id")
  async destroy(@Param("id") id: number, @Session() session: MeghSession) {
    const role = await this.roles.find(Number(id));
    gate.authorize("delete-role", role); // 403 for admin and user
    await this.roles.delete(role.id);
    session.flash("success", `Deleted the ${role.name} role.`);
    return Results.Redirect("/roles", 303);
  }
}
