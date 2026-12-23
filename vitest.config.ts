import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)) } },
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          root: import.meta.dirname,
          include: ['apps/**/*.test.ts'],
          exclude: ['apps/**/*.integration.test.ts', 'apps/**/*.identity.test.ts'],
        },
      },
      {
        test: {
          name: 'web',
          root: import.meta.dirname,
          environment: 'jsdom',
          include: ['apps/web/**/*.test.tsx'],
        },
      },
      {
        test: {
          name: 'identity',
          root: import.meta.dirname,
          include: ['apps/**/*.identity.test.ts'],
          fileParallelism: false,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'database',
          root: import.meta.dirname,
          include: ['apps/**/*.integration.test.ts'],
          fileParallelism: false,
        },
      },
    ],
  },
});
