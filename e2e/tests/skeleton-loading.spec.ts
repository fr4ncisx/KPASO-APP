import { eventFixture, expect, test } from '../fixtures/api.ts';

const moderatorOrigin = 'http://moderation.localhost:5176';

async function delayApiRead(page: import('@playwright/test').Page, endpoint: string) {
  await page.addInitScript(({ path, delayMs }) => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const inputUrl = input instanceof Request ? input.url : String(input);
      const pathname = new URL(inputUrl, window.location.href).pathname;
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method === 'GET' && pathname === path) await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      return nativeFetch(input, init);
    };
  }, { path: endpoint, delayMs: 900 });
}

async function attachSkeleton(page: import('@playwright/test').Page, testInfo: import('@playwright/test').TestInfo, name: string) {
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`reserva el espacio del feed mientras llega la primera página en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.streamMode = 'connected';
    await delayApiRead(page, '/api/v1/events');
    await page.goto('/map', { waitUntil: 'domcontentloaded' });

    const recent = page.getByRole('complementary', { name: 'Avisos recientes' });
    const placeholders = recent.locator('[data-slot="event-skeleton"]');
    await expect(placeholders).toHaveCount(3);
    await attachSkeleton(page, testInfo, `feed-compacto-skeleton-${width}.png`);
    await expect(recent.getByRole('article')).toHaveCount(3);
    await expect(placeholders).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await recent.getByRole('button', { name: 'Ver todos los avisos' }).click();
    const fullPagePlaceholders = page.locator('[data-slot="event-skeleton"]');
    await expect(fullPagePlaceholders).toHaveCount(3);
    await attachSkeleton(page, testInfo, `lista-completa-skeleton-${width}.png`);
    await expect(page.getByRole('article')).toHaveCount(3);
    await expect(fullPagePlaceholders).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`muestra un skeleton no sensible durante la verificación de acceso en ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await delayApiRead(page, '/api/v1/admin/auth/session');
    await page.goto(moderatorOrigin, { waitUntil: 'domcontentloaded' });

    const accessSkeleton = page.locator('[data-slot="moderation-access-skeleton"]');
    await expect(accessSkeleton).toBeVisible();
    await expect(accessSkeleton).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('status')).toHaveText('Verificando acceso…');
    await expect(page.locator('[data-slot="moderation-skeleton-card"]')).toHaveCount(0);
    await attachSkeleton(page, testInfo, `moderacion-acceso-skeleton-${width}.png`);

    await expect(page.getByRole('heading', { name: 'Acceso restringido' })).toBeVisible();
    await expect(accessSkeleton).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`muestra skeletons de moderación solo después de validar el rol en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.moderatorRole = 'moderator';
    await delayApiRead(page, '/api/v1/admin/queue');
    await page.goto(moderatorOrigin, { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Revisión de avisos' })).toBeVisible();
    const placeholders = page.locator('[data-slot="moderation-skeleton-card"]');
    await expect(placeholders).toHaveCount(3);
    const overflowingSkeletons = await placeholders.evaluateAll(cards => cards.flatMap(card => {
      const bounds = card.getBoundingClientRect();
      return Array.from(card.querySelectorAll('*')).flatMap(element => {
        const child = element.getBoundingClientRect();
        return child.width > 0 && (child.left < bounds.left - 1 || child.right > bounds.right + 1)
          ? [{ element: element.tagName, className: (element as HTMLElement).className, left: child.left, right: child.right, cardLeft: bounds.left, cardRight: bounds.right }]
          : [];
      });
    }));
    expect(overflowingSkeletons).toEqual([]);
    expect(api.calls.some(({ path }) => path === '/api/v1/admin/auth/session')).toBe(true);
    await attachSkeleton(page, testInfo, `moderacion-skeleton-${width}.png`);
    await expect(page.getByRole('heading', { name: api.reports[0]!.title })).toBeVisible();
    await expect(placeholders).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`limita el skeleton de zona a los avisos y conserva el contexto en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.streamMode = 'connected';
    api.events = [eventFixture(0, { title: 'Corte de luz en la zona' })];
    api.heatmap = [{ cell: api.events[0]!.cell, count: 20, categories: { public_services: 20 } }];
    await delayApiRead(page, '/api/v1/events');
    await page.goto('/map', { waitUntil: 'domcontentloaded' });

    const marker = page.getByRole('button', { name: /20 avisos en esta zona/ });
    await expect(marker).toBeVisible({ timeout: 15000 });
    await marker.click();
    const popup = page.getByRole('dialog', { name: 'Avisos de esta zona' });
    const placeholders = popup.locator('[data-slot="zone-skeleton"]');
    await expect(placeholders).toHaveCount(3);
    await expect(popup.getByRole('heading', { name: '20 avisos' })).toBeVisible();
    await expect(popup.getByRole('list', { name: 'Avisos por categoría' })).toBeVisible();
    await attachSkeleton(page, testInfo, `popup-zona-skeleton-${width}.png`);
    await expect(popup.getByRole('heading', { name: 'Corte de luz en la zona' })).toBeVisible();
    await expect(placeholders).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
