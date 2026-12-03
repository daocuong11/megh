import "reflect-metadata";
import { Model, createDatabase, resolveDatabaseOptions } from "@meghjs/core";
import { sql, type Kysely } from "kysely";
import { hashPassword } from "../auth/password";
import { PERMISSIONS } from "../auth/permissions";
import { Permission } from "../models/permission.model";
import { Role } from "../models/role.model";
import { User } from "../models/user.model";

const DAY = 86_400_000;

/**
 * Permissions, roles and demo users, replacing what is there.
 * Run after `npm run db:migrate`: `npm run db:seed`.
 *
 * Every demo account's password is "password".
 */
export async function seed(db: Kysely<any>): Promise<void> {
  Model.useConnection(db);
  const password = await hashPassword("password");

  await Model.transaction(async () => {
    for (const table of ["permission_role", "role_user", "permissions", "users", "roles"]) {
      await sql`delete from ${sql.table(table)}`.execute(Model.db());
    }

    // The permissions the code checks (src/auth/permissions.ts).
    const permissions = new Map<string, number>();
    for (const p of PERMISSIONS) {
      const row = await Permission.create({ name: p.name, slug: p.slug, description: p.description });
      permissions.set(p.slug, row.id);
    }
    const grant = (...slugs: string[]) => slugs.map((s) => permissions.get(s)!);

    const roles = {
      admin: await Role.create({ name: "Administrator", slug: "admin", description: "Has every permission." }),
      editor: await Role.create({ name: "Editor", slug: "editor", description: "Can see the user list, not change it." }),
      user: await Role.create({ name: "User", slug: "user", description: "Every new sign-up. Dashboard and own profile." }),
    };
    // Admins have every permission anyway; ticking them all keeps the UI honest.
    await roles.admin.related("permissions").attach([...permissions.values()]);
    await roles.editor.related("permissions").attach(grant("users.view"));

    const people: { name: string; email: string; roles: (keyof typeof roles)[]; daysAgo: number; active?: boolean }[] = [
      { name: "Ada Admin", email: "admin@example.com", roles: ["admin", "user"], daysAgo: 13 },
      { name: "Eddie Editor", email: "editor@example.com", roles: ["editor", "user"], daysAgo: 12 },
      { name: "Uma User", email: "user@example.com", roles: ["user"], daysAgo: 10 },
      { name: "Grace Hopper", email: "grace@example.com", roles: ["user"], daysAgo: 8 },
      { name: "Linus Torvalds", email: "linus@example.com", roles: ["editor"], daysAgo: 6 },
      { name: "Margaret Hamilton", email: "margaret@example.com", roles: ["user"], daysAgo: 4 },
      { name: "Dennis Ritchie", email: "dennis@example.com", roles: ["user"], daysAgo: 4, active: false },
      { name: "Barbara Liskov", email: "barbara@example.com", roles: ["user"], daysAgo: 2 },
      { name: "Ken Thompson", email: "ken@example.com", roles: ["user"], daysAgo: 1 },
      { name: "Frances Allen", email: "frances@example.com", roles: ["user"], daysAgo: 0 },
      { name: "Alan Kay", email: "alan@example.com", roles: ["user"], daysAgo: 0 },
    ];

    for (const p of people) {
      const user = await User.create({
        name: p.name,
        email: p.email,
        password,
        is_active: p.active ?? true,
      });
      // Spread the sign-ups over the last two weeks for the dashboard chart.
      const created = new Date(Date.now() - p.daysAgo * DAY);
      await User.where("id", user.id).update({ created_at: created, updated_at: created });
      await user.related("roles").attach(p.roles.map((r) => roles[r].id));
    }
  });
}

// `node dist/database/seed.js`
if (require.main === module) {
  // Loaded here, not at the top, so tests can import seed() with their own database.
  if (require("fs").existsSync(".env")) process.loadEnvFile(".env");
  // The same connection app.useMeghORM() makes: from DATABASE_URL.
  const db = createDatabase(resolveDatabaseOptions());
  seed(db)
    .then(async () => {
      console.log(`Seeded ${await Permission.count()} permissions, ${await Role.count()} roles and ${await User.count()} users.`);
      console.log("Log in as admin@example.com, editor@example.com or user@example.com, password: password");
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => db.destroy());
}
