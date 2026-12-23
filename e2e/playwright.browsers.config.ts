import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config.ts';

export default defineConfig({
  ...base,
  testMatch: ['**/map-zones.spec.ts', '**/continuity-and-severity.spec.ts'],
  outputDir: 'test-results/browsers',
  reporter: [['list'], ['html', { outputFolder: 'playwright-report/browsers', open: 'never' }]],
  projects: [
    { name: 'firefox', use: { ...devices['Desktop Firefox'], launchOptions: {} } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], launchOptions: {} } },
  ],
});
