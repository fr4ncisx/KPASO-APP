import { eventFixture, expect, test } from '../fixtures/api.ts';

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`consulta equilibrada y calor sin discos opacos en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.streamMode = 'connected';
    api.events = Array.from({ length: 6 }, (_, index) => eventFixture(index, {
      title: `Aviso vecinal ${index + 1}: semáforo sin luz en la esquina`,
      description: 'Información completa que se conserva en la lista de avisos.',
    }));
    api.heatmap = [{ ...api.heatmap[0]!, count: 4 }];
    await page.goto('/map');
    const sidebar = page.getByRole('complementary', { name: 'Avisos recientes' });
    await expect(sidebar.getByRole('article')).toHaveCount(3);
    await expect(sidebar.getByText(api.events[0]!.description)).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Reportar aviso' })).toHaveCount(3);
    const marker = page.locator('[data-context-marker]').first();
    await expect(marker).toBeVisible({ timeout: 15000 });
    await expect(marker).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const geometry = await page.evaluate(() => {
      const aside = document.querySelector('aside')!.getBoundingClientRect();
      const map = document.querySelector('.maplibregl-map')!.getBoundingClientRect();
      const target = document.querySelector('[data-context-marker]')!.getBoundingClientRect();
      const svg = document.querySelector('[data-context-marker] svg')!.getBoundingClientRect();
      return { aside: { x: aside.x, y: aside.y, bottom: aside.bottom }, map: { x: map.x, y: map.y, bottom: map.bottom }, target: target.width, offset: Math.abs((target.x + target.width / 2) - (svg.x + svg.width / 2)), overflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(geometry.overflow).toBe(false);
    expect(geometry.target).toBeGreaterThanOrEqual(44);
    expect(geometry.offset).toBeLessThan(1);
    if (width < 1200) expect(geometry.aside.y).toBeGreaterThanOrEqual(geometry.map.bottom);
    else {
      expect(Math.abs(geometry.aside.y - geometry.map.y)).toBeLessThan(2);
      expect(geometry.aside.bottom - geometry.map.bottom).toBeLessThan(150);
      const options = await page.getByRole('radiogroup', { name: 'Tipo de aviso' }).getByRole('radio').evaluateAll(inputs => inputs.map(input => input.parentElement!.getBoundingClientRect().y));
      expect(options).toHaveLength(9);
      expect(new Set(options).size).toBe(2);
    }
    await testInfo.attach(`consulta-${width}.png`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await marker.hover();
    await expect(page.getByRole('dialog', { name: /Avisos/ })).toHaveCount(0);
    await sidebar.getByRole('button', { name: 'Ver todos los avisos' }).click();
    await expect(page.getByText(api.events[0]!.description).first()).toBeVisible();
  });
}
