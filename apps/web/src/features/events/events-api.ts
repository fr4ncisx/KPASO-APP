import type { Severity, SeveritySource } from './severity.ts';
import { fetchJson } from '../../lib/fetch-json.ts';
import { recoverRead, type ReadFailureHandler } from './read-recovery.ts';

export type EventCategory =
  | 'public_services'
  | 'traffic'
  | 'security'
  | 'weather'
  | 'flooding'
  | 'infrastructure'
  | 'health'
  | 'other';

export const EVENT_CATEGORY_OPTIONS = [
  { value: 'public_services', label: 'Servicios públicos' },
  { value: 'traffic', label: 'Tránsito' },
  { value: 'security', label: 'Seguridad' },
  { value: 'weather', label: 'Clima' },
  { value: 'flooding', label: 'Inundaciones' },
  { value: 'infrastructure', label: 'Obras e infraestructura' },
  { value: 'health', label: 'Salud' },
  { value: 'other', label: 'Otro' },
] as const satisfies readonly { value: EventCategory; label: string }[];

export const EVENT_CATEGORY_SHORT_LABELS = {
  public_services: 'Servicios',
  traffic: 'Tránsito',
  security: 'Seguridad',
  weather: 'Clima',
  flooding: 'Inundaciones',
  infrastructure: 'Obras',
  health: 'Salud',
  other: 'Otros',
} satisfies Record<EventCategory, string>;

export const IMPACT_SCOPE_OPTIONS = [
  { value: 'point', label: 'Puntual (10–15 m)' },
  { value: 'block', label: 'Una cuadra (aprox. 100 m)' },
  { value: 'blocks', label: 'Varias cuadras (aprox. 300 m)' },
  { value: 'neighborhood', label: 'Barrio (aprox. 1 km)' },
  { value: 'locality', label: 'Localidad completa' },
  { value: 'unspecified', label: 'No lo sé' },
] as const;
export type ImpactScope = typeof IMPACT_SCOPE_OPTIONS[number]['value'];
export function impactScopeLabel(scope: ImpactScope) {
  return IMPACT_SCOPE_OPTIONS.find(({ value }) => value === scope)?.label ?? 'Alcance no indicado';
}

export type EventListItem = {
  severity?: Severity;
  severitySource?: SeveritySource;
  id: string;
  title: string;
  description: string;
  category: EventCategory;
  impactScope?: ImpactScope;
  createdAt: string;
  expiresAt: string;
  locality: { id: string; name: string; accuracy: 'approximate' };
  neighborhood: { name: string } | null;
  cell: { type: 'Polygon'; coordinates: number[][][] };
  voteSummary: { up: number; down: number };
  myVote: 'up' | 'down' | null;
};

export type EventPage = { items: EventListItem[]; nextCursor: string | null };
export type LocalityOption = { id: string; name: string; bounds: [number, number, number, number]; viewBounds?: [number, number, number, number] };
export type EventFilters = { category: string; localityId: string; hours: string; zone?: string };
export type HeatmapCell = { severity?: Severity; severityCounts?: Partial<Record<Severity, number>>; cell: EventListItem['cell']; count: number; zone?: string; categories?: Partial<Record<EventCategory, number>> };
export type HeatmapResponse = { cells: HeatmapCell[]; resolutionMeters?: number };
export type VoteValue = 'up' | 'down';
export type VoteResult = { value: VoteValue; summary: { up: number; down: number } };
export type EventReportReason = 'duplicate' | 'misleading' | 'inappropriate' | 'personal_data';

export const EVENT_REPORT_REASON_OPTIONS = [
  { value: 'duplicate', label: 'Aviso duplicado' },
  { value: 'misleading', label: 'Información engañosa' },
  { value: 'inappropriate', label: 'Contenido inapropiado' },
  { value: 'personal_data', label: 'Datos personales expuestos' },
] as const satisfies readonly { value: EventReportReason; label: string }[];

export class EventsApiError extends Error {
  readonly status: number;
  readonly retryAfter: number | null;
  readonly code: string | null;

  constructor(status: number, retryAfter: number | null, code: string | null) {
    super('The request failed.');
    this.status = status;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

async function requestJson<T>(path: string, options: { signal?: AbortSignal; method?: 'POST' | 'PUT'; body?: string }): Promise<T> {
  const { response, body } = await fetchJson(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
  }, options.method ? 8000 : 5000);
  if (!response.ok) {
    const retryAfter = Number(response.headers.get('retry-after'));
    const errorBody = body as { error?: { code?: unknown } } | null;
    const code = typeof errorBody?.error?.code === 'string' ? errorBody.error.code : null;
    throw new EventsApiError(response.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null, code);
  }
  return body as T;
}

export function getLocalities(signal: AbortSignal, onFailure?: ReadFailureHandler) {
  return recoverRead(() => requestJson<{ items: LocalityOption[] }>('/api/v1/localities', { signal }), signal, onFailure, 'localities');
}

export function getEventPage(filters: EventFilters, cursor: string | null, signal: AbortSignal, limit = 20, onFailure?: ReadFailureHandler) {
  const params = new URLSearchParams({ hours: filters.hours, limit: String(limit) });
  if (filters.category) params.set('category', filters.category);
  if (filters.localityId) params.set('localityId', filters.localityId);
  if (cursor) params.set('cursor', cursor);
  if (filters.zone) params.set('zone', filters.zone);
  return recoverRead(() => requestJson<EventPage>(`/api/v1/events?${params}`, { signal }), signal, onFailure, 'events');
}

export function getHeatmap(filters: EventFilters, bbox: string, signal: AbortSignal, onFailure?: ReadFailureHandler, zoom?: number) {
  const params = new URLSearchParams({ bbox, hours: filters.hours });
  if (zoom !== undefined) params.set('zoom', String(Math.max(0, Math.min(22, zoom)).toFixed(4)));
  if (filters.category) params.set('category', filters.category);
  if (filters.localityId) params.set('localityId', filters.localityId);
  return recoverRead(() => requestJson<HeatmapResponse>(`/api/v1/heatmap?${params}`, { signal }), signal, onFailure, 'heatmap');
}

export function putEventVote(eventId: string, value: VoteValue) {
  return requestJson<VoteResult>(`/api/v1/events/${eventId}/vote`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  });
}

export function postEventReport(eventId: string, reason: EventReportReason) {
  return requestJson<{ status: 'received' }>(`/api/v1/events/${eventId}/reports`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}
