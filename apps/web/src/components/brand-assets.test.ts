import { readdirSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { expect, it } from 'vitest';

it('ships only WebP raster assets and SVG graphics in application asset directories', () => {
  const imageExtension = /\.(?:png|jpe?g|gif|webp|svg|avif|ico)$/i;
  for (const directory of [new URL('../../public/', import.meta.url), new URL('../', import.meta.url)]) {
    const files = readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((name) => imageExtension.test(name));
    for (const name of files) {
      expect(['.svg', '.webp'], name).toContain(extname(name).toLowerCase());
      const bytes = readFileSync(new URL(name.replaceAll('\\', '/'), directory));
      if (name.endsWith('.webp')) {
        expect(bytes.toString('ascii', 0, 4), name).toBe('RIFF');
        expect(bytes.toString('ascii', 8, 12), name).toBe('WEBP');
      } else {
        expect(bytes.toString('utf8'), name).toContain('<svg');
        expect(bytes.toString('utf8'), name).not.toMatch(/<image\b|data:image\//);
      }
    }
  }
});

it('uses a vector favicon and vector-only brand assets without embedded raster images', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  expect(html).toContain('type="image/svg+xml" sizes="any" href="/brand/kpaso-symbol.svg"');
  expect(html).not.toMatch(/image\/png|favicon\.png/);
  for (const name of readdirSync(new URL('../../public/brand/', import.meta.url))) {
    expect(name).toMatch(/\.svg$/);
    const svg = readFileSync(new URL(`../../public/brand/${name}`, import.meta.url), 'utf8');
    expect(svg, name).toContain('viewBox=');
    expect(svg, name).not.toMatch(/<image\b|data:image\//);
  }
});
