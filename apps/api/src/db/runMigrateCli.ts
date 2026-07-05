// CLI entrypoint for `pnpm db:migrate` — applies migrations as a standalone deploy step
// (as opposed to MIGRATE_ON_START, which runs them in-process at server boot).
import { loadEnv } from '../env';
import { createDb } from './client';
import { runMigrations } from './migrate';

async function main(): Promise<void> {
  const env = loadEnv();
  const handle = createDb(env);
  try {
    await runMigrations(handle);
    console.log('Migrations applied successfully.');
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exitCode = 1;
});
