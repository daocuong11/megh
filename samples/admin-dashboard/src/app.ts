import { Megh } from "@meghjs/core";
import path from "path";
import { defineGates } from "./auth/gates";
import { RoleAuthorization } from "./auth/role.authorization";
import { SessionAuthentication } from "./auth/session.authentication";
import { AuthController } from "./controllers/auth.controller";
import { DashboardController } from "./controllers/dashboard.controller";
import { PermissionController } from "./controllers/permission.controller";
import { ProfileController } from "./controllers/profile.controller";
import { RoleController } from "./controllers/role.controller";
import { UserController } from "./controllers/user.controller";
import { HtmlErrorFilter } from "./filters/html-error.filter";
import { SameOriginMiddleware } from "./middlewares/same-origin.middleware";
import { shareViewHelpers } from "./view-helpers";

const app = Megh.createApplication();

// Connects from DATABASE_URL in .env (sqlite:database.sqlite); megh migrate
// uses the same setting. Closed when the app shuts down.
app.useMeghORM();

// Renders views/**/*.megh.html for Results.View("users.index", data).
app.useViews({ root: path.join(process.cwd(), "views") });
shareViewHelpers(app);

// The logo, theme CSS and the theme toggle script, at /static/*.
app.useStaticFiles({
  root: path.join(process.cwd(), "public"),
  prefix: "/static/",
});

// Lets HTML forms send PUT and DELETE with @method('PUT'), and parses form bodies.
app.useMethodOverride();

// Cookie sessions (signed with SESSION_SECRET). Guests who hit a protected
// page are sent to /login, then back to that page after logging in.
app.useSession({ loginPath: "/login", maxAge: "8h" });

// Who is logged in (from the session), and what they may do.
app.useAuthentication(SessionAuthentication);
// Every route needs a logged-in user unless it's marked @Public().
app.useAuthorization(RoleAuthorization, { default: "authenticated" });
defineGates(app);

app.useMiddlewares([SameOriginMiddleware]);
app.useExceptionFilters([HtmlErrorFilter]);

app.useControllers([
  AuthController,
  DashboardController,
  UserController,
  RoleController,
  PermissionController,
  ProfileController,
]);

export default app;
