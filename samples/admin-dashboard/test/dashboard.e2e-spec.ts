import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Migrations, Model, type Migration } from "@meghjs/core";
import app from "../src/app";
import { seed } from "../src/database/seed";
import { Permission } from "../src/models/permission.model";
import { Role } from "../src/models/role.model";
import { User } from "../src/models/user.model";

// The real migration files, bundled by Vite, keyed by name.
const migrationModules = import.meta.glob<Migration>("../src/database/migrations/*.ts", { eager: true });
const migrations = Object.fromEntries(
  Object.entries(migrationModules).map(([file, mod]) => [file.split("/").pop()!.replace(/\.ts$/, ""), mod]),
);

/** A browser: keeps the session cookie between requests, asks for HTML. */
function browser() {
  let cookie = "";
  const request = async (method: string, url: string, form?: Record<string, string | string[]>) => {
    const headers: Record<string, string> = { accept: "text/html" };
    if (cookie) headers.cookie = cookie;
    let payload: string | undefined;
    if (form) {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) for (const item of [v].flat()) body.append(k, item);
      payload = body.toString();
      headers["content-type"] = "application/x-www-form-urlencoded";
    }
    const res = await app.inject({ method: method as any, url, headers, payload });
    const set = res.headers["set-cookie"];
    if (set) cookie = String([set].flat()[0]).split(";")[0];
    return { status: res.statusCode, location: res.headers.location as string | undefined, html: res.body };
  };
  return {
    get: (url: string) => request("GET", url),
    post: (url: string, form: Record<string, string | string[]> = {}) => request("POST", url, form),
    async login(email: string, password = "password") {
      return request("POST", "/login", { email, password });
    },
  };
}

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await app.run(0); // connects to DATABASE_URL=sqlite::memory: (vitest.e2e.config.mts)
  await new Migrations(Model.db(), { migrations }).latest();
  await seed(Model.db());
});

afterAll(async () => {
  await app.close(); // also destroys the database connection
});

describe("authentication", () => {
  it("sends guests to the login page, then back where they were going", async () => {
    const b = browser();
    const res = await b.get("/users");
    expect(res.status).toBe(302);
    expect(res.location).toBe("/login");

    const login = await b.login("admin@example.com");
    expect(login.status).toBe(303);
    expect(login.location).toBe("/users");
  });

  it("renders the login page with Bulma", async () => {
    const res = await browser().get("/login");
    expect(res.status).toBe(200);
    expect(res.html).toContain("bulma");
    expect(res.html).toContain('name="email"');
  });

  it("rejects a wrong password and keeps the typed email", async () => {
    const b = browser();
    const res = await b.login("admin@example.com", "nope");
    expect(res.location).toBe("/login");
    const page = await b.get("/login");
    expect(page.html).toContain("Wrong email or password.");
    expect(page.html).toContain('value="admin@example.com"');
  });

  it("refuses deactivated accounts", async () => {
    const res = await browser().login("dennis@example.com");
    expect(res.location).toBe("/login");
  });

  it("signs up a new user with the default role", async () => {
    const b = browser();
    const res = await b.post("/register", {
      name: "New Person",
      email: "new@example.com",
      password: "secret123",
      password_confirmation: "secret123",
    });
    expect(res.location).toBe("/dashboard");

    const dash = await b.get("/dashboard");
    expect(dash.status).toBe(200);
    expect(dash.html).toContain("Welcome, New Person!");

    const user = await User.with("roles").where("email", "new@example.com").firstOrFail();
    expect(user.roles.map((r) => r.slug)).toEqual(["user"]);
    expect(user.password).not.toBe("secret123");
  });

  it("shows sign-up errors next to the fields", async () => {
    const b = browser();
    await b.post("/register", { name: "", email: "admin@example.com", password: "short", password_confirmation: "x" });
    const page = await b.get("/register");
    expect(page.html).toContain("Enter your name.");
    expect(page.html).toContain("Use at least 8 characters.");
  });

  it("logs out", async () => {
    const b = browser();
    await b.login("user@example.com");
    expect((await b.get("/dashboard")).status).toBe(200);
    await b.post("/logout");
    expect((await b.get("/dashboard")).status).toBe(302);
  });
});

describe("roles and permissions", () => {
  it("gives plain users a 403 page on admin screens and hides the links", async () => {
    const b = browser();
    await b.login("user@example.com");
    const dash = await b.get("/dashboard");
    expect(dash.html).not.toContain('href="/users"');

    const users = await b.get("/users");
    expect(users.status).toBe(403);
    expect(users.html).toContain("Not allowed");
    expect((await b.get("/roles")).status).toBe(403);
  });

  it("lets editors see users but not change them", async () => {
    const b = browser();
    await b.login("editor@example.com");
    const users = await b.get("/users");
    expect(users.status).toBe(200);
    expect(users.html).not.toContain("New user");
    expect((await b.get("/users/create")).status).toBe(403);
  });

  it("searches and filters users", async () => {
    const b = browser();
    await b.login("admin@example.com");
    const res = await b.get("/users?q=grace");
    expect(res.html).toContain("Grace Hopper");
    expect(res.html).not.toContain("Linus Torvalds");

    const editors = await b.get("/users?role=editor");
    expect(editors.html).toContain("Linus Torvalds");
    expect(editors.html).not.toContain("Grace Hopper");
  });
});

describe("managing users", () => {
  it("creates, edits and deletes a user", async () => {
    const b = browser();
    await b.login("admin@example.com");
    const page = await b.get("/users/create");
    expect(page.status).toBe(200);

    const editor = await User.query().with("roles").where("email", "editor@example.com").firstOrFail();
    const editorRole = editor.roles.find((r) => r.slug === "editor")!;

    const created = await b.post("/users", {
      name: "Temp",
      email: "temp@example.com",
      password: "password1",
      roles: [String(editorRole.id)],
      is_active: "on",
    });
    expect(created.location).toBe("/users");
    const temp = await User.with("roles").where("email", "temp@example.com").firstOrFail();
    expect(temp.roles.map((r) => r.slug)).toEqual(["editor"]);

    // @method('PUT') in a form POST
    await b.post(`/users/${temp.id}`, { _method: "PUT", name: "Temp Renamed", email: "temp@example.com" });
    const updated = await User.with("roles").where("id", temp.id).firstOrFail();
    expect(updated.name).toBe("Temp Renamed");
    expect(updated.roles).toHaveLength(0);
    expect(updated.is_active).toBe(false);

    await b.post(`/users/${temp.id}`, { _method: "DELETE" });
    expect(await User.find(temp.id)).toBeUndefined();
  });

  it("won't let an admin delete themselves", async () => {
    const b = browser();
    await b.login("admin@example.com");
    const me = await User.findByOrFail("email", "admin@example.com");
    const res = await b.post(`/users/${me.id}`, { _method: "DELETE" });
    expect(res.status).toBe(403);
  });
});

describe("managing roles", () => {
  it("creates a role and refuses to delete a system role", async () => {
    const b = browser();
    await b.login("admin@example.com");
    const res = await b.post("/roles", { name: "Support", slug: "support", description: "Helps customers." });
    expect(res.location).toBe("/roles");
    const list = await b.get("/roles");
    expect(list.html).toContain("Support");

    const bad = await b.post("/roles", { name: "Bad", slug: "Not A Slug" });
    expect(bad.location).toBe("/roles/create");

    const adminRole = await User.db().selectFrom("roles").select("id").where("slug", "=", "admin").executeTakeFirstOrThrow();
    const del = await b.post(`/roles/${adminRole.id}`, { _method: "DELETE" });
    expect(del.status).toBe(403);
  });
});

describe("permissions", () => {
  const roleId = async (slug: string) => (await Role.findByOrFail("slug", slug)).id;
  const permissionIds = async (...slugs: string[]) =>
    (await Permission.query().whereIn("slug", slugs).get()).map((p) => String(p.id));

  it("lets only permission managers see the permissions page", async () => {
    const admin = browser();
    await admin.login("admin@example.com");
    const page = await admin.get("/permissions");
    expect(page.status).toBe(200);
    expect(page.html).toContain("users.create");

    const editor = browser();
    await editor.login("editor@example.com");
    expect((await editor.get("/permissions")).status).toBe(403);
  });

  it("grants a permission to a role, which its users then have", async () => {
    const admin = browser();
    await admin.login("admin@example.com");
    const editorRole = await roleId("editor");

    const editor = browser();
    await editor.login("editor@example.com");
    expect((await editor.get("/users/create")).status).toBe(403);

    // Tick users.view and users.create on the Editor role.
    await admin.post(`/roles/${editorRole}`, {
      _method: "PUT",
      name: "Editor",
      slug: "editor",
      permissions: await permissionIds("users.view", "users.create"),
    });
    expect((await editor.get("/users/create")).status).toBe(200);
    expect((await editor.get("/profile")).html).toContain("users.create");

    // And take it away again.
    await admin.post(`/roles/${editorRole}`, {
      _method: "PUT",
      name: "Editor",
      slug: "editor",
      permissions: await permissionIds("users.view"),
    });
    expect((await editor.get("/users/create")).status).toBe(403);
  });

  it("shows only the admin links a role's permissions allow", async () => {
    const admin = browser();
    await admin.login("admin@example.com");
    // A role that manages roles but can't see users.
    await admin.post("/roles", { name: "Role keeper", slug: "role-keeper", permissions: await permissionIds("roles.manage") });
    const grace = await User.findByOrFail("email", "grace@example.com");
    await admin.post(`/users/${grace.id}`, {
      _method: "PUT",
      name: grace.name,
      email: grace.email,
      roles: [String(await roleId("role-keeper"))],
      is_active: "on",
    });

    const b = browser();
    await b.login("grace@example.com");
    const html = (await b.get("/dashboard")).html;
    expect(html).toContain('href="/roles"');
    expect(html).not.toContain('href="/users"');
    expect((await b.get("/roles")).status).toBe(200);
    expect((await b.get("/users")).status).toBe(403);
  });

  it("keeps every permission on the admin role, whatever is ticked", async () => {
    const admin = browser();
    await admin.login("admin@example.com");
    await admin.post(`/roles/${await roleId("admin")}`, { _method: "PUT", name: "Administrator", slug: "admin" });
    const role = await Role.with("permissions").where("slug", "admin").firstOrFail();
    expect(role.permissions.length).toBe(await Permission.count());
    expect((await admin.get("/permissions")).status).toBe(200);
  });

  it("creates and deletes a custom permission, but not one the code uses", async () => {
    const admin = browser();
    await admin.login("admin@example.com");
    const created = await admin.post("/permissions", { name: "Export reports", slug: "reports.export" });
    expect(created.location).toBe("/permissions");
    const custom = await Permission.findByOrFail("slug", "reports.export");

    const bad = await admin.post("/permissions", { name: "Bad", slug: "Not A Slug" });
    expect(bad.location).toBe("/permissions/create");

    const system = await Permission.findByOrFail("slug", "users.view");
    expect((await admin.post(`/permissions/${system.id}`, { _method: "DELETE" })).status).toBe(403);

    // A system permission keeps its slug.
    await admin.post(`/permissions/${system.id}`, { _method: "PUT", name: "See users", slug: "users.list" });
    expect((await Permission.findOrFail(system.id)).slug).toBe("users.view");

    await admin.post(`/permissions/${custom.id}`, { _method: "DELETE" });
    expect(await Permission.find(custom.id)).toBeUndefined();
  });
});

describe("theme and layout", () => {
  it("serves the logo, stylesheet and theme script to guests", async () => {
    for (const url of ["/static/megh-logo.svg", "/static/css/app.css", "/static/js/app.js"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(200);
    }
  });

  it("has the theme toggle on every page and applies the saved theme early", async () => {
    const login = await browser().get("/login");
    expect(login.html).toContain("data-theme-toggle");
    expect(login.html).toContain("localStorage.getItem('theme')");
  });

  it("shows the admin sidebar links only to those allowed", async () => {
    const admin = browser();
    await admin.login("admin@example.com");
    const page = await admin.get("/users");
    expect(page.html).toContain('class="sidebar"');
    expect(page.html).toMatch(/href="\/users" class="sidebar-link is-active"/);
    expect(page.html).toContain('href="/roles"');

    const editor = browser();
    await editor.login("editor@example.com");
    const html = (await editor.get("/dashboard")).html;
    expect(html).toContain('href="/users"');
    expect(html).not.toContain('href="/roles"');
  });
});

describe("CSRF", () => {
  it("refuses a form posted from another site", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/logout",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
      payload: "",
    });
    expect(res.statusCode).toBe(403);
  });
});
