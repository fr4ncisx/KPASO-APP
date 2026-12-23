import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Pool } from 'pg';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../coverage-data/import.ts';
import { buildServer } from '../../server.ts';

let admin: Pool;
let pool: Pool;
let server: ReturnType<typeof buildServer>;
let frontend: ViteDevServer;
let browser: Browser;
let page: Page;
let schema: string;
let origin: string;
let location: { longitude: number; latitude: number };
const pageErrors: string[] = [];

beforeEach(async () => {
  schema = `kpaso_browser_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5_000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
  await importCoverageDataset(pool, await loadCoverageDataset());
  location = (await pool.query<{ longitude: number; latitude: number }>(`
    SELECT ST_X(point)::float8 AS longitude, ST_Y(point)::float8 AS latitude
    FROM (SELECT ST_PointOnSurface(geom) AS point FROM coverage_candidates WHERE source_code='820140') AS candidate
  `)).rows[0]!;
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') return probe.close(() => reject(new Error('Missing loopback port')));
      probe.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
  origin = `http://127.0.0.1:${port}`;
  server = buildServer({ logger: false }, { publication: {
    pool, publicOrigin: origin,
    reviewPublication: async () => ({ kind: 'approved', localSignals: [], geminiSignals: [], severity: 'critical' }),
  } });
  const api = await server.listen({ host: '127.0.0.1', port: 0 });
  frontend = await createViteServer({
    root: fileURLToPath(new URL('../../../../web', import.meta.url)),
    configFile: fileURLToPath(new URL('../../../../web/vite.config.ts', import.meta.url)),
    envDir: fileURLToPath(new URL('../../../../../e2e/fixtures', import.meta.url)),
    define: { 'import.meta.env.VITE_PUBLIC_ORIGIN': JSON.stringify(origin) },
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false,
      proxy: { '/api': { target: api, changeOrigin: false } } },
  });
  await frontend.listen();
  browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader'] });
  page = await browser.newPage({ permissions: ['geolocation'], geolocation: location, reducedMotion: 'reduce' });
  pageErrors.length = 0;
  page.on('pageerror', (error) => pageErrors.push(error.name));
  await page.route('https://tiles.openfreemap.org/**', (route) => route.fulfill({
    json: { version: 8, sources: {}, layers: [] },
  }));
}, 30_000);

afterEach(async () => {
  const results = await Promise.allSettled([browser?.close(), frontend?.close()]);
  await server?.close();
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rowCount).toBe(0);
    await admin.end();
  }
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  expect(pageErrors).toEqual([]);
}, 15_000);

async function prepareNotice(title: string) {
  await page.goto(`${origin}/publish`);
  await page.getByLabel('Título').fill(title);
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('flooding');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await page.getByRole('button', { name: 'Usar mi ubicación actual' }).click();
  await browserExpect(page.getByText('Ubicación elegida.', { exact: true })).toBeVisible();
  await browserExpect(page.getByRole('button', { name: /^Publicar aviso$/ })).toBeEnabled();
}

it('publishes through the browser and reads persisted severity in the list and zone totals', async () => {
  const title = 'SIMULACIÓN: personas atrapadas por la crecida';
  await prepareNotice(title);
  await page.getByRole('button', { name: /^Publicar aviso$/ }).click();
  await browserExpect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
  expect((await pool.query('SELECT title,severity FROM events')).rows).toEqual([{ title, severity: 'critical' }]);
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('button', { name: 'Avisos' }).click();
  const article = page.getByRole('article').filter({ has: page.getByRole('heading', { name: title }) });
  await browserExpect(article).toContainText('Peligro crítico estimado');
  const zone = await page.request.get(`${origin}/api/v1/heatmap?bbox=${location.longitude-0.01},${location.latitude-0.01},${location.longitude+0.01},${location.latitude+0.01}`);
  expect(zone.status()).toBe(200);
  expect((await zone.json()).cells).toEqual([expect.objectContaining({ count: 1, severity: 'critical', severityCounts: expect.objectContaining({ critical: 1 }) })]);
}, 45_000);

it('persists a browser vote and private report without hiding the notice', async () => {
  const title = 'SIMULACIÓN: aviso para participar';
  await prepareNotice(title);
  await page.getByRole('button', { name: /^Publicar aviso$/ }).click();
  await browserExpect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('button', { name: 'Avisos' }).click();
  const article = page.getByRole('article').filter({ has: page.getByRole('heading', { name: title }) });
  await article.getByRole('button', { name: /Sigue ocurriendo/ }).click();
  await browserExpect(article.getByRole('button', { name: /Sigue ocurriendo/ })).toHaveAttribute('aria-pressed', 'true');
  expect((await pool.query('SELECT value FROM event_votes')).rows).toEqual([{ value: 'up' }]);
  await article.getByRole('button', { name: 'Reportar aviso' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reportar aviso' });
  await dialog.getByLabel('Información engañosa').check();
  await dialog.getByRole('button', { name: 'Enviar reporte' }).click();
  await browserExpect(dialog.getByText('Recibimos tu reporte para revisión. Es privado y no oculta el aviso automáticamente.')).toBeVisible();
  expect((await pool.query('SELECT reason FROM event_reports')).rows).toEqual([{ reason: 'misleading' }]);
  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await page.reload();
  await browserExpect(article).toBeVisible();
  await browserExpect(article.getByRole('button', { name: /Sigue ocurriendo/ })).toHaveAttribute('aria-pressed', 'true');
  await article.getByRole('button', { name: 'Reportar aviso' }).click();
  await dialog.getByLabel('Aviso duplicado').check();
  await dialog.getByRole('button', { name: 'Enviar reporte' }).click();
  await browserExpect(dialog.getByText('Recibimos tu reporte para revisión. Es privado y no oculta el aviso automáticamente.')).toBeVisible();
  expect((await pool.query('SELECT reason FROM event_reports')).rows).toEqual([{ reason: 'misleading' }]);
}, 45_000);

it('does not duplicate a committed notice when its response is lost and the user navigates away', async () => {
  await prepareNotice('SIMULACIÓN: respuesta perdida');
  let submissions = 0;
  await page.route('**/api/v1/events', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    submissions++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort('failed');
  });
  await page.getByRole('button', { name: /^Publicar aviso$/ }).click();
  await browserExpect(page.getByRole('button', { name: 'Publicación sin confirmar' })).toBeDisabled();
  await page.getByRole('link', { name: 'Cómo funciona', exact: true }).first().click();
  await page.goBack();
  await browserExpect(page.getByRole('button', { name: 'Publicación sin confirmar' })).toBeDisabled();
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('button', { name: 'Avisos' }).click();
  await browserExpect(page.getByRole('heading', { name: 'SIMULACIÓN: respuesta perdida' })).toBeVisible();
  expect(submissions).toBe(1);
  expect((await pool.query('SELECT count(*)::int AS total FROM events')).rows).toEqual([{ total: 1 }]);
}, 45_000);

it('stops waiting after the publication deadline and preserves the uncertain draft without retrying', async () => {
  await prepareNotice('SIMULACIÓN: publicación sin respuesta');
  let submissions = 0;
  const gate = Promise.withResolvers<void>();
  await page.route('**/api/v1/events', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    submissions += 1;
    await gate.promise;
    await route.abort().catch(() => {});
  });
  try {
    await page.getByRole('button', { name: /^Publicar aviso$/ }).click();
    await browserExpect(page.getByRole('button', { name: 'Publicación sin confirmar' })).toBeDisabled({ timeout: 18000 });
    await page.getByRole('link', { name: 'Cómo funciona', exact: true }).first().click();
    await page.goBack();
    await browserExpect(page.getByLabel('Título')).toHaveValue('SIMULACIÓN: publicación sin respuesta');
    await browserExpect(page.getByRole('button', { name: 'Publicación sin confirmar' })).toBeDisabled();
    expect(submissions).toBe(1);
    expect((await pool.query('SELECT count(*)::int AS total FROM events')).rows[0].total).toBe(0);
    if (process.env.KPASO_QA_SCREENSHOT_DIR) {
      for (const width of [320, 683, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => { window.scrollTo(0, 0); });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.screenshot({ path: join(process.env.KPASO_QA_SCREENSHOT_DIR, `publication-timeout-${width}.png`), fullPage: true, animations: 'disabled' });
      }
    }
  } finally { gate.resolve(); }
}, 45000);
