// Zod-validated process.env → Env object; fails fast (foundation §6.8, §6.9).
import { z } from 'zod';

// `z.coerce.boolean()` treats any non-empty string (including "false") as true — wrong for
// env vars. This parses the conventional "true"/"false" (case-insensitive) string values.
const boolStringSchema = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined ? defaultValue : v.trim().toLowerCase() === 'true'));

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_ORIGIN: z.string().url().default('http://localhost:5173'),
  LOG_LEVEL: z.string().default('info'),

  DATABASE_URL: z.string().min(1).default('postgres://user:pass@localhost:5432/pdfsuite'),
  MIGRATE_ON_START: boolStringSchema(true),

  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),

  STRIPE_SECRET_KEY: z.string().default('sk_test_xxx'),
  STRIPE_WEBHOOK_SECRET: z.string().default('whsec_xxx'),
  STRIPE_PRICE_PREMIUM_MONTHLY: z.string().default('price_xxx'),
  STRIPE_FAKE: boolStringSchema(false),
});

export type Env = z.infer<typeof EnvSchema>;

/** Loads and validates process.env. Fails fast (throws) on invalid/missing values. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
    throw new Error('Invalid environment configuration');
  }
  return parsed.data;
}
