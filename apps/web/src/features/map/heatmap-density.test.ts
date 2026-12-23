import { expect, it } from 'vitest';
import { heatmapRadius, heatmapRangeMeters } from './heatmap-scale.ts';
import { heatmapPoints } from './heatmap-points.ts';

it('uses broader geographic zones for coarser public groups', () => {
  expect(heatmapRangeMeters(8000)).toBeGreaterThan(heatmapRangeMeters(500));
  expect(heatmapRadius(15, 250)).toBeGreaterThan(heatmapRadius(14, 250));
});

it('keeps the severity color independent from count and overlapping concentration', () => {
  const cell = { type: 'Polygon' as const, coordinates: [[[-60.7,-31.6],[-60.69,-31.6],[-60.69,-31.59],[-60.7,-31.59],[-60.7,-31.6]]] };
  const features = heatmapPoints([{ cell, count: 1, severity: 'critical' }, { cell, count: 1000, severity: 'critical' }, { cell, count: 1000, severity: 'informational' }]).features;
  expect(features[0]!.properties.color).toBe(features[1]!.properties.color);
  expect(features[0]!.properties.color).not.toBe(features[2]!.properties.color);
  expect(features.map((feature) => feature.properties.count)).toEqual([1,1000,1000]);
});
