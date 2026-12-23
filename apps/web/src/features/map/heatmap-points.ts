import { normalizeSeverity, severityColors, severityRank } from '../events/severity.ts';
import type { FeatureCollection, Point } from 'geojson';
import type { HeatmapCell } from '../events/events-api.ts';

export function heatmapPoints(cells: HeatmapCell[]): FeatureCollection<Point, { count: number; zone?: string; severity: string; severityRank: number; color: string }> {
  return {
    type: 'FeatureCollection',
    features: cells.map((entry) => {
      const { cell, count, zone } = entry;
      const ring = cell.coordinates[0]!;
      const longitude = ring.map((position) => position[0]!);
      const latitude = ring.map((position) => position[1]!);
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [(Math.min(...longitude) + Math.max(...longitude)) / 2, (Math.min(...latitude) + Math.max(...latitude)) / 2] },
        properties: { count, severity: normalizeSeverity(entry.severity), severityRank: severityRank(entry.severity), color: severityColors[normalizeSeverity(entry.severity)], ...(zone ? { zone } : {}) },
      };
    }),
  };
}
