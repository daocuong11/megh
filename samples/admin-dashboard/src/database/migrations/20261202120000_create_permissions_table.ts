import type { Kysely } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable("permissions")
    .addColumn("id", "integer", (col) => col.primaryKey().autoIncrement())
    .addColumn("name", "varchar(100)", (col) => col.notNull())
    // "users.create": the part before the dot groups permissions in the UI.
    .addColumn("slug", "varchar(100)", (col) => col.notNull().unique())
    .addColumn("description", "text")
    .addColumn("created_at", "timestamp", (col) => col.notNull())
    .addColumn("updated_at", "timestamp", (col) => col.notNull())
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable("permissions").execute();
}
