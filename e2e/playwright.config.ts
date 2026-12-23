import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const appDirectory = fileURLToPath(new URL('../apps/web/', import.meta.url));

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: 'playwright-report/e2e', open: 'never' }]]
    : [['list'], ['html', { outputFolder: 'playwright-report/e2e', open: 'never' }]],
  outputDir: 'test-results/e2e',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:5176',
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader'] },
  },
  webServer: {
    command: 'node ../../node_modules/vite/bin/vite.js --config ../../e2e/vite.config.ts --host 127.0.0.1 --port 5176 --strictPort',
    cwd: appDirectory,
    url: 'http://127.0.0.1:5176',
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      API_PROXY_TARGET: 'http://127.0.0.1:3001',
      VITE_PUBLIC_ORIGIN: 'http://127.0.0.1:5176',
      VITE_MODERATION_ORIGIN: 'http://moderation.localhost:5176',
    },
  },
});
