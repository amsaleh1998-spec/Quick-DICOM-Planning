// The Windows program's tests (run against the built app staged in desktop/app): `npm run build`,
// then in desktop/ `npm run stage`, then `npx playwright test -c desktop/playwright.config.ts`.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? 'line' : 'list',
});
