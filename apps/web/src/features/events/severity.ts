export const severityLevels = ['unknown', 'informational', 'caution', 'high', 'critical'] as const;
export type Severity = typeof severityLevels[number];
export type SeveritySource = 'ai' | 'moderator' | null;
export const severityLabels = {
  unknown: 'Sin determinar', informational: 'Informativo', caution: 'Precaución',
  high: 'Peligro alto estimado', critical: 'Peligro crítico estimado',
} satisfies Record<Severity, string>;
export const severityMapLabels = { unknown: 'Sin determinar', informational: 'Info', caution: 'Precaución', high: 'Alto', critical: 'Crítico' } satisfies Record<Severity, string>;
export const severityColors = { unknown: '#64748B', informational: '#176E87', caution: '#D9A514', high: '#D06517', critical: '#B42335' } satisfies Record<Severity, string>;
export function normalizeSeverity(value: unknown): Severity {
  return severityLevels.includes(value as Severity) ? value as Severity : 'unknown';
}
export function severityRank(value: unknown) {
  return severityLevels.indexOf(normalizeSeverity(value));
}
export function severitySourceLabel(source: SeveritySource | undefined) {
  return source === 'moderator' ? 'Ajustada por moderación' : source === 'ai' ? 'Estimada por IA' : 'Sin evaluación';
}
