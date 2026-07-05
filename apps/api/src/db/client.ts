// createDb(env): node-postgres driver (prod) | pglite driver (env.DATABASE_URL === "pglite://memory")
//
// `Db` is pinned to the `node-postgres` flavor everywhere services/plugins consume it. Both
// drivers are Drizzle `PgDatabase` instances built from the identical `schema.ts` and expose the
// same query-builder surface (insert/select/update/delete/transaction) — they only differ in the
// low-level driver-specific `QueryResultHKT` used for raw `.execute()` results, which this
// codebase never touches directly. Keeping `Db` a single concrete type (rather than a union)
// avoids TypeScript's poor handling of chained builder calls on union types (some overloads,
// e.g. `.returning(cols)` after `.onConflictDoUpdate()`, don't distribute over unions cleanly).
// The PGlite instance is safely cast to this shape; `migrate.ts` still gets the real
// driver-specific instance (via `migratorDb`) for the migrator, which does care about the driver.
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzleNodePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite, type PgliteDatabase } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import * as schema from './schema';
import type { Env } from '../env';

export type Db = NodePgDatabase<typeof schema>;

export type DbHandle =
  | {
      kind: 'pglite';
      db: Db;
      migratorDb: PgliteDatabase<typeof schema>;
      client: PGlite;
      close: () => Promise<void>;
    }
  | {
      kind: 'node-postgres';
      db: Db;
      migratorDb: NodePgDatabase<typeof schema>;
      client: Pool;
      close: () => Promise<void>;
    };

export function createDb(env: Pick<Env, 'DATABASE_URL'>): DbHandle {
  if (env.DATABASE_URL === 'pglite://memory') {
    const client = new PGlite();
    const migratorDb = drizzlePglite({ client, schema });
    const db = migratorDb as unknown as Db;
    return { kind: 'pglite', db, migratorDb, client, close: () => client.close() };
  }

  const pool = new Pool({ connectionString: env.DATABASE_URL });
  const migratorDb = drizzleNodePg({ client: pool, schema });
  return { kind: 'node-postgres', db: migratorDb, migratorDb, client: pool, close: () => pool.end() };
}
