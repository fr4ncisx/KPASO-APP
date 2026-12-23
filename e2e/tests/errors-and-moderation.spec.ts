import { expect, test } from '../fixtures/api.ts';

const moderatorOrigin = 'http://moderation.localhost:5176';

test('muestra Inundaciones y separa el origen de las señales en moderación', async ({ page, api }, testInfo) => {
  api.moderatorRole = 'moderator';
  api.reports[0]!.category = 'flooding';
  api.reports[0]!.title = 'Agua acumulada en la calle';
  api.reports[0]!.priority = 'urgent';
  api.reports[0]!.localSignals = ['personal_data'];
  api.reports[0]!.geminiSignals = ['threat'];
  await page.goto(moderatorOrigin);
  await expect(page.getByText('Inundaciones · Santa Fe')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Agua acumulada en la calle' })).toBeVisible();
  await expect(page.getByText('Revisar primero')).toBeVisible();
  await expect(page.getByText('Señal local')).toBeVisible();
  await expect(page.getByText('Señal de Gemini')).toBeVisible();
  await expect(page.getByText('Reportes de la comunidad')).toBeVisible();
  await expect(page.getByText('Posibles datos personales')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.getByText('Posible amenaza')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.getByText('Duplicado · 1 / Información engañosa · 1')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await attachView(page, testInfo, 'moderacion-origenes-de-senales.png');
});

async function attachView(page: import('@playwright/test').Page, testInfo: import('@playwright/test').TestInfo, name: string) {
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
    contentType: 'image/png',
  });
}

const errorPages = [
  { path: '/errors/400', title: 'No pudimos completar la solicitud', icon: 'circle-alert' },
  { path: '/errors/401', title: 'Este acceso es privado', icon: 'lock-keyhole' },
  { path: '/errors/404', title: 'No encontramos esta página', icon: 'search-x' },
  { path: '/errors/500', title: 'Algo salió mal', icon: 'server-crash' },
  { path: '/errors/503', title: 'Los avisos no están disponibles', icon: 'map-pin-off' },
  { path: '/ruta-inexistente', title: 'No encontramos esta página', icon: 'search-x' },
];

for (const { path, title, icon } of errorPages) {
  for (const width of [320, 683, 768, 1024, 1440]) {
    test(`presenta el error ${path} sin desbordamiento a ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: title }).locator('xpath=../..')).toHaveCSS('border-radius', '16px');
      await expect(page.getByRole('banner', { name: 'Encabezado de KPASÓ' })).toBeVisible();
      await expect(page.getByRole('contentinfo')).toBeVisible();
      await expect(page.getByRole('img', { name: 'KPASÓ' }).first()).toBeVisible();
      await expect(page.locator(`[data-slot="error-symbol"] svg.lucide-${icon}`)).toBeVisible();
      const signalArt = page.locator('[data-slot="error-signal-art"][data-status]');
      await expect(signalArt).toBeVisible();
      await expect(signalArt).toHaveCSS('background-color', 'rgb(237, 241, 250)');
      await expect(page.getByRole('link', { name: 'Volver al mapa' })).toHaveAttribute('href', '/map');
      await expect(page.getByRole('button', { name: /reintentar/i })).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      if (path === '/errors/401') {
        await expect(page.getByRole('link', { name: 'Acceso de moderación' })).toHaveAttribute('href', `${moderatorOrigin}/`);
      }
      await attachView(page, testInfo, `error-${path.replaceAll('/', '-')}-${width}px.png`);
    });
  }
}

test('no sirve el panel desde el host público y lo mantiene en el subdominio', async ({ page, api }) => {
  await page.goto('/moderation');
  await expect(page.getByRole('heading', { name: 'No encontramos esta página' })).toBeVisible();
  expect(api.calls.some(({ path }) => path === '/api/v1/admin/auth/session')).toBe(false);

  await page.goto(moderatorOrigin);
  await expect(page.getByRole('heading', { name: 'Acceso restringido' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'KPASÓ' }).first()).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Volver al mapa' })).toHaveAttribute('href', 'http://127.0.0.1:5176/map');
  expect(api.calls.some(({ path }) => path === '/api/v1/admin/auth/session')).toBe(true);
  expect(api.calls.some(({ path }) => path === '/api/v1/admin/queue')).toBe(false);
});

test('protege la cola de moderación ante sesión ausente', async ({ page, api }, testInfo) => {
  await page.goto(moderatorOrigin);
  await expect(page.getByRole('heading', { name: 'Acceso restringido' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Iniciar sesión con Google' })).toHaveAttribute('href', '/api/v1/admin/auth/login');
  await expect(page.getByRole('link', { name: 'Volver al mapa' })).toHaveAttribute('href', 'http://127.0.0.1:5176/map');
  expect(api.calls.some(({ path }) => path === '/api/v1/admin/auth/session')).toBe(true);
  expect(api.calls.some(({ path }) => path === '/api/v1/admin/queue')).toBe(false);
  await attachView(page, testInfo, 'moderacion-sin-sesion.png');
});

test('permite a moderación revisar, ocultar y restaurar un aviso con motivo', async ({ page, api }, testInfo) => {
  api.moderatorRole = 'moderator';
  await page.goto(moderatorOrigin);
  await expect(page.getByRole('heading', { name: 'Revisión de avisos' })).toBeVisible();
  await expect(page.getByText('Servicios públicos · Santa Fe')).toBeVisible();
  await expect(page.getByText('No hay avisos para revisar')).toHaveCount(0);
  await page.getByRole('button', { name: 'Ocultar aviso' }).click();
  const hideDialog = page.getByRole('dialog', { name: 'Ocultar aviso' });
  await expect(hideDialog).toBeVisible();
  await expect(hideDialog).toHaveCSS('border-top-width', '1px');
  await expect(hideDialog).toHaveCSS('border-radius', '16px');
  await expect(hideDialog.getByRole('button', { name: /Confirmar ocultamiento/ })).toHaveCSS('border-radius', '10px');
  await expect(hideDialog.getByRole('button', { name: /Confirmar ocultamiento/ })).toBeDisabled();
  await hideDialog.getByLabel('Motivo').selectOption('duplicate');
  await hideDialog.getByRole('button', { name: /Confirmar ocultamiento/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Aviso oculto.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restaurar aviso' })).toBeVisible();

  await page.getByRole('button', { name: 'Restaurar aviso' }).click();
  const restoreDialog = page.getByRole('dialog', { name: 'Restaurar aviso' });
  await restoreDialog.getByLabel('Motivo').selectOption('new_evidence');
  await restoreDialog.getByRole('button', { name: /Confirmar restauración/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Aviso restaurado.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ocultar aviso' })).toBeVisible();

  const actions = api.calls.filter(({ method, path }) => method === 'POST' && path.endsWith('/moderation'));
  expect(actions.map(({ body }) => body)).toEqual([
    { action: 'hide', reasonCode: 'duplicate' },
    { action: 'restore', reasonCode: 'new_evidence' },
  ]);
  await attachView(page, testInfo, 'moderacion-aviso-restaurado.png');
});

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`la cola de moderación mantiene su jerarquía en ${width}px`, async ({ page, api }, testInfo) => {
    api.moderatorRole = 'moderator';
    api.reports[0]!.priority = 'urgent';
    api.reports[0]!.localSignals = ['personal_data'];
    api.reports[0]!.geminiSignals = ['threat'];
    await page.setViewportSize({ width, height: 900 });
    await page.goto(moderatorOrigin);
    await expect(page.getByRole('heading', { name: 'Revisión de avisos' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'KPASÓ' }).first()).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ocultar aviso' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Actualizar cola' })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await attachView(page, testInfo, `moderacion-cola-${width}px.png`);
  });
}

test('la cuenta admin accede a la misma cola y no requiere privilegios de navegador adicionales', async ({ page, api }) => {
  api.moderatorRole = 'admin';
  await page.goto(moderatorOrigin);
  await expect(page.getByRole('heading', { name: 'Revisión de avisos' })).toBeVisible();
  await expect(page.getByText('Administración', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ocultar aviso' })).toBeVisible();
});

test('no muestra datos privados cuando la sesión expira durante una acción', async ({ page, api }) => {
  api.moderatorRole = 'moderator';
  await page.goto(moderatorOrigin);
  await expect(page.getByRole('button', { name: 'Ocultar aviso' })).toBeVisible();
  const eventId = api.reports[0]!.eventId;
  api.enqueue('POST', `/api/v1/admin/events/${eventId}/moderation`, {
    status: 401,
    body: { error: { code: 'UNAUTHENTICATED' } },
  });
  await page.getByRole('button', { name: 'Ocultar aviso' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ocultar aviso' });
  await dialog.getByLabel('Motivo').selectOption('duplicate');
  await dialog.getByRole('button', { name: /Confirmar ocultamiento/ }).click();
  await expect(page.getByRole('heading', { name: 'Acceso restringido' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Corte de luz en la zona' })).toHaveCount(0);
});

test('el panel explica un fallo del servicio y no invita a un reintento manual', async ({ page, api }) => {
  api.moderatorRole = 'moderator';
  api.enqueue('GET', '/api/v1/admin/queue', {
    status: 503,
    body: { error: { code: 'TEMPORARILY_UNAVAILABLE' } },
    headers: { 'retry-after': '3600' },
  });
  await page.goto(moderatorOrigin);
  await expect(page.getByRole('heading', { name: 'No se pudo abrir la revisión' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'No pudimos cargar la cola de revisión.' })).toBeVisible();
  await expect(page.getByRole('button', { name: /reintentar/i })).toHaveCount(0);
});

test('el pie conecta información pública sin exponer moderación ni inventar equipo', async ({ page, api }, testInfo) => {
  await page.goto('/map');
  await expect.poll(() => api.calls.some(({ path }) => path === '/api/v1/localities')).toBe(true);
  await expect(page.getByRole('navigation', { name: 'Navegación principal' })).toBeVisible();
  const footerNavigation = page.getByRole('navigation', { name: 'Navegación del pie' });

  await expect(footerNavigation.getByRole('link', { name: 'Privacidad' })).toHaveAttribute('href', '/privacy');
  await expect(footerNavigation.getByRole('link', { name: 'Normas de uso' })).toHaveAttribute('href', '/terms');
  await expect(footerNavigation.getByRole('link', { name: 'Cómo funciona' })).toHaveAttribute('href', '/help');
  await expect(footerNavigation.getByRole('link')).toHaveCount(3);
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Acceso de moderación' })).toHaveCount(0);
  await expect(page.getByText('Equipo', { exact: true })).toHaveCount(0);

  for (const [label, path, title] of [
    ['Privacidad', '/privacy', 'Privacidad'],
    ['Normas de uso', '/terms', 'Normas de uso'],
    ['Cómo funciona', '/help', 'Cómo funciona KPASÓ'],
  ] as const) {
    await footerNavigation.getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    if (path === '/privacy') {
      await expect(page.getByText(/Gemini revisa las normas y estima la gravedad usando solo el título/)).toBeVisible();
      await expect(page.getByText(/55 días/)).toBeVisible();
    }
    await expect(page.getByRole('navigation', { name: 'Navegación del pie' })).toBeVisible();
    await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Acceso de moderación' })).toHaveCount(0);
    await testInfo.attach(`footer-${path.slice(1)}.png`, {
      body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
      contentType: 'image/png',
    });
  }
});

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`las páginas informativas y su footer caben en ${width} px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    for (const [label, path, title] of [
      ['privacidad', '/privacy', 'Privacidad'],
      ['normas', '/terms', 'Normas de uso'],
      ['ayuda', '/help', 'Cómo funciona KPASÓ'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(page.getByRole('img', { name: 'KPASÓ' })).toHaveCount(2);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await testInfo.attach(`${label}-footer-${width}px.png`, {
        body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
        contentType: 'image/png',
      });
    }
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`anima la navegación a ayuda y el regreso respetando ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/map');
    await expect(page.getByRole('heading', { name: '¿Qué pasa cerca?' })).toBeVisible();
    await page.evaluate(() => { document.documentElement.dataset.navigationIdentity = 'same-document'; });
    await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Cómo funciona' }).click();
    await expect(page.getByRole('heading', { name: 'Cómo funciona KPASÓ' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset.navigationIdentity)).toBe('same-document');
    await expect(page.locator('[data-slot=page-transition]')).toHaveCSS('opacity', '1');
    await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Mapa' }).click();
    await expect(page.getByRole('heading', { name: '¿Qué pasa cerca?' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset.navigationIdentity)).toBe('same-document');
    await expect(page.locator('[data-slot=page-transition]')).toHaveCSS('opacity', '1');
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Cómo funciona KPASÓ' })).toBeVisible();
  });
}
