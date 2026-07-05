import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dbCredentials: {
    // Only used by `drizzle-kit generate`'s introspection features, which we don't use;
    // `generate` (schema-diff mode) does not connect to a database. A syntactically valid
    // URL is still required by the config type.
    url: process.env.DATABASE_URL ?? 'postgres://user:pass@localhost:5432/pdfsuite',
  },
});
