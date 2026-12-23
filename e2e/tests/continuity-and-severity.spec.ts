import { choosePublicationCenter, expect, test } from '../fixtures/api.ts';

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`keeps mixed-severity counts and correction controls readable at ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.streamMode = 'connected'; api.moderatorRole = 'moderator';
    api.reports[0]!.severity = 'critical'; api.reports[0]!.severitySource = 'ai';
    api.heatmap = [{ ...api.heatmap[0]!, count: 501, severity: 'critical', severityCounts: { unknown: 0, informational: 500, caution: 0, high: 0, critical: 1 } }];
    await page.goto('/map');
    const marker = page.locator('[data-context-marker][data-severity="critical"]');
    await expect(marker).toContainText('Crítico · 1/501');
    await testInfo.attach(`severity-map-${width}.png`, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
    await marker.click();
    const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
    await expect(popup.getByRole('list', { name: 'Avisos por gravedad' })).toBeVisible();
    await expect(popup.getByRole('list', { name: 'Avisos por gravedad' })).toContainText('Crítico1');
    const body = await popup.getByRole('region', { name: 'Contenido de la zona' }).boundingBox();
    expect(body!.height).toBeGreaterThanOrEqual(44);
    await testInfo.attach(`severity-zone-${width}.png`, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
    await page.goto('http://moderation.localhost:5176/');
    await page.getByRole('button', { name: 'Corregir gravedad' }).click();
    const dialog = page.getByRole('dialog', { name: 'Corregir gravedad' });
    await expect(dialog.getByRole('combobox', { name: 'Gravedad estimada' })).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await testInfo.attach(`severity-correction-${width}.png`, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
    await dialog.press('Escape');
    await expect(page.getByRole('button', { name: 'Corregir gravedad' })).toBeFocused();
  });
}

test('keeps one publication in flight through help and shows the resulting severity', async ({ page, api }) => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/v1/events', async (route) => {
    if (route.request().method() === 'POST') await gate;
    await route.fallback();
  });
  await page.goto('/publish');
  await page.getByRole('textbox', { name: 'Título' }).fill('Corte de luz en barrio Centro');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByRole('combobox', { name: 'Alcance del aviso' }).selectOption('block');
  await choosePublicationCenter(page);
  await page.getByRole('button', { name: 'Publicar aviso', exact: true }).click();
  await expect(page.getByRole('progressbar', { name: 'Evaluación del aviso' })).toBeVisible();
  await page.getByRole('link', { name: 'Cómo funciona', exact: true }).first().click();
  await page.getByRole('link', { name: 'Mapa', exact: true }).click();
  await page.getByRole('link', { name: 'Publicar un aviso', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revisando el aviso…' })).toBeDisabled();
  release!();
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
  await expect(page.getByText('Sin determinar', { exact: true })).toBeVisible();
  expect(api.publicationCount).toBe(1);
});

test('corrects estimated severity in moderation with an explicit reason', async ({ page, api }) => {
  api.moderatorRole = 'moderator';
  api.reports[0]!.severity = 'critical'; api.reports[0]!.severitySource = 'ai';
  await page.goto('http://moderation.localhost:5176/');
  await page.getByRole('button', { name: 'Corregir gravedad' }).click();
  const dialog = page.getByRole('dialog', { name: 'Corregir gravedad' });
  await expect(dialog.getByRole('button', { name: 'Confirmar corrección' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Gravedad estimada' }).selectOption('caution');
  await dialog.getByRole('combobox', { name: 'Motivo de la corrección' }).selectOption('classification_error');
  await dialog.getByRole('button', { name: 'Confirmar corrección' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Ajustada por moderación', { exact: false })).toBeVisible();
  expect(api.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/severity'))).toHaveLength(1);
});

test('shows critical color independently from count and exposes mixed severity counts', async ({ page, api }) => {
  api.streamMode = 'connected';
  api.heatmap = [{ ...api.heatmap[0]!, count: 501, severity: 'critical', severityCounts: { unknown: 0, informational: 500, caution: 0, high: 0, critical: 1 } }];
  await page.goto('/map');
  const marker = page.locator('[data-context-marker][data-severity="critical"]');
  await expect(marker).toBeVisible(); await marker.click();
  const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
  await expect(popup.getByRole('list', { name: 'Avisos por gravedad' })).toContainText('Crítico1');
  await expect(popup.getByRole('list', { name: 'Avisos por gravedad' })).toContainText('Informativo500');
});

test('preserves the draft through help and map navigation', async ({ page }) => {
  await page.goto('/publish');
  await page.getByRole('textbox', { name: 'Título' }).fill('Corte de luz en barrio Centro');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByRole('combobox', { name: 'Alcance del aviso' }).selectOption('block');
  await choosePublicationCenter(page);
  await page.getByRole('link', { name: 'Cómo funciona', exact: true }).first().click();
  await page.getByRole('link', { name: 'Mapa', exact: true }).click();
  await page.getByRole('link', { name: 'Publicar un aviso', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Título' })).toHaveValue('Corte de luz en barrio Centro');
  await expect(page.getByRole('combobox', { name: 'Alcance del aviso' })).toHaveValue('block');
  await expect(page.getByText('Ubicación elegida.', { exact: true })).toBeVisible();
});

test('keeps locality, category and period when opening all notices', async ({ page, api }) => {
  await page.goto('/map');
  await page.getByRole('combobox', { name: 'Localidad', exact: true }).selectOption(api.localities[1]!.id);
  await page.getByRole('radio', { name: 'Filtrar por Tránsito', exact: true }).locator('..').click();
  await page.getByRole('radio', { name: 'Últimas 72 h' }).locator('..').click();
  await page.getByRole('link', { name: 'Avisos', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Localidad', exact: true })).toHaveValue(api.localities[1]!.id);
  await expect(page.getByRole('combobox', { name: 'Tipo de aviso', exact: true })).toHaveValue('traffic');
  await expect(page.getByRole('combobox', { name: 'Período' })).toHaveValue('72');
});

test('caps six-day list queries on browser Back to the map and explains the adjustment', async ({ page, api }) => {
  await page.goto('/map');
  await page.getByRole('link', { name: 'Avisos', exact: true }).click();
  await page.getByRole('combobox', { name: 'Período' }).selectOption('144');
  await page.goBack();
  await expect(page.getByText('El mapa muestra hasta las últimas 72 h. Ajustamos el período para esta vista.')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Últimas 72 h' })).toBeChecked();
  expect(api.calls.filter((call) => call.path === '/api/v1/heatmap').every((call) => Number(call.query.get('hours')) <= 72)).toBe(true);
});

test('keeps an uncertain publication locked after navigating through help', async ({ page, api }) => {
  api.enqueue('POST', '/api/v1/events', { status: 201, body: {} });
  await page.goto('/publish');
  await page.getByRole('textbox', { name: 'Título' }).fill('Corte de luz en barrio Centro');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByRole('combobox', { name: 'Alcance del aviso' }).selectOption('block');
  await choosePublicationCenter(page);
  await page.getByRole('button', { name: 'Publicar aviso', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Publicación sin confirmar' })).toBeDisabled();
  await page.getByRole('link', { name: 'Cómo funciona', exact: true }).first().click();
  await page.getByRole('link', { name: 'Mapa', exact: true }).click();
  await page.getByRole('link', { name: 'Publicar un aviso', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Publicación sin confirmar' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Título' })).toHaveValue('Corte de luz en barrio Centro');
  expect(api.publicationCount).toBe(1);
});
