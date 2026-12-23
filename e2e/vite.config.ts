import { fileURLToPath } from 'node:url';
import base from '../apps/web/vite.config.ts';
import { defineConfig } from 'vite';

const headers = base.server?.headers ?? {};
const contentSecurityPolicy = String(headers['Content-Security-Policy'] ?? '')
  .replace('ws://127.0.0.1:5174', 'ws://127.0.0.1:5176')
  .replace('ws://moderation.localhost:5174', 'ws://moderation.localhost:5176');

export default defineConfig({
  ...base,
  root: fileURLToPath(new URL('../apps/web/', import.meta.url)),
  envDir: fileURLToPath(new URL('./fixtures/', import.meta.url)),
  server: {
    ...base.server,
    port: 5176,
    strictPort: true,
    headers: { ...headers, 'Content-Security-Policy': contentSecurityPolicy },
  },
});
