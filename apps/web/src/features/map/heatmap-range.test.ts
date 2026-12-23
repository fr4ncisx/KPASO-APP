import { expect, it } from 'vitest';
import { heatmapRadius, heatmapRangeMeters } from './heatmap-scale.ts';

it('keeps a geographic range and enlarges the same zone on screen when zooming in', () => {
  expect(heatmapRangeMeters(250)).toBe(180);
  expect(heatmapRangeMeters(500)).toBe(600);
  expect(heatmapRadius(15, 250)).toBeCloseTo(heatmapRadius(14, 250) * 2);
  expect(heatmapRadius(16, 250)).toBeGreaterThan(heatmapRadius(15, 250));
});
