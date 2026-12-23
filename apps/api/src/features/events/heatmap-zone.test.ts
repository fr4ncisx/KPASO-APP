import { describe, expect, it } from 'vitest';
import { parseZone, heatmapResolution } from './heatmap-zone.ts';

describe('public heatmap zones', () => {
  it('accepts only bounded public grid identifiers at 250m or coarser', () => {
    expect(parseZone('500:1000:13000')).toEqual({ size: 500, x: 1000, y: 13000 });
    for (const input of ['125:1:1', '750:1:1', '250:1.5:1', '250:9999999999:1', 'invalid']) expect(parseZone(input)).toBeNull();
  });
  it('retains fine precision without zoom and coarsens wide views without losing cells', () => {
    expect(heatmapResolution(undefined, 1000, 1000)).toBe(250);
    expect(heatmapResolution(8, 1000, 1000)).toBeGreaterThan(250);
    const size = heatmapResolution(20, 100000, 100000);
    expect((Math.ceil(100000 / size) + 2) ** 2).toBeLessThanOrEqual(5000);
  });

  it('preserves seeded zone membership identifiers and rejects appended control data', () => {
    let seed = 20261202;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    for (let i = 0; i < 500; i++) {
      const size = 250 * 2 ** (next() % 13);
      const x = next() % 2_000_001 - 1_000_000;
      const y = next() % 2_000_001 - 1_000_000;
      const zone = `${size}:${x}:${y}`;
      expect(parseZone(zone), zone).toEqual({ size, x, y });
      for (const suffix of [':0', '\n', '\u0000', '?extra=1']) expect(parseZone(zone + suffix), zone + JSON.stringify(suffix)).toBeNull();
    }
  });

  it('bounds seeded viewports without refining the grid when the viewport grows', () => {
    let seed = 20261203;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    for (let i = 0; i < 500; i++) {
      const width = 1 + Math.floor(next() * 200_000), height = 1 + Math.floor(next() * 200_000), zoom = next() * 22;
      const size = heatmapResolution(zoom, width, height);
      expect((Math.ceil(width / size) + 2) * (Math.ceil(height / size) + 2)).toBeLessThanOrEqual(5000);
      expect(heatmapResolution(zoom, width * 2, height * 2)).toBeGreaterThanOrEqual(size);
      expect(parseZone(`${size}:0:0`)).not.toBeNull();
    }
  });
});
