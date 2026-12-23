import { expect, it } from 'vitest';
import { heatmapRadius } from './heatmap-scale.ts';
import { normalizeSeverity, severityColors, severityLevels, severityRank } from '../events/severity.ts';

it('uses discrete severity colors and treats absent or invalid levels as undetermined', () => {
  expect(new Set(Object.values(severityColors)).size).toBe(5);
  expect(normalizeSeverity('safe')).toBe('unknown');
  expect(normalizeSeverity(undefined)).toBe('unknown');
  expect(severityLevels.map(severityRank)).toEqual([0,1,2,3,4]);
});

it('keeps geographic influence positive across supported zoom levels', () => {
  for (const zoom of [0,8,12.5,18,22]) expect(heatmapRadius(zoom,250)).toBeGreaterThan(0);
});
