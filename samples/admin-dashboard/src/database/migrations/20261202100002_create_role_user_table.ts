import type { Kysely } from "kysely";

/** Pivot table: a user has any number of roles. */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable("role_user")
    .addColumn("role_id", "integer", (col) => col.notNull().references("roles.id").onDelete("cascade"))
    .addColumn("user_id", "integer", (col) => col.notNull().references("users.id").onDelete("cascade"))
    .addPrimaryKeyConstraint("role_user_pk", ["role_id", "user_id"])
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable("role_user").execute();
}
