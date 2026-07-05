// Playwright e2e config: boots the API (built, in-memory PGlite DB) and the built web app
// (`vite preview` on 5173, whose proxy forwards /api to the API — Origin then matches the API's
// APP_ORIGIN for the CSRF check). Run `pnpm -r build` first (both servers run from dist).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      // tsx (the API's own dev runner): the tsc build emits extensionless ESM imports that plain
      // `node dist/index.js` cannot resolve, so we run from source exactly like `pnpm dev` does.
      command: 'pnpm exec tsx src/index.ts',
      cwd: '../api',
      url: 'http://localhost:3000/api/health',
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        PORT: '3000',
        DATABASE_URL: 'pglite://memory',
        MIGRATE_ON_START: 'true',
        STRIPE_FAKE: 'true',
        APP_ORIGIN: 'http://localhost:5173',
        LOG_LEVEL: 'warn',
      },
    },
    {
      command: 'pnpm exec vite preview --port 5173 --strictPort',
      url: 'http://localhost:5173',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
