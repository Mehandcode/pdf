// Entrypoint: loadEnv → createDb → buildApp → listen (foundation §3).
import { loadEnv } from './env';
import { createDb } from './db/client';
import { runMigrations } from './db/migrate';
import { buildApp } from './app';
import { createStripeClient } from './modules/billing/stripeClient';
import { createStripeFake } from './modules/billing/stripeFake';

async function main(): Promise<void> {
  const env = loadEnv();
  const dbHandle = createDb(env);

  if (env.MIGRATE_ON_START) {
    await runMigrations(dbHandle);
  }

  const stripe = env.STRIPE_FAKE
    ? createStripeFake({ webhookSecret: env.STRIPE_WEBHOOK_SECRET })
    : createStripeClient(env);

  const app = await buildApp({ db: dbHandle.db, stripe, env });

  const shutdown = async (): Promise<void> => {
    await app.close();
    await dbHandle.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
