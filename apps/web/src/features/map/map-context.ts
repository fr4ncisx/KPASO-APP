import { EVENT_CATEGORY_OPTIONS, type EventCategory, type HeatmapCell } from '../events/events-api.ts';
import type { IconName } from '../../components/ui/icon.tsx';
import { normalizeSeverity, severityMapLabels, severityRank } from '../events/severity.ts';

export const categoryIcons = {
  public_services: 'zap', traffic: 'car', security: 'safety', weather: 'cloud',
  infrastructure: 'construction', health: 'health', other: 'ellipsis',
  flooding: 'droplet',
} satisfies Record<EventCategory, IconName>;

export function zoneContext(cell: Pick<HeatmapCell, 'count' | 'categories'>) {
  const leading = EVENT_CATEGORY_OPTIONS.map((category) => ({ ...category, count: cell.categories?.[category.value] ?? 0 }))
    .sort((left, right) => right.count - left.count)[0]!;
  if (leading.count > 0 && leading.count / cell.count >= 0.6) return { category: leading.value, label: leading.label, icon: categoryIcons[leading.value] };
  return { category: 'mixed' as const, label: 'Distintas categorías', icon: 'layers' as const };
}

export type ContextMarker = { cell: HeatmapCell; x: number; y: number };

export function selectContextMarkers(points: ContextMarker[], viewport: {
  width: number; height: number; blocked: { x: number; y: number; width: number; height: number }[];
}) {
  const budget = Math.min(8, Math.max(1, Math.floor(viewport.width * viewport.height / 60000)));
  const selected: ContextMarker[] = [];
  const candidates = points.filter(({ cell, x, y }) => cell.zone
    && x >= 56 && y >= 24 && x <= viewport.width - 56 && y <= viewport.height - 24
    && !viewport.blocked.some((rect) => x >= rect.x - 56 && x <= rect.x + rect.width + 56
      && y >= rect.y - 24 && y <= rect.y + rect.height + 24))
    .sort((left, right) => severityRank(right.cell.severity) - severityRank(left.cell.severity) || right.cell.count - left.cell.count || left.cell.zone!.localeCompare(right.cell.zone!));
  for (const point of candidates) {
    if (selected.every((other) => Math.hypot(point.x - other.x, point.y - other.y) >= 144)) selected.push(point);
    if (selected.length >= budget) break;
  }
  return selected;
}

export function zoneSeverityLabel(cell: Pick<HeatmapCell, 'count' | 'severity' | 'severityCounts'>) {
  const level = normalizeSeverity(cell.severity);
  const formatter = new Intl.NumberFormat('es-AR', { notation: 'compact', maximumFractionDigits: 1 });
  const maximumCount = cell.severityCounts?.[level] ?? cell.count;
  const quantity = maximumCount === cell.count ? formatter.format(cell.count) : `${formatter.format(maximumCount)}/${formatter.format(cell.count)}`;
  return `${severityMapLabels[level]} · ${quantity}`;
}
