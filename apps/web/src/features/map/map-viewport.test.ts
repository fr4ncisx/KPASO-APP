import { expect, it } from 'vitest';
import { MercatorCoordinate } from 'maplibre-gl';
import { sameViewport, viewportForCamera, viewportFromBounds } from './map-viewport.ts';

it('predicts the full camera viewport rather than only the selected locality frame', () => {
  const result = viewportForCamera({ center: [0, 0], zoom: 10 }, 1024, 512, MercatorCoordinate);
  const [west, south, east, north] = result.bbox.split(',').map(Number);
  expect(west).toBeCloseTo(-0.3515625, 8);
  expect(east).toBeCloseTo(0.3515625, 8);
  expect(south).toBeCloseTo(-north!, 8);
  expect(result.zoom).toBe(10);
});

it('reuses arrival bounds despite floating point drift but detects actual viewport changes', () => {
  const a = viewportFromBounds([-60.8, -31.7, -60.6, -31.5], 12.5);
  expect(sameViewport(a, viewportFromBounds([-60.8 + 1e-12, -31.7, -60.6, -31.5], 12.5))).toBe(true);
  expect(sameViewport(a, viewportFromBounds([-60.9, -31.7, -60.6, -31.5], 12.5))).toBe(false);
  expect(sameViewport(a, { ...a, zoom: 13 })).toBe(false);
  expect(viewportFromBounds([-200, -90, 200, 90], 0).bbox).toBe('-180,-85,180,85');
});
