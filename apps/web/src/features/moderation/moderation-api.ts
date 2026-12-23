import type { Severity, SeveritySource } from '../events/severity.ts';
import { fetchJson } from '../../lib/fetch-json.ts';
import { recoverRead, type ReadFailureHandler } from '../events/read-recovery.ts';

export type ModeratorRole = 'moderator' | 'admin';
export type ReportReason = 'duplicate' | 'misleading' | 'inappropriate' | 'personal_data';
export type ModerationAction = 'hide' | 'restore';
export type ModerationReasonCode = ReportReason | 'mistaken_hide' | 'new_evidence';
export type ModerationPriority = 'urgent' | 'elevated' | 'review';
export type LocalModerationSignal = 'personal_data' | 'duplicate';
export type GeminiModerationSignal = 'inappropriate' | 'threat';
export type ModerationQueueItem = {
  severity?: Severity;
  severitySource?: SeveritySource;
  eventId: string;
  title: string;
  description: string;
  category: string;
  locality: string;
  createdAt: string;
  publicExpiresAt: string;
  hidden: boolean;
  publicExpired: boolean;
  priority: ModerationPriority;
  localSignals: LocalModerationSignal[];
  geminiSignals: GeminiModerationSignal[];
  reports: { total: number; reasons: Record<ReportReason, number> };
};
export type ModerationQueuePage = { items: ModerationQueueItem[]; nextCursor: string | null };

export class ModerationApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly retryAfter: number | null;

  constructor(status: number, code: string | null, retryAfter: number | null = null) {
    super('The moderation request failed.');
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

let refreshInFlight: Promise<boolean> | undefined;

function refreshSession() {
  if (!refreshInFlight) {
    const renew = async () => (await fetch('/api/v1/admin/auth/refresh', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8_000),
    })).ok;
    refreshInFlight = (typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request('kpaso-moderator-refresh', renew) : renew())
      .catch(() => false)
      .finally(() => { refreshInFlight = undefined; });
  }
  return refreshInFlight;
}

async function requestJson<T>(path: string, options: { signal?: AbortSignal; method?: 'POST'; body?: string } = {}, allowRefresh = true): Promise<T> {
  if (options.method === 'POST') await requestJson('/api/v1/admin/auth/session');
  const { response, body } = await fetchJson(path, {
    ...options,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
  }, options.method ? 8000 : 5000);
  if (!response.ok) {
    const errorBody = body as { error?: { code?: unknown } } | null;
    const code = typeof errorBody?.error?.code === 'string' ? errorBody.error.code : null;
    if (!options.method && allowRefresh && response.status === 401 && code === 'AUTHENTICATION_REQUIRED' && await refreshSession()) {
      return requestJson<T>(path, options, false);
    }
    const seconds = Number(response.headers.get('retry-after'));
    throw new ModerationApiError(response.status, code, Number.isFinite(seconds) && seconds > 0 ? seconds : null);
  }
  return body as T;
}

export function getModeratorSession(signal: AbortSignal, onFailure?: ReadFailureHandler) {
  return recoverRead(() => requestJson<{ role: ModeratorRole }>('/api/v1/admin/auth/session', { signal }), signal, onFailure);
}

export function getModerationQueuePage(cursor: string | null, signal: AbortSignal, onFailure?: ReadFailureHandler) {
  const params = new URLSearchParams({ limit: '20' });
  if (cursor) params.set('cursor', cursor);
  return recoverRead(() => requestJson<ModerationQueuePage>(`/api/v1/admin/queue?${params}`, { signal }), signal, onFailure);
}

export function postModerationAction(eventId: string, action: ModerationAction, reasonCode: ModerationReasonCode) {
  return requestJson<{ eventId: string; action: ModerationAction; hidden: boolean; changed: boolean }>(
    `/api/v1/admin/events/${eventId}/moderation`,
    { method: 'POST', body: JSON.stringify({ action, reasonCode }) },
  );
}

export function postSeverityCorrection(eventId: string, severity: Severity, reasonCode: 'classification_error' | 'new_context') {
  return requestJson<{ eventId: string; severity: Severity; severitySource: SeveritySource; changed: boolean }>(
    `/api/v1/admin/events/${eventId}/severity`, { method: 'POST', body: JSON.stringify({ severity, reasonCode }) },
  );
}
