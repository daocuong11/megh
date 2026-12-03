import {
  Controller,
  AuthUser,
  Authorized,
  Body,
  Delete,
  Get,
  MeghSession,
  Param,
  Post,
  Put,
  Query,
  Results,
  Session,
  gate,
} from "@meghjs/core";
import type { CurrentUser } from "../auth/current-user";
import { UserForm } from "../dtos/user.dto";
import { backWithErrors, checked, idList, validateForm } from "../forms";
import { AuthService } from "../services/auth.service";
import { RoleService } from "../services/role.service";
import { UserService } from "../services/user.service";

/**
 * User management, guarded by permissions (src/auth/permissions.ts).
 * Two ways to check one are shown here:
 *
 * - `gate.authorize("users.view")` in the handler: every permission is
 *   also a gate (src/auth/gates.ts);
 * - `@Authorized({ permissions: ["users.create"] })` on the route.
 *
 * Either way, a user without it gets a 403 page.
 */
@Controller("/users")
export class UserController {
  constructor(
    private readonly users: UserService,
    private readonly roles: RoleService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  async index(@Query() query: Record<string, string>) {
    gate.authorize("users.view");
    const filters = { q: query.q?.trim() || "", role: query.role || "", page: Number(query.page) || 1 };
    const [page, roles] = await Promise.all([this.users.list(filters), this.roles.all()]);
    return Results.View("users.index", { active: "users", page, roles, filters });
  }

  @Authorized({ permissions: ["users.create"] })
  @Get("/create")
  async create() {
    const roles = await this.roles.all();
    return Results.View("users.form", { active: "users", user: null, roles, userRoleIds: [] });
  }

  @Authorized({ permissions: ["users.create"] })
  @Post()
  async store(@Body() body: Record<string, unknown>, @Session() session: MeghSession) {
    const { value, errors } = validateForm(UserForm, body);
    const problems = { ...errors };
    if (!errors?.password && !value.password) problems.password = "Set a password for the new user.";
    if (!errors?.email && (await this.auth.emailTaken(value.email))) {
      problems.email = "That email already has an account.";
    }
    if (Object.keys(problems).length) return backWithErrors(session, "/users/create", problems, body);

    const user = await this.users.create({ ...value, roleIds: idList(body.roles), active: checked(body.is_active) });
    session.flash("success", `Created ${user.name}.`);
    return Results.Redirect("/users", 303);
  }

  @Authorized({ permissions: ["users.update"] })
  @Get("/:id/edit")
  async edit(@Param("id") id: number) {
    const [user, roles] = await Promise.all([this.users.find(Number(id)), this.roles.all()]);
    const userRoleIds = user.roles.map((r) => r.id);
    return Results.View("users.form", { active: "users", user, roles, userRoleIds });
  }

  /** The form POSTs with `@method('PUT')`; useMethodOverride() routes it here. */
  @Authorized({ permissions: ["users.update"] })
  @Put("/:id")
  async update(
    @Param("id") id: number,
    @Body() body: Record<string, unknown>,
    @Session() session: MeghSession,
    @AuthUser() me: CurrentUser,
  ) {
    const userId = Number(id);
    const back = `/users/${userId}/edit`;
    const { value, errors } = validateForm(UserForm, body);
    const problems = { ...errors };
    if (!errors?.email && (await this.auth.emailTaken(value.email, userId))) {
      problems.email = "That email already has an account.";
    }
    const roleIds = idList(body.roles);
    const active = checked(body.is_active);
    // Don't let an admin lock themselves out by accident.
    if (userId === me.id) {
      const adminRole = me.roles.find((r) => r.slug === "admin");
      if (adminRole && !roleIds.includes(adminRole.id)) problems.roles = "You can't remove your own admin role.";
      if (!active) problems.is_active = "You can't deactivate your own account.";
    }
    if (Object.keys(problems).length) return backWithErrors(session, back, problems, body);

    const user = await this.users.update(userId, { ...value, roleIds, active });
    session.flash("success", `Saved ${user.name}.`);
    return Results.Redirect("/users", 303);
  }

  @Authorized({ permissions: ["users.delete"] })
  @Delete("/:id")
  async destroy(@Param("id") id: number, @Session() session: MeghSession) {
    gate.authorize("delete-user", { id: Number(id) }); // not yourself
    const user = await this.users.delete(Number(id));
    session.flash("success", `Deleted ${user.name}.`);
    return Results.Redirect("/users", 303);
  }
}
