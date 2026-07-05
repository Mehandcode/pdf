// runMigrations(db) — used at startup and in test setup. Dispatches to the driver-specific
// drizzle migrator (the SQL migration files themselves are driver-agnostic standard Postgres).
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { DbHandle } from './client';

const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export async function runMigrations(handle: DbHandle): Promise<void> {
  if (handle.kind === 'pglite') {
    await migratePglite(handle.migratorDb, { migrationsFolder });
  } else {
    await migrateNodePg(handle.migratorDb, { migrationsFolder });
  }
}
