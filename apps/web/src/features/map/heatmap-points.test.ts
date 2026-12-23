import { expect, it } from 'vitest';
import { heatmapPoints } from './heatmap-points.ts';

it('renders only the center of a public approximate cell and its count', () => {
  const result = heatmapPoints([{ count: 3, cell: { type: 'Polygon', coordinates: [[[-60.72, -31.64], [-60.718, -31.64], [-60.718, -31.638], [-60.72, -31.638], [-60.72, -31.64]]] } }]);
  expect(result.features).toHaveLength(1);
  expect(result.features[0]!.geometry.type).toBe('Point');
  expect(result.features[0]!.geometry.coordinates[0]).toBeCloseTo(-60.719);
  expect(result.features[0]!.geometry.coordinates[1]).toBeCloseTo(-31.639);
  expect(result.features[0]!.properties).toMatchObject({ count: 3, severity: 'unknown', color: '#64748B' });
  expect(heatmapPoints([]).features).toEqual([]);
});
