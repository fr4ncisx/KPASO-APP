import { expect, test } from '../fixtures/api.ts';

for (const width of [320, 683, 768, 1024, 1440]) {
  test(`revisa lectura, estados y contraste en ${width}px`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    api.events[0]!.title = 'Corte de luz en varias cuadras: precaución al circular por la zona afectada';
    api.moderatorRole = 'moderator';
    api.reports[0]!.localSignals = ['personal_data'];
    api.reports[0]!.geminiSignals = ['threat'];
    for (const path of ['/', '/map', '/events', '/publish', '/privacy', '/terms', '/help', '/errors/400', '/errors/401', '/errors/404', '/errors/500', '/errors/503', 'http://moderation.localhost:5176/']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      if (path === '/events') {
        await expect(page.getByText('Vigencia:', { exact: true })).toBeVisible();
        await expect(page.getByRole('article').first()).toBeVisible();
      }
      if (path === '/publish') {
        await expect(page.getByText('Contá qué pasó y marcá dónde ocurrió.')).toBeVisible();
        await expect(page.locator('form').getByText('Antes de publicarse, la IA revisa el título y estima la gravedad. No verifica el hecho.')).toBeVisible();
      }
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      const failures = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d')!;
        function rgba(color: string) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        }
        function luminance(color: number[]) {
          const linear = color.slice(0, 3).map((channel) => channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
          return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
        }
        const issues: string[] = [];
        for (const element of document.querySelectorAll<HTMLElement>('h1, h2, h3, p, label, button, a, input, select')) {
          const style = getComputedStyle(element);
          if (!element.getClientRects().length || element.closest('[aria-hidden="true"], [disabled], [aria-disabled="true"]') || style.visibility === 'hidden' || Number(style.opacity) === 0 || style.clipPath !== 'none') continue;
          if (!element.textContent?.trim() && !(element instanceof HTMLInputElement && element.placeholder)) continue;
          const background = [255, 255, 255];
          const ancestors: Element[] = [];
          for (let current: Element | null = element; current; current = current.parentElement) ancestors.unshift(current);
          for (const ancestor of ancestors) {
            const color = rgba(getComputedStyle(ancestor).backgroundColor);
            const alpha = color[3]! / 255;
            for (let channel = 0; channel < 3; channel++) background[channel] = color[channel]! * alpha + background[channel]! * (1 - alpha);
          }
          const placeholder = element instanceof HTMLInputElement && !element.value && element.placeholder;
          const foreground = rgba(placeholder ? getComputedStyle(element, '::placeholder').color : style.color);
          const alpha = foreground[3]! / 255;
          const blended = foreground.slice(0, 3).map((channel, index) => channel * alpha + background[index]! * (1 - alpha));
          const a = luminance(blended), b = luminance(background);
          const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
          if (contrast + 0.01 < (large ? 3 : 4.5)) issues.push(`${element.tagName}: ${element.textContent?.trim().slice(0, 45)} (${contrast.toFixed(2)})`);
        }
        return issues;
      });
      expect(failures, path).toEqual([]);
      await testInfo.attach(`semantics-${path.replaceAll('/', '-') || 'map'}-${width}.txt`, { body: Buffer.from(await page.locator('body').ariaSnapshot()), contentType: 'text/plain' });
      await testInfo.attach(`${path.replaceAll('/', '-') || 'map'}-${width}.png`, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
    }
    api.events = [];
    await page.goto('/events');
    await expect(page.getByRole('heading', { name: 'Sin avisos en las últimas 24 h.' })).toBeVisible();
    await testInfo.attach(`empty-${width}.png`, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
  });
}

test('conserva lectura y controles al ampliar el contenido al 200 por ciento', async ({ page, api }, testInfo) => {
  api.moderatorRole = 'moderator';
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const path of ['/', '/map', '/events', '/publish', '/privacy', '/help', '/errors/404', 'http://moderation.localhost:5176/']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (path === '/map') {
      await expect.poll(() => page.getByRole('radiogroup', { name: 'Tipo de aviso' }).getByRole('radio').evaluateAll((inputs) => {
        const bounds = inputs.map((input) => input.parentElement!.getBoundingClientRect());
        return bounds.flatMap((a, index) => bounds.slice(index + 1).filter((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1).map(() => index));
      })).toEqual([]);
    }
    await testInfo.attach(`css-zoom-200-${path.replaceAll('/', '-') || 'map'}.png`, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
  }
});
