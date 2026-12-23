import { expect, it } from 'vitest';
import { selectContextMarkers, zoneContext, zoneSeverityLabel, type ContextMarker } from './map-context.ts';

it('identifies a predominant topic without inventing one for mixed zones', () => {
  expect(zoneContext({ count: 10, categories: { traffic: 8, security: 2 } }).category).toBe('traffic');
  expect(zoneContext({ count: 10, categories: { traffic: 5, security: 5 } }).category).toBe('mixed');
  expect(zoneContext({ count: 10 }).category).toBe('mixed');
  expect(zoneContext({ count: 10, categories: { flooding: 8, weather: 2 } })).toEqual({ category: 'flooding', label: 'Inundaciones', icon: 'droplet' });
});

function marker(index: number, x: number, y: number, count = 100): ContextMarker {
  return { x, y, cell: { count, zone: `250:${index}:0`, cell: { type: 'Polygon', coordinates: [] } } };
}

it('prioritizes an isolated critical notice over a dense informational group', () => {
  const critical = marker(0, 150, 150, 1);
  critical.cell.severity = 'critical';
  const informational = marker(1, 151, 151, 500);
  informational.cell.severity = 'informational';
  expect(selectContextMarkers([informational, critical], { width: 400, height: 400, blocked: [] })[0]?.cell.zone).toBe(critical.cell.zone);
});

it('keeps a sparse, bounded set of references instead of one icon per cell', () => {
  const points = Array.from({ length: 200 }, (_, index) => marker(index, 60 + index % 20 * 45, 40 + Math.floor(index / 20) * 65, 200 - index));
  const selected = selectContextMarkers(points, { width: 1000, height: 720, blocked: [] });
  expect(selected.length).toBeLessThanOrEqual(8);
  expect(selected[0]!.cell.zone).toBe(points[0]!.cell.zone);
  for (const first of selected) for (const second of selected) if (first !== second) expect(Math.hypot(first.x - second.x, first.y - second.y)).toBeGreaterThanOrEqual(144);
  expect(selectContextMarkers(points, { width: 320, height: 480, blocked: [] }).length).toBeLessThanOrEqual(2);
});

it('keeps isolated notices and excludes clipped centers and controls', () => {
  const points = [marker(0, 120, 150, 5), marker(1, 10, 150), marker(2, 150, 30), marker(3, 250, 250)];
  const selected = selectContextMarkers(points, { width: 400, height: 400, blocked: [{ x: 100, y: 0, width: 100, height: 50 }] });
  expect(selected.map(({ cell }) => cell.zone)).toEqual(['250:3:0', '250:0:0']);
  expect(points).toHaveLength(4);
});

it('keeps deterministic references for single notices regardless of input ordering', () => {
  const points = Array.from({ length: 40 }, (_, index) => marker(index, 180 + index % 5, 180 + Math.floor(index / 5), 1));
  expect(selectContextMarkers(points, { width: 400, height: 400, blocked: [] })).toHaveLength(1);
  expect(selectContextMarkers([...points].reverse(), { width: 400, height: 400, blocked: [] })).toEqual(selectContextMarkers(points, { width: 400, height: 400, blocked: [] }));
});

it('labels the number of maximum-severity notices rather than implying the whole group is critical', () => {
  expect(zoneSeverityLabel({ count: 501, severity: 'critical', severityCounts: { critical: 1, informational: 500 } })).toBe('Crítico · 1/501');
  expect(zoneSeverityLabel({ count: 3 })).toBe('Sin determinar · 3');
});
