import type { Kysely } from "kysely";

/** Pivot table: a role grants any number of permissions. */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable("permission_role")
    .addColumn("permission_id", "integer", (col) => col.notNull().references("permissions.id").onDelete("cascade"))
    .addColumn("role_id", "integer", (col) => col.notNull().references("roles.id").onDelete("cascade"))
    .addPrimaryKeyConstraint("permission_role_pk", ["permission_id", "role_id"])
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable("permission_role").execute();
}
