import { Controller, AuthUser, Body, Get, MeghSession, Post, Public, Results, Session } from "@meghjs/core";
import type { CurrentUser } from "../auth/current-user";
import { LoginForm, RegisterForm } from "../dtos/auth.dto";
import { backWithErrors, validateForm } from "../forms";
import { AuthService } from "../services/auth.service";

/**
 * Log in, sign up and log out. `@Public()` opens these routes; everything
 * else needs a logged-in user (`default: "authenticated"` in app.ts).
 */
@Public()
@Controller("/")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get("/login")
  loginPage(@AuthUser() user?: CurrentUser) {
    if (user) return Results.Redirect("/dashboard");
    return Results.View("auth.login");
  }

  @Post("/login")
  async login(@Body() body: Record<string, unknown>, @Session() session: MeghSession) {
    const { value, errors } = validateForm(LoginForm, body);
    if (errors) return backWithErrors(session, "/login", errors, body);

    const user = await this.auth.attempt(value.email, value.password);
    if (!user) {
      return backWithErrors(session, "/login", { email: "Wrong email or password." }, body);
    }

    // A new session id on login stops session fixation.
    session.regenerate().set("userId", user.id);
    session.flash("success", `Welcome back, ${user.name}.`);
    // Back to the page that sent them to log in, if any.
    return Results.Redirect(session.intended("/dashboard"), 303);
  }

  @Get("/register")
  registerPage(@AuthUser() user?: CurrentUser) {
    if (user) return Results.Redirect("/dashboard");
    return Results.View("auth.register");
  }

  @Post("/register")
  async register(@Body() body: Record<string, unknown>, @Session() session: MeghSession) {
    const { value, errors } = validateForm(RegisterForm, body);
    const problems = { ...errors };
    if (!errors?.password && value.password !== value.password_confirmation) {
      problems.password_confirmation = "The passwords don't match.";
    }
    if (!errors?.email && (await this.auth.emailTaken(value.email))) {
      problems.email = "That email already has an account.";
    }
    if (Object.keys(problems).length) return backWithErrors(session, "/register", problems, body);

    const user = await this.auth.register(value);
    session.regenerate().set("userId", user.id);
    session.flash("success", `Welcome, ${user.name}! Your account is ready.`);
    return Results.Redirect("/dashboard", 303);
  }

  @Post("/logout")
  logout(@Session() session: MeghSession) {
    session.destroy();
    return Results.Redirect("/login", 303);
  }
}
