import { Controller, AuthUser, Body, Get, MeghSession, Put, Results, Session } from "@meghjs/core";
import type { CurrentUser } from "../auth/current-user";
import { hashPassword, verifyPassword } from "../auth/password";
import { ProfileForm } from "../dtos/user.dto";
import { backWithErrors, validateForm } from "../forms";
import { User } from "../models/user.model";
import { AuthService } from "../services/auth.service";

/** Any logged-in user: see and edit their own account. */
@Controller("/profile")
export class ProfileController {
  constructor(private readonly auth: AuthService) {}

  @Get()
  show() {
    return Results.View("profile", { active: "profile" });
  }

  @Put()
  async update(@Body() body: Record<string, unknown>, @Session() session: MeghSession, @AuthUser() me: CurrentUser) {
    const { value, errors } = validateForm(ProfileForm, body);
    const problems = { ...errors };
    const email = value.email?.toLowerCase();

    // Changing the email or the password needs the current password.
    const sensitive = (email && email !== me.email) || !!value.password;
    const user = await User.findOrFail(me.id);
    if (sensitive && !(await verifyPassword(value.current_password ?? "", user.password))) {
      problems.current_password = "Enter your current password to change your email or password.";
    }
    if (value.password && value.password !== value.password_confirmation) {
      problems.password_confirmation = "The passwords don't match.";
    }
    if (!errors?.email && (await this.auth.emailTaken(email, me.id))) {
      problems.email = "That email already has an account.";
    }
    if (Object.keys(problems).length) return backWithErrors(session, "/profile", problems, body);

    user.fill({ name: value.name, email });
    if (value.password) {
      user.password = await hashPassword(value.password);
      session.regenerate(); // a new session id after a password change
    }
    await user.save();
    session.flash("success", "Your profile is saved.");
    return Results.Redirect("/profile", 303);
  }
}
