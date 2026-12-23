import { choosePublicationCenter, eventFixture, expect, test } from '../fixtures/api.ts';

async function openList(page: import('@playwright/test').Page) {
  await page.goto('/map');
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Avisos' }).click();
  const selectedView = page.getByRole('region', { name: 'Vista seleccionada' });
  await expect(selectedView.getByRole('heading', { level: 1, name: 'Avisos de la comunidad' })).toBeVisible();
  await expect(selectedView.getByRole('heading', { level: 2, name: 'Avisos de la comunidad' })).toHaveCount(0);
  await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
  await expect(selectedView.getByRole('article').first()).toBeVisible();
}

async function attachView(page: import('@playwright/test').Page, testInfo: import('@playwright/test').TestInfo, name: string) {
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
    contentType: 'image/png',
  });
}

async function iconCenterOffset(frame: import('@playwright/test').Locator) {
  return frame.evaluate((element) => {
    const icon = element.querySelector('svg');
    if (!icon) return { horizontal: Number.POSITIVE_INFINITY, vertical: Number.POSITIVE_INFINITY };
    const frameBox = element.getBoundingClientRect();
    const iconBox = icon.getBoundingClientRect();
    return {
      horizontal: Math.abs(frameBox.x + frameBox.width / 2 - (iconBox.x + iconBox.width / 2)),
      vertical: Math.abs(frameBox.y + frameBox.height / 2 - (iconBox.y + iconBox.height / 2)),
    };
  });
}

async function expectIconCentered(frame: import('@playwright/test').Locator) {
  await expect.poll(async () => {
    const offset = await iconCenterOffset(frame);
    return Math.max(offset.horizontal, offset.vertical);
  }).toBeLessThanOrEqual(0.5);
}

function contrastRatio(foreground: string, background: string) {
  const luminance = (value: string) => {
    const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Unexpected RGB color: ${value}`);
    const scale = value.startsWith('color(srgb') ? 1 : 1 / 255;
    const [red, green, blue] = channels.map((channel) => {
      const normalized = channel * scale;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function measureLabelExpansion(label: import('@playwright/test').Locator) {
  return label.evaluate((element) => new Promise<{ widthAt90ms: number; opacityAt90ms: number; elapsedMs: number }>((resolve) => {
    let startedAt = 0;
    let sampleAt90ms: { widthAt90ms: number; opacityAt90ms: number } | null = null;
    const onEnd = (event: Event) => {
      const transition = event as TransitionEvent;
      if (transition.propertyName !== 'max-width' || !sampleAt90ms) return;
      element.removeEventListener('transitionend', onEnd);
      resolve({ ...sampleAt90ms, elapsedMs: transition.elapsedTime * 1000 });
    };
    const onRun = (event: Event) => {
      if ((event as TransitionEvent).propertyName !== 'max-width') return;
      element.removeEventListener('transitionrun', onRun);
      startedAt = performance.now();
      element.addEventListener('transitionend', onEnd);
      const sample = (now: number) => {
        if (now - startedAt >= 90) {
          sampleAt90ms = { widthAt90ms: element.getBoundingClientRect().width, opacityAt90ms: Number.parseFloat(getComputedStyle(element).opacity) };
          return;
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    };
    element.addEventListener('transitionrun', onRun);
  }));
}

function articleFor(page: import('@playwright/test').Page, title: string) {
  return page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
}

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`revisa mapa, avisos y publicación a ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/map');
    await expect(page.getByRole('heading', { name: '¿Qué pasa cerca?' })).toBeVisible();
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Escala del área visible' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const filterBounds = (await page.getByRole('group', { name: 'Filtros del mapa', exact: true }).boundingBox())!;
    const mapBounds = (await page.locator('.maplibregl-canvas').boundingBox())!;
    const feedBounds = (await page.getByRole('complementary', { name: 'Avisos recientes' }).boundingBox())!;
    expect(filterBounds.y + filterBounds.height).toBeLessThanOrEqual(mapBounds.y + 1);
    if (width >= 1200) {
      expect(Math.abs(mapBounds.y - feedBounds.y)).toBeLessThanOrEqual(2);
      expect(filterBounds.width).toBeGreaterThan(mapBounds.width + feedBounds.width);
    } else if (width <= 640) {
      await expect(page.getByRole('combobox', { name: 'Tipo de aviso', exact: true })).toBeVisible();
      await expect(page.getByRole('radiogroup', { name: 'Tipo de aviso' })).toBeHidden();
      expect(mapBounds.y).toBeLessThan(550);
      expect(feedBounds.y).toBeGreaterThan(mapBounds.y + mapBounds.height);
    }
    await attachView(page, testInfo, `atlas-mapa-${width}px.png`);

    if (width <= 960) {
      await page.getByRole('button', { name: 'Abrir menú' }).click();
      await page.getByRole('navigation', { name: 'Navegación móvil' }).getByRole('link', { name: 'Avisos' }).click();
    } else {
      await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Avisos' }).click();
    }
    const selectedView = page.getByRole('region', { name: 'Vista seleccionada' });
    await expect(selectedView.getByRole('heading', { name: 'Avisos de la comunidad' })).toBeVisible();
    await expect(page.getByRole('article')).toHaveCount(api.events.length);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await attachView(page, testInfo, `atlas-avisos-${width}px.png`);

    await page.getByRole('link', { name: 'Publicar un aviso' }).click();
    await expect(selectedView.getByRole('heading', { name: 'Publicar un aviso' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /análisis/i })).toHaveCount(0);
    await expect(page.getByText(/cuota gratuita|55 días/i)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Descripción' })).toHaveCount(0);
    const locate = page.getByRole('button', { name: 'Usar mi ubicación actual' });
    await expect(locate).toBeVisible();
    await expect(page.getByRole('button', { name: 'Elegir el centro del mapa' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cancelar', exact: true })).toHaveCount(0);
    const locateFitsMap = await locate.evaluate((element) => {
      const frame = element.parentElement;
      if (!frame) return false;
      const buttonBounds = element.getBoundingClientRect();
      const frameBounds = frame.getBoundingClientRect();
      return buttonBounds.right <= frameBounds.right + 1 && element.scrollWidth <= element.clientWidth;
    });
    expect(locateFitsMap).toBe(true);
    for (const name of ['Acercar', 'Alejar', 'Usar mi ubicación actual']) {
      const bounds = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }
    const form = page.locator('section[aria-labelledby="publication-title"]');
    const metrics = await form.evaluate((element) => {
      const style = getComputedStyle(element);
      return { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight),
        controls: ['event-title','event-category','event-impact-scope'].map(id => document.getElementById(id)!.getBoundingClientRect().height) };
    });
    expect(metrics.left).toBe(width <= 640 ? 16 : width < 1024 ? 24 : 32);
    expect(metrics.right).toBe(metrics.left);
    expect(metrics.controls).toEqual([48,48,48]);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await attachView(page, testInfo, `atlas-publicar-${width}px.png`);
  });
}

test('restaura la vista seleccionada al recargar y conserva Atrás/Adelante', async ({ page }) => {
  await page.goto('/?view=list');
  await expect(page).toHaveURL(/\/events$/);
  await expect(page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Avisos' })).toHaveAttribute('aria-current', 'page');

  await page.goto('/map');
  const navigation = page.getByRole('navigation', { name: 'Navegación principal' });
  await navigation.getByRole('link', { name: 'Avisos' }).click();
  await expect(page).toHaveURL(/\/events$/);
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Avisos' })).toHaveAttribute('aria-current', 'page');

  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await expect(page).toHaveURL(/\/publish$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Publicar un aviso' })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/events$/);
  await expect(page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Avisos' })).toHaveAttribute('aria-current', 'page');
});

test('envía el aviso al gate previo y no consulta al proveedor desde el navegador', async ({ page, api }) => {
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('generativelanguage.googleapis.com')) externalRequests.push(request.url());
  });
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await expect(page.getByText('Antes de publicarse, la IA revisa el título y estima la gravedad. No verifica el hecho.')).toBeVisible();
  await page.getByLabel('Título').fill('Corte de luz en barrio Candioti');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await choosePublicationCenter(page);
  await page.getByRole('button', { name: /^Publicar aviso$/ }).click();
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
  const publication = api.calls.find(({ method, path }) => method === 'POST' && path === '/api/v1/events');
  expect(publication?.body).not.toHaveProperty('moderationAiConsent');
  expect(api.calls.some(({ path }) => path === '/api/v1/moderation-analysis/availability')).toBe(false);
  expect(externalRequests).toEqual([]);
});

test('mantiene la revisión en curso hasta recibir aprobación del servidor', async ({ page }, testInfo) => {
  let approve: (() => void) | undefined;
  const approval = new Promise<void>((resolve) => { approve = resolve; });
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await page.getByLabel('Título').fill('Corte de luz en barrio Candioti');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await choosePublicationCenter(page);
  await page.route('**/api/v1/events', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    await approval;
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ event: {
        id: 'c50fd3f8-0b45-4e2d-98e7-4bfb80b9b329',
        createdAt: '2026-10-25T12:00:00.000Z',
        category: 'public_services',
        impactScope: 'block',
        locality: { name: 'Santa Fe', accuracy: 'approximate' },
        neighborhood: null,
      } }),
    });
  });
  await page.getByRole('button', { name: 'Publicar aviso' }).click();
  const reviewing = page.getByRole('button', { name: 'Revisando el aviso…' });
  await expect(reviewing).toBeDisabled();
  await expect(page.getByText('Revisando las normas y estimando la gravedad…')).toHaveAttribute('role', 'status');
  await attachView(page, testInfo, 'aviso-en-revision-ia.png');

  approve?.();
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
});

test('conserva el borrador y no publica si Gemini no puede revisar', async ({ page, api }) => {
  api.enqueue('POST', '/api/v1/events', { status: 503, body: { error: { code: 'MODERATION_UNAVAILABLE' } } });
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await page.getByLabel('Título').fill('Corte de luz en barrio Candioti');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await choosePublicationCenter(page);
  await page.getByRole('button', { name: /^Publicar aviso$/ }).click();
  await expect(page.getByRole('alert')).toContainText('No se publicó');
  await expect(page.getByLabel('Título')).toHaveValue('Corte de luz en barrio Candioti');
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toHaveCount(0);
});

test('conserva el borrador si la revisión no aprueba el aviso', async ({ page, api }) => {
  api.enqueue('POST', '/api/v1/events', { status: 422, body: { error: { code: 'MODERATION_REJECTED' } } });
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await page.getByLabel('Título').fill('Corte de luz en barrio Candioti');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await choosePublicationCenter(page);
  await page.getByRole('button', { name: /^Publicar aviso$/ }).click();

  await expect(page.getByRole('alert')).toContainText('El aviso no se aprobó');
  await expect(page.getByLabel('Título')).toHaveValue('Corte de luz en barrio Candioti');
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toHaveCount(0);
});

test('mantiene claras las etiquetas del mapa y usa radios de control en las reacciones', async ({ page, api }) => {
  expect(api.events.length).toBeGreaterThan(0);
  await page.goto('/map');
  const mapCaption = page.getByText(/Ubicación aproximada/);
  await expect(mapCaption).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(mapCaption).toHaveCSS('color', 'rgb(21, 49, 61)');
  await expect(mapCaption).toHaveCSS('border-radius', '10px');

  await openList(page);
  const voteButton = articleFor(page, 'Corte de luz en la zona').getByRole('button', { name: /Sigue ocurriendo/ });
  await expect(voteButton).toHaveCSS('border-radius', '10px');
});

test('usa una cromática coherente y mide el estiramiento progresivo de las acciones', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openList(page);
  const article = articleFor(page, 'Corte de luz en la zona');
  const up = article.getByRole('button', { name: /Sigue ocurriendo/ });
  const down = article.getByRole('button', { name: /Ya pasó/ });
  const report = article.getByRole('button', { name: 'Reportar aviso' });
  const upIconFrame = up.locator('[data-slot="reaction-icon"]');
  const downIconFrame = down.locator('[data-slot="reaction-icon"]');
  const reportIconFrame = report.locator('[data-slot="report-icon"]');
  const upIcon = upIconFrame.locator('svg');
  const downIcon = downIconFrame.locator('svg');
  const reportIcon = reportIconFrame.locator('svg');
  const upLabel = up.locator('span').last();
  const downLabel = down.locator('span').last();
  const reportLabel = report.locator('span').last();

  const iconFrames = [[upIconFrame, upIcon], [downIconFrame, downIcon], [reportIconFrame, reportIcon]] as const;
  for (const [frame] of iconFrames) {
    await expectIconCentered(frame);
  }
  await expect(upIconFrame).toHaveCSS('width', '24px');
  await expect(upIconFrame).toHaveCSS('height', '24px');
  await expect(reportIconFrame).toHaveCSS('width', '42px');
  await expect(reportIconFrame).toHaveCSS('height', '42px');
  await expect(report).toHaveCSS('width', '44px');
  await expect(report).toHaveCSS('height', '44px');
  await expectIconCentered(report);
  await expect(reportLabel).toHaveCSS('padding-inline-start', '0px');

  await expect(up).toHaveCSS('color', 'rgb(21, 49, 61)');
  await expect(down).toHaveCSS('color', 'rgb(21, 49, 61)');
  await expect(report).toHaveCSS('color', 'rgb(180, 35, 53)');
  for (const label of [upLabel, downLabel, reportLabel]) {
    const timings = await label.evaluate((element) => getComputedStyle(element).transitionDuration.split(',').map((value) => Number.parseFloat(value)));
    const properties = await label.evaluate((element) => getComputedStyle(element).transitionProperty.split(',').map((value) => value.trim()));
    const easing = await label.evaluate((element) => getComputedStyle(element).transitionTimingFunction);
    expect(timings[0]).toBeCloseTo(0.42, 2);
    expect(properties).not.toContain('opacity');
    expect(easing).toContain('cubic-bezier(0.33, 0, 0.67, 1)');
  }

  const upExpansion = measureLabelExpansion(upLabel);
  await up.hover();
  const upMeasured = await upExpansion;
  await expect(upLabel).toHaveCSS('opacity', '1');
  await expect(upLabel).toHaveCSS('max-width', '36px');
  expect(upMeasured.widthAt90ms).toBeLessThan((await upLabel.boundingBox())!.width * 0.65);
  expect(upMeasured.opacityAt90ms).toBe(1);
  expect(upMeasured.elapsedMs).toBeGreaterThanOrEqual(400);
  expect(upMeasured.elapsedMs).toBeLessThanOrEqual(480);
  await expect(up).toHaveCSS('color', 'rgb(49, 91, 255)');
  const upColors = await up.evaluate((element) => {
    const style = getComputedStyle(element);
    return { foreground: style.color, background: style.backgroundColor };
  });
  expect(contrastRatio(upColors.foreground, upColors.background), `${upColors.foreground} on ${upColors.background}`).toBeGreaterThanOrEqual(4.5);
  await expectIconCentered(upIconFrame);
  await attachView(page, testInfo, 'acciones-reaccion-sigue-expandida.png');
  const downExpansion = measureLabelExpansion(downLabel);
  await down.hover();
  const downMeasured = await downExpansion;
  await expect(downLabel).toHaveCSS('opacity', '1');
  await expect(downLabel).toHaveCSS('max-width', '48px');
  expect(downMeasured.widthAt90ms).toBeLessThan((await downLabel.boundingBox())!.width * 0.65);
  expect(downMeasured.opacityAt90ms).toBe(1);
  expect(downMeasured.elapsedMs).toBeGreaterThanOrEqual(400);
  expect(downMeasured.elapsedMs).toBeLessThanOrEqual(480);
  await expect(down).toHaveCSS('color', 'rgb(49, 91, 255)');
  const downColors = await down.evaluate((element) => {
    const style = getComputedStyle(element);
    return { foreground: style.color, background: style.backgroundColor };
  });
  expect(contrastRatio(downColors.foreground, downColors.background), `${downColors.foreground} on ${downColors.background}`).toBeGreaterThanOrEqual(4.5);
  expect(downColors.foreground).toBe(upColors.foreground);
  expect(downColors.background).toBe(upColors.background);
  await expectIconCentered(downIconFrame);
  await attachView(page, testInfo, 'acciones-reaccion-ya-paso-expandida.png');
  const reportColor = await report.evaluate((element) => getComputedStyle(element).color);
  const reportSurface = await report.evaluate((element) => getComputedStyle(element).backgroundColor);
  const reportExpansion = measureLabelExpansion(reportLabel);
  await report.hover();
  const reportMeasured = await reportExpansion;
  await expect(reportLabel).toHaveCSS('opacity', '1');
  await expect(reportLabel).toHaveCSS('max-width', '96px');
  expect(reportMeasured.widthAt90ms).toBeLessThan((await reportLabel.boundingBox())!.width * 0.65);
  expect(reportMeasured.opacityAt90ms).toBe(1);
  expect(reportMeasured.elapsedMs).toBeGreaterThanOrEqual(400);
  expect(reportMeasured.elapsedMs).toBeLessThanOrEqual(480);
  await expect(reportLabel).toHaveCSS('padding-inline-start', '6px');
  await expect(report).toHaveCSS('color', reportColor);
  await expect(report).toHaveCSS('background-color', reportSurface);
  await expectIconCentered(reportIconFrame);
  await attachView(page, testInfo, 'acciones-reportar-expandida.png');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await up.hover();
  await expect(upLabel).toHaveCSS('opacity', '1');
  const reducedMotionDuration = await upLabel.evaluate((element) => Number.parseFloat(getComputedStyle(element).transitionDuration));
  expect(reducedMotionDuration).toBe(0);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const width of [768, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await up.hover();
    await expect(up).toHaveCSS('color', 'rgb(21, 49, 61)');
    await expect(upLabel).toHaveCSS('opacity', '0');
    for (const [frame] of iconFrames) await expectIconCentered(frame);
  }
});

test('mantiene separación de iconos y objetivos táctiles de 44 px', async ({ page, api }) => {
  api.events[0] = eventFixture(0, { impactScope: 'block' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/map');
  await expect(page.getByRole('heading', { name: '¿Qué pasa cerca?' })).toBeVisible();

  for (const icon of [page.locator('[data-map-overlay]').filter({ hasText: /Ubicación aproximada/ }).locator('.action-icon'), page.locator('[class*="emergencyNote"] .action-icon')]) {
    await expect(icon).toHaveCSS('margin-inline-end', '0px');
  }
  const period = page.locator('label').filter({ has: page.getByRole('radio', { name: 'Últimas 24 h' }) });
  const periodBox = (await period.boundingBox())!;
  expect(periodBox.height).toBeGreaterThanOrEqual(44);
  for (const control of await page.locator('.maplibregl-ctrl-group button').all()) {
    const box = (await control.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  for (const link of await page.getByRole('navigation', { name: 'Navegación del pie' }).getByRole('link').all()) {
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  expect((await page.locator('[class*="footerMeta"] a').boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await openList(page);
  const article = articleFor(page, 'Corte de luz en la zona');
  await expect(article.locator('[class*="impactScope"]')).toBeVisible();
  await expect(article.locator('[class*="impactScope"] .action-icon')).toHaveCSS('margin-inline-end', '0px');
  await article.getByRole('button', { name: 'Reportar aviso' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reportar aviso' });
  for (const button of await dialog.getByRole('button').all()) {
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  const reason = dialog.getByRole('radio', { name: 'Aviso duplicado' }).locator('xpath=..');
  expect((await reason.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('permite cambiar de vista cuando el usuario no redujo el movimiento', async ({ page, api }) => {
  expect(api.events.length).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/map');
  const navigation = page.getByRole('navigation', { name: 'Navegación principal' });
  await navigation.getByRole('link', { name: 'Avisos' }).click();
  await expect(page.getByRole('heading', { name: 'Avisos de la comunidad' })).toBeVisible();
  await navigation.getByRole('link', { name: 'Mapa' }).click();
  await expect(page.getByRole('heading', { name: '¿Qué pasa cerca?' })).toBeVisible();
});

test('filtra avisos por localidad, categoría y período', async ({ page, api }, testInfo) => {
  await openList(page);
  await page.getByLabel('Localidad').selectOption({ label: 'Santo Tomé' });
  await page.getByLabel('Tipo de aviso').selectOption('traffic');
  await page.getByLabel('Período').selectOption('144');

  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Demoras sobre avenida' })).toBeVisible();
  await expect.poll(() => {
    const call = api.calls.filter(({ path }) => path === '/api/v1/events').at(-1);
    return [call?.query.get('localityId'), call?.query.get('category'), call?.query.get('hours')].join('|');
  }).toBe('06eab4ce-bb7b-473b-9d4e-3f2d9634b111|traffic|144');
  await attachView(page, testInfo, 'avisos-filtrados.png');
});

test('permite indicar si el hecho sigue ocurriendo o ya pasó', async ({ page, api }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openList(page);
  const article = articleFor(page, 'Corte de luz en la zona');
  const upVote = article.getByRole('button', { name: /Sigue ocurriendo/ });
  const downVote = article.getByRole('button', { name: /Ya pasó/ });

  await upVote.click();
  await expect(upVote).toHaveAttribute('aria-pressed', 'true');
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(0, 0);
    await expect(upVote).toHaveAttribute('aria-pressed', 'true');
    await expect(upVote).toHaveCSS('color', 'rgb(49, 91, 255)');
    await expect(upVote).toHaveCSS('background-color', 'rgb(234, 240, 255)');
    await expect(upVote).toHaveCSS('border-color', 'rgb(49, 91, 255)');
    await expect(upVote).toHaveCSS('border-width', '2px');
    const selectedUpColors = await upVote.evaluate((element) => {
      const style = getComputedStyle(element);
      return { foreground: style.color, background: style.backgroundColor };
    });
    expect(contrastRatio(selectedUpColors.foreground, selectedUpColors.background)).toBeGreaterThanOrEqual(4.5);
  }
  await expect(upVote).toContainText('4');
  await downVote.click();
  await expect(downVote).toHaveAttribute('aria-pressed', 'true');
  await expect(upVote).toHaveAttribute('aria-pressed', 'false');
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(0, 0);
    await expect(upVote).toHaveAttribute('aria-pressed', 'false');
    await expect(upVote).toHaveCSS('color', 'rgb(21, 49, 61)');
    await expect(upVote).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(downVote).toHaveAttribute('aria-pressed', 'true');
    await expect(downVote).toHaveCSS('color', 'rgb(49, 91, 255)');
    await expect(downVote).toHaveCSS('background-color', 'rgb(234, 240, 255)');
    await expect(downVote).toHaveCSS('border-color', 'rgb(49, 91, 255)');
    await expect(downVote).toHaveCSS('border-width', '2px');
    const selectedDownColors = await downVote.evaluate((element) => {
      const style = getComputedStyle(element);
      return { foreground: style.color, background: style.backgroundColor };
    });
    expect(contrastRatio(selectedDownColors.foreground, selectedDownColors.background)).toBeGreaterThanOrEqual(4.5);
  }
  await expect(upVote).toContainText('3');
  await expect(downVote).toContainText('1');
  expect(api.calls.filter(({ method, path }) => method === 'PUT' && path.endsWith('/vote'))).toHaveLength(2);
  await attachView(page, testInfo, 'aviso-con-reaccion.png');
});

test('muestra el límite en toda la lista y recupera las reacciones al terminar la pausa', async ({ page, api }) => {
  await page.clock.install({ time: new Date() });
  await openList(page);
  const article = articleFor(page, 'Corte de luz en la zona');
  const otherArticle = articleFor(page, api.events[1]!.title);
  const vote = article.getByRole('button', { name: /Sigue ocurriendo/ });
  const eventId = (await article.getByRole('heading').getAttribute('id'))?.replace('event-', '');
  api.enqueue('PUT', `/api/v1/events/${eventId}/vote`, {
    status: 429,
    body: { error: { code: 'RATE_LIMITED' } },
    headers: { 'retry-after': '10' },
  });

  await vote.click();
  const pause = page.getByText('Por ahora no podés reaccionar en ningún aviso.', { exact: true });
  await expect(pause.locator('..')).toContainText('Probá de nuevo en 10 s.');
  await expect(article.getByRole('alert')).toHaveCount(0);
  await expect(otherArticle.getByRole('button', { name: /Sigue ocurriendo/ })).toHaveAttribute('aria-disabled', 'true');
  await expect.poll(() => api.calls.filter(({ method, path }) => method === 'PUT' && path.endsWith('/vote')).length).toBe(1);
  await page.clock.fastForward(10_000);
  await expect(page.getByText('Ya podés reaccionar en cualquier aviso.', { exact: true }).last()).toBeVisible();
  await expect(otherArticle.getByRole('button', { name: /Sigue ocurriendo/ })).toHaveAttribute('aria-disabled', 'false');
  await vote.click();
  await expect(article.getByRole('button', { name: /Sigue ocurriendo/ })).toHaveAttribute('aria-pressed', 'true');
  expect(api.calls.filter(({ method, path }) => method === 'PUT' && path.endsWith('/vote'))).toHaveLength(2);
});

test('recibe reportes privados por motivo y devuelve el foco al aviso', async ({ page, api }, testInfo) => {
  await openList(page);
  const article = articleFor(page, 'Corte de luz en la zona');
  const trigger = article.getByRole('button', { name: 'Reportar aviso' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Reportar aviso' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('border-top-width', '1px');
  await expect(dialog).toHaveCSS('border-radius', '16px');
  const sendReport = dialog.getByRole('button', { name: 'Enviar reporte' });
  await expect(sendReport).toHaveCSS('border-radius', '10px');
  await expect(dialog.getByText('Tu reporte es privado y no oculta el aviso automáticamente.')).toBeVisible();
  await dialog.getByLabel('Información engañosa').check();
  await sendReport.hover();
  await expect(sendReport).toHaveCSS('background-color', 'rgb(36, 73, 216)');
  await sendReport.click();
  await expect(dialog.getByText('Recibimos tu reporte para revisión. Es privado y no oculta el aviso automáticamente.')).toBeVisible();
  await expect(article.getByRole('button', { name: 'Reporte recibido' })).toHaveAttribute('aria-disabled', 'true');
  const reportedTrigger = article.getByRole('button', { name: 'Reporte recibido' });
  const reportCall = api.calls.find(({ method, path }) => method === 'POST' && path.endsWith('/reports'));
  expect(reportCall?.body).toEqual({ reason: 'misleading' });
  await attachView(page, testInfo, 'reporte-confirmado.png');

  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await expect(reportedTrigger).toBeFocused();
});

test('respeta Retry-After en reportes y no los reenvía automáticamente', async ({ page, api }) => {
  await page.clock.install({ time: new Date() });
  await openList(page);
  const article = articleFor(page, 'Corte de luz en la zona');
  await article.getByRole('button', { name: 'Reportar aviso' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reportar aviso' });
  await dialog.getByLabel('Aviso duplicado').check();
  const eventId = (await article.getByRole('heading', { name: 'Corte de luz en la zona' }).getAttribute('id'))?.replace('event-', '');
  api.enqueue('POST', `/api/v1/events/${eventId}/reports`, {
    status: 429,
    body: { error: { code: 'RATE_LIMITED' } },
    headers: { 'retry-after': '10' },
  });

  await dialog.getByRole('button', { name: 'Enviar reporte' }).click();
  await expect(dialog.getByRole('alert')).toContainText('muchas solicitudes');
  expect(api.calls.filter(({ method, path }) => method === 'POST' && path.endsWith('/reports'))).toHaveLength(1);
  await page.clock.fastForward(10_000);
  await dialog.getByRole('button', { name: 'Enviar reporte' }).click();
  await expect(dialog.getByText(/Recibimos tu reporte/)).toBeVisible();
  expect(api.calls.filter(({ method, path }) => method === 'POST' && path.endsWith('/reports'))).toHaveLength(2);
});

test('carga más avisos y conserva el foco al terminar', async ({ page, api }) => {
  api.events = Array.from({ length: 21 }, (_, index) => eventFixture(index, { title: `Aviso comunitario ${index + 1}` }));
  await openList(page);
  await page.getByRole('button', { name: 'Cargar más avisos' }).click();
  await expect(page.getByRole('article')).toHaveCount(21);
  await expect(page.getByRole('heading', { name: 'Aviso comunitario 21' })).toBeFocused();
});

test('valida el título antes de publicar', async ({ page, api }) => {
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await page.getByLabel('Título').fill('Luz');
  await page.getByRole('button', { name: 'Publicar aviso' }).click();
  await expect(page.getByText('Escribí al menos 5 caracteres.')).toBeVisible();
  expect(api.publicationCount).toBe(0);
});

test('solicita geolocalización solo al pulsar y permite marcar tras denegar el permiso', async ({ page, api }) => {
  await page.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(window, 'geoCalls', { get: () => calls });
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: (_success: unknown, failure: PositionErrorCallback) => {
      calls++;
      failure({ code: 1, message: 'Permission denied' } as GeolocationPositionError);
    } } });
  });
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  expect(await page.evaluate(() => Reflect.get(window, 'geoCalls'))).toBe(0);
  await expect(page.getByText('Ubicación elegida.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Usar mi ubicación actual' }).click();
  await expect(page.getByText('No pudimos usar tu ubicación. Marcá dónde ocurrió en el mapa.')).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'geoCalls'))).toBe(1);
  await choosePublicationCenter(page);
  await expect(page.getByText('Ubicación elegida.', { exact: true })).toBeVisible();
  expect(api.publicationCount).toBe(0);
});

test.describe('ubicación táctil al publicar', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 900 } });
  test('marca con un toque sin seleccionar ni enviar automáticamente', async ({ page, api }) => {
    await page.goto('/map');
    await page.getByRole('link', { name: 'Publicar un aviso' }).click();
    await expect(page.getByText('Cargando el mapa…', { exact: true })).toHaveCount(0);
    await expect(page.locator('.maplibregl-marker')).toHaveCount(0);
    const canvas = page.getByRole('region', { name: /Mapa para elegir el punto del aviso/ });
    const bounds = (await canvas.boundingBox())!;
    await canvas.tap({ position: { x: bounds.width * 0.4, y: bounds.height * 0.6 } });
    await expect(page.locator('.maplibregl-marker')).toHaveCount(1);
    await expect(page.getByText('Ubicación elegida.', { exact: true })).toBeVisible();
    expect(api.publicationCount).toBe(0);
    await page.getByLabel('Título', { exact: true }).fill('Agua acumulada en la calle');
    await page.getByLabel('Tipo de aviso').selectOption('flooding');
    await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
    await page.getByLabel('Alcance del aviso').selectOption('point');
    await page.getByRole('button', { name: 'Publicar aviso', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
    expect(api.publicationCount).toBe(1);
  });
});

test('publica desde el centro elegido, confirma zona aproximada y no expone coordenadas', async ({ page, api }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await expect(page.getByLabel('Descripción')).toHaveCount(0);
  await page.getByLabel('Título').fill('Corte de luz en barrio');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await expect(page.getByLabel('Título')).toHaveAttribute('placeholder', 'Ej.: Corte de luz');
  await choosePublicationCenter(page);
  await expect(page.getByRole('status').filter({ hasText: 'Ubicación elegida.' })).toBeVisible();
  await page.getByRole('button', { name: 'Publicar aviso' }).click();
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByText('Zona aproximada: Centro · Santa Fe')).toBeVisible();
  await expect(page.getByText(/-31\.633|-60\.7/)).toHaveCount(0);
  expect(api.publicationCount).toBe(1);
  expect(api.calls.find(({ method, path }) => method === 'POST' && path === '/api/v1/events')?.body).toEqual({
    title: 'Corte de luz en barrio',
    category: 'public_services',
    impactScope: 'block',
    location: { longitude: -60.7, latitude: -31.633 },
  });
  await attachView(page, testInfo, 'publicacion-confirmada.png');
});

test('solicita alcance explícito y mantiene privada la ubicación puntual', async ({ page, api }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await page.getByLabel('Título').fill('Semáforo fuera de servicio');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('traffic');
  await choosePublicationCenter(page);
  await page.getByRole('button', { name: 'Publicar aviso', exact: true }).click();
  await expect(page.getByText('Elegí el alcance del aviso.')).toBeVisible();
  await expect(page.getByLabel('Alcance del aviso')).toBeFocused();
  expect(api.publicationCount).toBe(0);
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('point');
  await page.getByRole('button', { name: 'Publicar aviso', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
  expect(api.calls.find(({ method, path }) => method === 'POST' && path === '/api/v1/events')?.body).toMatchObject({ impactScope: 'point' });
  await expect(page.getByText(/-31\.633|-60\.7/)).toHaveCount(0);
});

test('conserva el borrador ante error de cobertura y solo reenvía tras acción explícita', async ({ page, api }) => {
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await page.getByLabel('Título').fill('Corte de agua en la zona');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await choosePublicationCenter(page);
  api.enqueue('POST', '/api/v1/events', { status: 422, body: { error: { code: 'OUTSIDE_COVERAGE' } } });

  await page.getByRole('button', { name: 'Publicar aviso' }).click();
  await expect(page.getByRole('alert')).toContainText('queda fuera del área aproximada');
  await expect(page.getByLabel('Título')).toHaveValue('Corte de agua en la zona');
  expect(api.publicationCount).toBe(1);
  await page.getByRole('button', { name: 'Publicar aviso' }).click();
  await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
  expect(api.publicationCount).toBe(2);
});

test('bloquea reenvíos automáticos si la publicación queda sin confirmar', async ({ page, api }) => {
  await page.goto('/map');
  await page.getByRole('link', { name: 'Publicar un aviso' }).click();
  await page.getByLabel('Título').fill('Desvío por obras en zona');
  await page.getByRole('combobox', { name: 'Tipo de aviso', exact: true }).selectOption('public_services');
  await page.getByLabel('Alcance del aviso').selectOption('block');
  await choosePublicationCenter(page);
  api.enqueue('POST', '/api/v1/events', { status: 503, body: { error: { code: 'TEMPORARILY_UNAVAILABLE' } } });

  await page.getByRole('button', { name: 'Publicar aviso' }).click();
  await expect(page.getByRole('alert')).toContainText('No pudimos confirmar si el aviso se publicó. No lo envíes otra vez todavía.');
  await expect(page.getByRole('button', { name: 'Publicación sin confirmar' })).toBeDisabled();
  expect(api.publicationCount).toBe(1);
});

test('las escrituras con error de validación no se repiten automáticamente', async ({ page, api }) => {
  await openList(page);
  const article = articleFor(page, 'Corte de luz en la zona');
  const id = (await article.getByRole('heading').getAttribute('id'))?.replace('event-', '');
  api.enqueue('PUT', `/api/v1/events/${id}/vote`, { status: 400, body: { error: { code: 'VALIDATION_ERROR' } } });
  await article.getByRole('button', { name: /Sigue ocurriendo/ }).click();
  await expect(article.getByRole('alert')).toContainText('No se pudo actualizar la reacción');
  await expect.poll(() => api.calls.filter(({ method, path }) => method === 'PUT' && path.endsWith('/vote')).length).toBe(1);
});

test('emite actualizaciones del listado ante eventos SSE', async ({ page, api }) => {
  api.streamMode = 'created-event';
  await openList(page);
  await expect.poll(() => api.calls.filter(({ method, path }) => method === 'GET' && path === '/api/v1/events').length).toBeGreaterThan(1);
  expect(api.calls.some(({ path }) => path === '/api/v1/stream')).toBe(true);
});
