import { expect, test, eventFixture } from '../fixtures/api.ts';

async function readyMap(page: import('@playwright/test').Page) {
  await page.goto('/map');
  await expect(page.getByRole('group', { name: 'Escala del área visible' })).toBeVisible();
  const canvas = page.locator('.maplibregl-canvas');
  const box = (await canvas.boundingBox())!;
  return { canvas, center: { x: box.width / 2, y: box.height / 2 } };
}

test('abre solo con clic y conserva teclado y selección exacta de zona', async ({ page, api }) => {
  api.streamMode = 'connected';
  api.heatmap = [{ ...api.heatmap[0]!, count: 8 }];
  api.events[0] = eventFixture(0, { impactScope: 'block' });
  const { canvas } = await readyMap(page);
  const reference = page.locator('[data-context-marker]').first();
  await reference.hover();
  await page.waitForTimeout(450);
  await expect(page.getByRole('dialog', { name: 'Avisos de esta zona' })).toHaveCount(0);
  expect(api.calls.some(({ path, query }) => path === '/api/v1/events' && query.has('zone'))).toBe(false);
  await reference.click();
  const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
  await expect(popup).toBeVisible();
  await expect(popup).toBeFocused();
  const closeButton = popup.getByRole('button', { name: 'Cerrar avisos de la zona' });
  const closeBox = (await closeButton.boundingBox())!;
  expect(closeBox.width).toBeGreaterThanOrEqual(44);
  expect(closeBox.height).toBeGreaterThanOrEqual(44);
  await expect(popup.locator('[class*="zoneEyebrow"] .action-icon')).toHaveCSS('margin-inline-end', '0px');
  await expect(popup.locator('[class*="zoneStatus"] .action-icon')).toHaveCSS('margin-inline-end', '0px');
  await popup.press('Escape');
  await expect(popup).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await canvas.press('Enter');
  await expect(popup).toBeVisible();
  await popup.getByRole('button', { name: 'Ver avisos de esta zona' }).click();
  await expect(page.getByRole('group', { name: 'Zona seleccionada' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Avisos de esta zona', exact: true })).toBeVisible();
  await expect.poll(() => api.calls.filter(({ path, query }) => path === '/api/v1/events' && query.get('zone') === '250:0:1').length).toBeGreaterThan(1);
  await expect(page.getByRole('heading', { name: 'Corte de luz en la zona' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Demoras sobre avenida' })).toHaveCount(0);
});

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`conserva calor y popup contenidos en ${width}px con matriz regular`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const original = api.heatmap[0]!.cell;
    const categories = ['public_services', 'traffic', 'security', 'weather', 'infrastructure', 'health', 'other'];
    api.heatmap = Array.from({ length: 25 }, (_, index) => {
      const count = 1 + index * 300;
      return {
        count,
        categories: Object.fromEntries(categories.map((category, offset) => [category, Math.floor(count / 7) + (offset < count % 7 ? 1 : 0)])),
        cell: { type: 'Polygon' as const, coordinates: original.coordinates.map((ring) => ring.map(([x, y]) => [x! + (index % 5 - 2) * 0.003, y! + (Math.floor(index / 5) - 2) * 0.003])) },
      };
    });
    api.events = Array.from({ length: 3 }, (_, index) => eventFixture(index, { cell: original, title: `Aviso comunitario de prueba con un título de dos líneas ${index + 1}` }));
    const { canvas, center } = await readyMap(page);
    const references = page.locator('[data-context-marker]');
    await expect(references.first()).toBeVisible();
    expect(await references.first().evaluate((element) => {
      const box = element.getBoundingClientRect();
      const icon = element.querySelector('svg')!.getBoundingClientRect();
      const label = element.querySelector('[class*="contextLabel"]')!.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44 && Math.abs(box.x + box.width / 2 - icon.x - icon.width / 2) < 0.5
        && icon.top >= box.top && icon.bottom <= box.bottom && label.left >= box.left && label.right <= box.right;
    })).toBe(true);
    const bounds = (await canvas.boundingBox())!;
    expect(await references.count()).toBeLessThanOrEqual(Math.min(8, Math.max(1, Math.floor(bounds.width * bounds.height / 60000))));
    const heatmapPath = testInfo.outputPath(`calor-${width}.png`);
    await page.locator('[class*="frame"]').first().screenshot({ path: heatmapPath, animations: 'disabled' });
    await testInfo.attach(`calor-${width}`, { path: heatmapPath, contentType: 'image/png' });
    await canvas.click({ position: center });
    const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
    await expect(popup).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const frame = page.locator('[class*="frame"]').first();
    const frameBox = (await frame.boundingBox())!;
    const popupBox = (await popup.boundingBox())!;
    expect(popupBox.x).toBeGreaterThanOrEqual(frameBox.x);
    expect(popupBox.x + popupBox.width).toBeLessThanOrEqual(frameBox.x + frameBox.width);
    expect(popupBox.y + popupBox.height).toBeLessThanOrEqual(frameBox.y + frameBox.height - 24);
    const bodyBox = (await popup.getByRole('region', { name: 'Contenido de la zona' }).boundingBox())!;
    const actionBox = (await popup.getByRole('button', { name: 'Ver avisos de esta zona' }).boundingBox())!;
    expect(bodyBox.y + bodyBox.height).toBeLessThanOrEqual(actionBox.y);
    await expect(page.getByRole('button', { name: 'Acercar el mapa', exact: true })).toHaveCount(0);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const path = testInfo.outputPath(`zonas-${width}.png`);
    await page.screenshot({ path, fullPage: true, animations: 'disabled' });
    await testInfo.attach(`zonas-${width}`, { path, contentType: 'image/png' });
  });
}

test('hides references during zoom and never keeps icons after the heat becomes empty', async ({ page, api }) => {
  api.heatmap = [{ ...api.heatmap[0]!, count: 8 }];
  await readyMap(page);
  const references = page.locator('[data-context-marker]');
  await expect(references).toHaveCount(1);
  await references.first().focus();
  await page.keyboard.press('Enter');
  const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
  await expect(popup).toBeVisible();
  await popup.press('Escape');
  let release: (() => void) | undefined;
  let waiting = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/v1/heatmap?**', async (route) => {
    waiting = true;
    await gate;
    await route.fallback();
  });
  await page.getByRole('button', { name: 'Acercar', exact: true }).click();
  await expect(references).toHaveCount(0);
  await expect.poll(() => waiting).toBe(true);
  api.heatmap = [];
  release!();
  await expect(page.getByText('Sin avisos para estos filtros.')).toBeVisible();
  await expect(references).toHaveCount(0);
});

test.describe('exploración táctil', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 800 } });
  test('abre y cierra una zona mediante toque', async ({ page }) => {
    await readyMap(page);
    await page.locator('[data-context-marker]').first().tap();
    const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
    await expect(popup).toBeVisible();
    await popup.getByRole('button', { name: 'Cerrar avisos de la zona' }).tap();
    await expect(popup).toHaveCount(0);
  });
});

test('mantiene el rango geográfico al acercarse sin encoger los círculos', async ({ page, api }, testInfo) => {
  const original = api.heatmap[0]!.cell;
  api.heatmap = Array.from({ length: 9 }, (_, index) => ({
    count: 1000,
    cell: { type: 'Polygon' as const, coordinates: original.coordinates.map((ring) => ring.map(([x, y]) => [x! + (index % 3 - 1) * 0.0025, y! + (Math.floor(index / 3) - 1) * 0.0025])) },
  }));
  await readyMap(page);
  const frame = page.locator('[class*="frame"]').first();
  const overview = testInfo.outputPath('calor-fusionado.png');
  await frame.screenshot({ path: overview, animations: 'disabled' });
  await testInfo.attach('calor-fusionado', { path: overview, contentType: 'image/png' });
  for (let step = 0; step < 3; step += 1) {
    await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/v1/heatmap?') && response.ok()),
      page.getByRole('button', { name: 'Acercar', exact: true }).click(),
    ]);
  }
  const query = api.calls.filter(({ path }) => path === '/api/v1/heatmap').at(-1)!.query;
  expect(Number(query.get('zoom'))).toBeGreaterThanOrEqual(15);
  await expect(page.getByRole('status').filter({ hasText: '9.000 avisos en 9 zonas visibles' })).toBeVisible();
  const detail = testInfo.outputPath('calor-separado.png');
  await frame.screenshot({ path: detail, animations: 'disabled' });
  await testInfo.attach('calor-separado', { path: detail, contentType: 'image/png' });
});
