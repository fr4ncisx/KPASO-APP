import { choosePublicationCenter, eventFixture, localityFixtures, expect, test } from '../fixtures/api.ts';


async function chooseTopic(page: import('@playwright/test').Page, label: string, value: string) {
  const compactSelect = page.getByRole('combobox', { name: 'Tipo de aviso', exact: true });
  if (await compactSelect.isVisible()) await compactSelect.selectOption(value);
  else await page.getByRole('radiogroup', { name: 'Tipo de aviso' }).getByText(label, { exact: true }).click();
}

async function openMap(page: import('@playwright/test').Page) {
  await page.goto('/map');
  await expect(page.getByRole('heading', { name: '¿Qué pasa cerca?' })).toBeVisible();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Acercar' })).toBeVisible();
  await expect(page.getByRole('region', { name: /Mapa de avisos aproximados en Santa Fe, Santo Tomé y localidades cercanas/ })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Período' })).toBeVisible();
  await expect(page.getByText('Explorá los avisos de tu comunidad en Santa Fe, Santo Tomé y alrededores. Indicá si siguen o ya pasaron.')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Últimas 24 h' })).toBeVisible();
  await expect(page.locator('section[aria-label="Vista seleccionada"] > div').first()).toHaveCSS('animation-name', 'none');
}

async function attachView(page: import('@playwright/test').Page, testInfo: import('@playwright/test').TestInfo, name: string) {
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
    contentType: 'image/png',
  });
}

test('mantiene el tema resaltado mientras se mueve el puntero y anima la selección compartida', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openMap(page);
  const group = page.getByRole('radiogroup', { name: 'Tipo de aviso' });
  const climate = group.getByRole('radio', { name: 'Filtrar por Clima' });
  const climateOption = climate.locator('xpath=..');
  const selection = page.locator('[data-slot="category-selection"]');

  await page.mouse.move(0, 0);
  await expect(climateOption).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.evaluate(() => {
    const state = window as Window & { categoryMotionSamples?: number[] };
    const samples: number[] = [];
    state.categoryMotionSamples = samples;
    const startedAt = performance.now();
    const sample = () => {
      const indicator = document.querySelector<HTMLElement>('[data-slot="category-selection"]');
      if (indicator) samples.push(indicator.getBoundingClientRect().x);
      if (performance.now() - startedAt < 500) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await climateOption.click();
  await expect(climate).toBeChecked();
  await expect(selection).toHaveCount(1);
  await expect(climateOption).toHaveCSS('background-color', 'rgb(234, 240, 255)');
  await expect(climateOption).toHaveCSS('color', 'rgb(49, 91, 255)');
  await page.waitForFunction(() => ((window as Window & { categoryMotionSamples?: number[] }).categoryMotionSamples?.length ?? 0) >= 12);
  const motionPositions = await page.evaluate(() => (window as Window & { categoryMotionSamples?: number[] }).categoryMotionSamples ?? []);
  expect(new Set(motionPositions.map(Math.round)).size).toBeGreaterThan(1);
  await attachView(page, testInfo, 'tema-seleccionado-con-puntero.png');

  const trafficOption = group.getByRole('radio', { name: 'Filtrar por Tránsito' }).locator('xpath=..');
  await trafficOption.hover();
  await expect(climateOption).toHaveCSS('background-color', 'rgb(234, 240, 255)');
  await expect(trafficOption).not.toHaveCSS('background-color', 'rgb(234, 240, 255)');

  await page.mouse.move(0, 0);
  await expect(climate).toBeChecked();
  await expect(climateOption).toHaveCSS('background-color', 'rgb(234, 240, 255)');
  await expect(climateOption).toHaveCSS('color', 'rgb(49, 91, 255)');
  await attachView(page, testInfo, 'tema-seleccionado-sin-puntero.png');

  await page.setViewportSize({ width: 768, height: 900 });
  await expect(climate).toBeChecked();
  await expect(climateOption).toHaveCSS('color', 'rgb(49, 91, 255)');
  await expect(climateOption).toHaveCSS('background-color', 'rgb(234, 240, 255)');
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(page.getByRole('combobox', { name: 'Tipo de aviso', exact: true })).toHaveValue('weather');
});

function containsLocality(query: URLSearchParams, bounds: number[]) {
  const area = query.get('bbox')!.split(',').map(Number);
  return area[0]! <= bounds[0]! && area[1]! <= bounds[1]! && area[2]! >= bounds[2]! && area[3]! >= bounds[3]!;
}

test('integra el feed y la publicación al lienzo sin perder la jerarquía', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openMap(page);
  await expect(page.getByRole('link', { name: 'Publicar un aviso' })).toHaveCSS('border-radius', '10px');
  await expect(page.getByRole('combobox', { name: 'Localidad' })).toHaveCSS('border-radius', '10px');
  const sidebar = page.getByRole('complementary', { name: 'Avisos recientes' });
  await expect(sidebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(sidebar.getByRole('article').first().locator('xpath=..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await attachView(page, testInfo, 'controles-1440px.png');

  await page.setViewportSize({ width: 768, height: 900 });
  await expect(page.getByRole('combobox', { name: 'Localidad' })).toHaveCSS('border-radius', '10px');
  await attachView(page, testInfo, 'controles-768px.png');

  await page.setViewportSize({ width: 320, height: 900 });
  await expect(page.getByRole('combobox', { name: 'Tipo de aviso', exact: true })).toHaveCSS('border-radius', '10px');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await attachView(page, testInfo, 'controles-320px.png');

  await page.goto('/events');
  await expect(page.getByRole('heading', { name: 'Avisos de la comunidad' })).toBeVisible();
  await expect(page.getByRole('article').first().locator('xpath=..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await attachView(page, testInfo, 'avisos-en-lienzo-320px.png');

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole('article').first().locator('xpath=..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await attachView(page, testInfo, 'avisos-en-lienzo-1440px.png');

  await page.goto('/publish');
  const publication = page.getByRole('heading', { name: 'Publicar un aviso' }).locator('xpath=../..');
  await expect(publication).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(publication).toHaveCSS('border-top-width', '0px');
  await expect(publication).toHaveCSS('box-shadow', 'none');
  await attachView(page, testInfo, 'publicacion-sin-marco-1440px.png');

  await page.setViewportSize({ width: 320, height: 900 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await attachView(page, testInfo, 'publicacion-sin-marco-320px.png');
});

for (const width of [320, 768, 1024, 1440]) {
  test(`encuadra localidades de distinto tamaño y todas sin perder filtros en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.streamMode = 'connected';
    await openMap(page);
    await chooseTopic(page, 'Tránsito', 'traffic');
    await page.getByRole('group', { name: 'Período' }).getByText('72 h', { exact: true }).click();
    const locality = page.getByRole('combobox', { name: 'Localidad' });
    for (const target of [localityFixtures[1]!, localityFixtures[2]!]) {
      await locality.selectOption(target.id);
      await expect.poll(() => {
        const query = api.calls.filter(({ path }) => path === '/api/v1/heatmap').at(-1)?.query;
        return query?.get('localityId') === target.id && query.get('category') === 'traffic'
          && query.get('hours') === '72' && containsLocality(query, target.viewBounds);
      }).toBe(true);
      await expect(page.getByRole('radio', { name: 'Últimas 72 h' })).toBeChecked();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await attachView(page, testInfo, `localidad-${target.name}-${width}.png`);
    }
    await locality.selectOption('');
    await expect.poll(() => {
      const query = api.calls.filter(({ path }) => path === '/api/v1/heatmap').at(-1)?.query;
      return query && !query.has('localityId') && localityFixtures.every(({ bounds }) => containsLocality(query, bounds));
    }).toBe(true);
  });
}

test.describe('traslado de localidad animado', () => {
  test.use({ reducedMotion: 'no-preference' });
  test('carga durante el viaje y reemplaza el destino sin repetir lecturas al llegar', async ({ page, api }) => {
    api.streamMode = 'connected';
    await openMap(page);
    await expect(page.getByRole('status').filter({ hasText: /avisos en .*zonas? visibles/ })).toBeVisible();
    const initialReads = api.calls.filter(({ path }) => path === '/api/v1/heatmap').length;
    const locality = page.getByRole('combobox', { name: 'Localidad' });
    await locality.selectOption(localityFixtures[1]!.id);
    await page.waitForTimeout(150);
    expect(api.calls.filter(({ path }) => path === '/api/v1/heatmap')).toHaveLength(initialReads + 1);
    await locality.selectOption(localityFixtures[2]!.id);
    await expect.poll(() => {
      const query = api.calls.filter(({ path }) => path === '/api/v1/heatmap').at(-1)?.query;
      return query?.get('localityId') === localityFixtures[2]!.id && containsLocality(query, localityFixtures[2]!.viewBounds);
    }).toBe(true);
    await expect(page.getByRole('status').filter({ hasText: /avisos en .*zonas? visibles/ })).toBeVisible();
    expect(api.calls.filter(({ path, query }) => path === '/api/v1/heatmap' && query.get('localityId') === localityFixtures[1]!.id)).toHaveLength(1);
    expect(api.calls.filter(({ path, query }) => path === '/api/v1/heatmap' && query.get('localityId') === localityFixtures[2]!.id)).toHaveLength(1);
  });
});

for (const width of [320, 768, 1024, 1440]) {
  test(`identifica inundaciones con una gota y permite publicarlas en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.events = [eventFixture(0, { category: 'flooding', title: 'Agua acumulada en la calle' })];
    api.heatmap = [{ ...api.heatmap[0]!, count: 20, categories: { flooding: 20 } }];
    await openMap(page);
    await chooseTopic(page, 'Inundaciones', 'flooding');
    const reference = page.getByRole('button', { name: /Inundaciones · 20 avisos en esta zona · Sin determinar/ });
    await expect(reference).toBeVisible();
    await expect(reference.locator('svg')).toHaveClass(/lucide-droplet/);
    await reference.click();
    const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
    await expect(popup.getByRole('heading', { name: 'Agua acumulada en la calle' })).toBeVisible();
    await expect(popup.getByText('Inundaciones', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Varios temas', { exact: true })).toHaveCount(0);
    await attachView(page, testInfo, `inundaciones-${width}.png`);
    await popup.press('Escape');
    await page.getByRole('link', { name: 'Publicar un aviso' }).click();
    await page.getByLabel('Tipo de aviso').selectOption('flooding');
    await page.getByLabel('Título').fill('Agua acumulada en la calle');
    await page.getByLabel('Alcance del aviso').selectOption('block');
    await choosePublicationCenter(page);
    await page.getByRole('button', { name: 'Publicar aviso' }).click();
    await expect(page.getByRole('heading', { name: 'Aviso publicado' })).toBeVisible();
    expect(api.calls.find(({ method, path }) => method === 'POST' && path === '/api/v1/events')?.body).toMatchObject({ category: 'flooding' });
  });
}

test('usa un favicon cuadrado con el símbolo de KPASÓ', async ({ page }) => {
  await page.goto('/help');
  await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute('href', '/brand/kpaso-symbol.svg');
  const favicon = page.locator('link[rel="icon"][type="image/svg+xml"]');
  await expect(page.locator('link[rel="icon"][type="image/png"]')).toHaveCount(0);
  const dimensions = await favicon.evaluate(async (element) => {
    const image = new Image();
    image.src = (element as HTMLLinkElement).href;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  });
  expect(dimensions.width).toBeGreaterThan(0);
  expect(dimensions.width).toBe(dimensions.height);
});

test('mantiene el lettering propio completo incluso con las fuentes bloqueadas', async ({ page }, testInfo) => {
  await page.route(/\.(woff2?|ttf)(?:\?.*)?$/, (route) => route.abort());
  const response = await page.request.get('/brand/kpaso-wordmark.svg');
  expect(response.ok()).toBe(true);
  const source = await response.text();
  expect(source).not.toMatch(/font-family|@font-face|<text\b|<image\b|<foreignObject\b/);
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/help');
    const logos = await page.getByRole('img', { name: 'KPASÓ' }).evaluateAll(async (elements) => Promise.all(elements.map(async (element) => {
      const image = element as HTMLImageElement;
      await image.decode();
      const bounds = image.getBoundingClientRect();
      return { source: image.getAttribute('src'), naturalWidth: image.naturalWidth, ratio: bounds.width / bounds.height };
    })));
    expect(logos).toHaveLength(2);
    for (const logo of logos) {
      expect(logo.source).toBe('/brand/kpaso-wordmark.svg');
      expect(logo.naturalWidth).toBeGreaterThan(0);
      expect(logo.ratio).toBeCloseTo(376 / 108, 1);
    }
    const screenshotPath = testInfo.outputPath(`lettering-sin-fuentes-${width}.png`);
    await page.getByRole('img', { name: 'KPASÓ' }).first().screenshot({ path: screenshotPath });
    await testInfo.attach(`lettering-sin-fuentes-${width}.png`, { path: screenshotPath, contentType: 'image/png' });
  }
  const artwork = await page.evaluate((markup) => {
    const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
    const svg = document.importNode(parsed.documentElement, true) as unknown as SVGSVGElement;
    svg.style.cssText = 'position:fixed;left:-10000px;top:0;width:376px;height:108px';
    document.body.append(svg);
    const lettering = svg.querySelector('[data-slot="brand-lettering"]') as SVGGElement;
    const bounds = lettering.getBBox();
    const frame = svg.viewBox.baseVal;
    const result = { letters: [...svg.querySelectorAll('[data-letter]')].map((letter) => letter.getAttribute('data-letter')), left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height, width: frame.width, height: frame.height };
    svg.remove();
    return result;
  }, source);
  expect(artwork.letters).toEqual(['K', 'P', 'A', 'S', 'Ó']);
  expect(artwork.left).toBeGreaterThanOrEqual(8);
  expect(artwork.top).toBeGreaterThanOrEqual(8);
  expect(artwork.right).toBeLessThanOrEqual(artwork.width - 8);
  expect(artwork.bottom).toBeLessThanOrEqual(artwork.height - 8);
  const variantSources = await Promise.all(['kpaso-wordmark-black.svg', 'kpaso-wordmark-white.svg', 'kpaso-symbol.svg'].map(async (name) => {
    const variant = await page.request.get(`/brand/${name}`);
    expect(variant.ok()).toBe(true);
    return variant.text();
  }));
  const shapes = await page.evaluate(({ primary, variants }) => {
    const parse = (markup: string) => new DOMParser().parseFromString(markup, 'image/svg+xml');
    const paths = (root: Document | Element) => [...root.querySelectorAll('path')].map((path) => path.getAttribute('d'));
    const primaryDocument = parse(primary);
    return { primary: paths(primaryDocument), compact: paths(primaryDocument.querySelector('[data-letter="K"]')!), variants: variants.map((markup) => paths(parse(markup))) };
  }, { primary: source, variants: variantSources });
  expect(shapes.variants[0]).toEqual(shapes.primary);
  expect(shapes.variants[1]).toEqual(shapes.primary);
  expect(shapes.variants[2]).toEqual(shapes.compact);
});

test('muestra la capa de calor circular con conteos y captura visual', async ({ page, api }, testInfo) => {
  api.streamMode = 'connected';
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await openMap(page);
  await expect(page.getByRole('group', { name: 'Escala del área visible' })).toBeVisible();
  await expect(page.getByText('Gravedad estimada')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /avisos en .*zonas? visibles?/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /reintentar/i })).toHaveCount(0);
  await expect.poll(() => api.calls.some(({ path }) => path === '/api/v1/heatmap')).toBe(true);
  expect(consoleErrors).toEqual([]);
  await attachView(page, testInfo, 'mapa-con-heatmap-circular.png');
});

for (const width of [320, 768, 1024, 1440]) {
  test(`ordena el estado vacío y centra su icono en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.heatmap = [];
    api.events = [];
    await openMap(page);
    await expect(page.getByRole('status').filter({ hasText: 'Sin avisos para estos filtros.' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Escala del área visible' })).toHaveCount(0);
    const emptyHeading = page.getByRole('heading', { name: 'Sin avisos en las últimas 24 h.' });
    await expect(emptyHeading).toBeVisible();
    const emptyVisual = page.locator('[class*="emptyVisual"]');
    const emptyVisualBox = (await emptyVisual.boundingBox())!;
    const emptyIconBox = (await emptyVisual.locator('svg').boundingBox())!;
    expect(emptyIconBox.x + emptyIconBox.width / 2).toBeCloseTo(emptyVisualBox.x + emptyVisualBox.width / 2, 1);
    expect(emptyIconBox.y + emptyIconBox.height / 2).toBeCloseTo(emptyVisualBox.y + emptyVisualBox.height / 2, 1);
    const emptyHeadingBox = (await emptyHeading.boundingBox())!;
    expect(emptyHeadingBox.x).toBeGreaterThanOrEqual(emptyVisualBox.x + emptyVisualBox.width);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await attachView(page, testInfo, `estado-vacio-${width}px.png`);
  });
}

test('aplica localidad, categoría y período al heatmap y mantiene acciones disponibles', async ({ page, api }, testInfo) => {
  await openMap(page);
  const locality = page.getByRole('combobox', { name: 'Localidad' });
  await expect(locality).toBeEnabled();
  await locality.selectOption({ label: 'Santo Tomé' });
  await chooseTopic(page, 'Tránsito', 'traffic');
  await page.getByRole('group', { name: 'Período' }).getByText('72 h', { exact: true }).click();

  await expect.poll(() => {
    const call = api.calls.filter(({ path }) => path === '/api/v1/heatmap').at(-1);
    return [call?.query.get('localityId'), call?.query.get('category'), call?.query.get('hours')].join('|');
  }).toBe('06eab4ce-bb7b-473b-9d4e-3f2d9634b111|traffic|72');
  await expect(page.getByRole('radio', { name: 'Últimas 72 h' })).toBeChecked();
  await attachView(page, testInfo, 'filtros-y-periodo-activo.png');
});

test('navega los temas con las flechas del teclado', async ({ page }) => {
  await openMap(page);
  const allCategories = page.getByRole('radio', { name: 'Mostrar todas las categorías' });
  const services = page.getByRole('radio', { name: 'Filtrar por Servicios públicos' });
  await allCategories.focus();
  await allCategories.press('ArrowRight');
  await expect(services).toBeChecked();
});

test('recupera el catálogo de localidades sin bloquear el mapa', async ({ page, api }) => {
  api.enqueue('GET', '/api/v1/localities',
    { status: 503, body: { error: { code: 'TEMPORARILY_UNAVAILABLE' } }, headers: { 'retry-after': '5' } });
  await page.clock.install({ time: new Date() });
  await openMap(page);
  await expect(page.getByRole('navigation', { name: 'Navegación principal' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('Localidades no disponibles.')).toHaveCount(0);
  await expect(page.getByText(/Sin conexión en tiempo real/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /reintentar/i })).toHaveCount(0);
  const category = page.getByRole('radio', { name: 'Filtrar por Tránsito' });
  await expect(category).toBeEnabled();
  await chooseTopic(page, 'Tránsito', 'traffic');
  await expect(category).toBeChecked();

  await page.clock.fastForward(5_000);
  await expect(page.getByRole('combobox', { name: 'Localidad' }).getByRole('option', { name: 'Todas', exact: true })).toHaveCount(1);
  await expect(page.getByRole('combobox', { name: 'Localidad' })).toBeEnabled();
  await expect.poll(() => api.calls.filter(({ path }) => path === '/api/v1/localities').length).toBeGreaterThan(1);
  await expect(page.getByRole('navigation', { name: 'Navegación principal' })).toBeVisible();
});

for (const width of [320, 768, 1024, 1440]) {
  test(`bloquea toda la página con 503 y se recupera a ${width}px`, async ({ page, api }, testInfo) => {
    api.enqueue('GET', '/api/v1/events',
      { status: 503, body: { error: { code: 'TEMPORARILY_UNAVAILABLE' } }, headers: { 'retry-after': '5' } });
    await page.setViewportSize({ width, height: 900 });
    await page.clock.install({ time: new Date() });
    await page.goto('/map');

    const outage = page.getByRole('alert');
    await expect(outage).toContainText('Error');
    await expect(outage).not.toContainText('Error 503');
    await expect(outage).toContainText('No podemos cargar los avisos ahora');
    await expect(outage.locator('svg.lucide-map-pin-off')).toBeVisible();
    await expect(page.locator('#top')).toHaveAttribute('inert', '');
    await expect(page.locator('#top')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Cómo funciona' })).toBeVisible();
    await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Privacidad' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width >= 768) {
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= document.documentElement.clientHeight)).toBe(true);
    }
    await attachView(page, testInfo, `indisponibilidad-${width}px.png`);

    await page.clock.fastForward(5_000);
    await expect(page.getByRole('heading', { name: '¿Qué pasa cerca?' })).toBeVisible();
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

for (const width of [320, 644, 683, 768, 1024, 1440]) {
  test(`el mapa y sus filtros caben en ${width} px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await openMap(page);
    await expect.poll(() => api.calls.some(({ path }) => path === '/api/v1/heatmap')).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const mapSize = await page.locator('.maplibregl-canvas').evaluate((canvas) => ({
      width: canvas.clientWidth,
      height: canvas.clientHeight,
    }));
    expect(mapSize.width).toBeGreaterThan(0);
    expect(mapSize.height).toBeGreaterThan(0);
    const topics = width <= 640
      ? page.getByRole('combobox', { name: 'Tipo de aviso', exact: true })
      : page.getByRole('radiogroup', { name: 'Tipo de aviso' });
    await expect(topics).toBeVisible();
    await expect.poll(() => topics.evaluate((element) => {
      const style = getComputedStyle(element);
      return ['auto', 'scroll'].includes(style.overflowX) || ['auto', 'scroll'].includes(style.overflowY);
    })).toBe(false);
    await expect.poll(() => topics.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(page.getByRole('button', { name: 'Limpiar filtros' })).toHaveCount(0);
    await expect.poll(() => page.evaluate(async () => (await document.fonts.load('400 16px "Manrope Variable"', 'KPASÓ Santa Fe')).length)).toBeGreaterThan(0);
    const map = page.locator('.maplibregl-canvas');
    const heading = page.getByRole('heading', { name: '¿Qué pasa cerca?' });
    const mapOffset = async () => (await map.boundingBox())!.y - (await heading.boundingBox())!.y;
    const initialOffset = await mapOffset();
    const period24 = page.getByRole('radio', { name: 'Últimas 24 h' });
    const period72 = page.getByRole('radio', { name: 'Últimas 72 h' });
    await period24.focus();
    await period24.press('ArrowRight');
    await expect(period72).toBeChecked();
    await expect(period72.locator('xpath=..')).toHaveCSS('color', 'rgb(49, 91, 255)');
    await expect(page.getByRole('button', { name: 'Limpiar filtros' })).toHaveCount(0);
    await chooseTopic(page, 'Tránsito', 'traffic');
    await expect(period72).toBeChecked();
    await expect(page.getByRole('button', { name: 'Limpiar filtros' })).toHaveCount(0);
    await expect.poll(() => api.calls.some(({ path, query }) => path === '/api/v1/heatmap' && query.get('hours') === '72' && query.get('category') === 'traffic')).toBe(true);
    expect(await mapOffset()).toBe(initialOffset);
    await chooseTopic(page, 'Todas', '');
    await expect(period72).toBeChecked();
    await expect(page.getByRole('button', { name: 'Limpiar filtros' })).toHaveCount(0);
    expect(await mapOffset()).toBe(initialOffset);
    await attachView(page, testInfo, `mapa-${width}px.png`);
  });
}
