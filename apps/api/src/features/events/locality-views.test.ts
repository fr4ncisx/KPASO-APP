import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { localityViews } from './locality-views.ts';

it('provides a distinct navigation frame around each documented settlement center', async () => {
  const centers = JSON.parse(await readFile(new URL('../../../../../database/fixtures/map-demo-localities.json', import.meta.url), 'utf8')) as {
    localities: { sourceCode: string; longitude: number; latitude: number }[];
  };
  expect(Object.keys(localityViews)).toHaveLength(9);
  for (const center of centers.localities) {
    const bounds = localityViews[center.sourceCode]!;
    expect(bounds.every(Number.isFinite)).toBe(true);
    expect(center.longitude).toBeGreaterThan(bounds[0]);
    expect(center.longitude).toBeLessThan(bounds[2]);
    expect(center.latitude).toBeGreaterThan(bounds[1]);
    expect(center.latitude).toBeLessThan(bounds[3]);
  }
  expect(new Set(Object.values(localityViews).map(String)).size).toBe(9);
});
