import type { Severity, SeveritySource } from '../../apps/web/src/features/events/severity.ts';
import { test as base, expect, type Page, type Route } from '@playwright/test';

export type EventFixture = {
  severity: Severity;
  severitySource: SeveritySource;
  id: string;
  title: string;
  description: string;
  impactScope: 'point' | 'block' | 'blocks' | 'neighborhood' | 'locality' | 'unspecified';
  category: 'public_services' | 'traffic' | 'security' | 'weather' | 'infrastructure' | 'health' | 'other' | 'flooding';
  createdAt: string;
  expiresAt: string;
  locality: { id: string; name: string; accuracy: 'approximate' };
  neighborhood: { name: string } | null;
  cell: { type: 'Polygon'; coordinates: number[][][] };
  voteSummary: { up: number; down: number };
  myVote: 'up' | 'down' | null;
};

export type ReportFixture = {
  severity: Severity;
  severitySource: SeveritySource;
  eventId: string;
  title: string;
  description: string;
  category: string;
  locality: string;
  createdAt: string;
  publicExpiresAt: string;
  hidden: boolean;
  publicExpired: boolean;
  priority: 'urgent' | 'elevated' | 'review';
  localSignals: ('personal_data' | 'duplicate')[];
  geminiSignals: ('inappropriate' | 'threat')[];
  reports: { total: number; reasons: Record<'duplicate' | 'misleading' | 'inappropriate' | 'personal_data', number> };
};

export type ApiCall = { method: string; path: string; query: URLSearchParams; body: unknown };
export type ResponsePlan = { status: number; body: unknown; headers?: Record<string, string> };
export type StreamMode = 'unavailable' | 'connected' | 'created-event';

export const localityFixtures = [
  { id: '38d226e9-0641-44c9-9cc4-5e367c89e680', name: 'Santa Fe', bounds: [-60.78, -31.75, -60.42, -31.55], viewBounds: [-60.762, -31.711, -60.625, -31.563] },
  { id: '06eab4ce-bb7b-473b-9d4e-3f2d9634b111', name: 'Santo Tomé', bounds: [-60.86, -31.71, -60.73, -31.59], viewBounds: [-60.802, -31.700, -60.738, -31.631] },
  { id: '5476328c-d3ef-4e7f-b138-0c5f31e1a742', name: 'Sauce Viejo', bounds: [-60.98, -31.97, -60.64, -31.67], viewBounds: [-60.870, -31.804, -60.788, -31.718] },
];

function publicCell(index: number) {
  const longitude = -60.7 + index * 0.002;
  const latitude = -31.633 + index * 0.001;
  return {
    type: 'Polygon' as const,
    coordinates: [[
      [longitude - 0.0012, latitude - 0.0012],
      [longitude + 0.0012, latitude - 0.0012],
      [longitude + 0.0012, latitude + 0.0012],
      [longitude - 0.0012, latitude + 0.0012],
      [longitude - 0.0012, latitude - 0.0012],
    ]],
  };
}

export function eventFixture(index: number, overrides: Partial<EventFixture> = {}): EventFixture {
  const now = Date.now();
  const locality = localityFixtures[index % localityFixtures.length]!;
  return {
    id: `8ba43d9b-22ce-4a73-95dd-${String(index + 1).padStart(12, '0')}`,
    impactScope: 'unspecified',
    severity: 'unknown', severitySource: 'ai',
    title: ['Corte de luz en la zona', 'Demoras sobre avenida', 'Recolección pendiente'][index % 3]!,
    description: `Aviso de prueba ${index + 1}: la comunidad comparte información local aproximada.`,
    category: (['public_services', 'traffic', 'infrastructure'] as const)[index % 3]!,
    createdAt: new Date(now - (index + 1) * 60_000).toISOString(),
    expiresAt: new Date(now + 24 * 60 * 60_000).toISOString(),
    locality: { id: locality.id, name: locality.name, accuracy: 'approximate' },
    neighborhood: index % 2 === 0 ? { name: 'Centro' } : null,
    cell: publicCell(index),
    voteSummary: { up: 3 + index, down: index % 2 },
    myVote: null,
    ...overrides,
  };
}

export function reportFixture(index: number, overrides: Partial<ReportFixture> = {}): ReportFixture {
  const event = eventFixture(index);
  return {
    eventId: event.id,
    severity: event.severity, severitySource: event.severitySource,
    title: event.title,
    description: event.description,
    category: event.category,
    locality: event.locality.name,
    createdAt: event.createdAt,
    publicExpiresAt: event.expiresAt,
    hidden: false,
    publicExpired: false,
    priority: 'elevated',
    localSignals: [],
    geminiSignals: [],
    reports: { total: 2, reasons: { duplicate: 1, misleading: 1, inappropriate: 0, personal_data: 0 } },
    ...overrides,
  };
}

export class ApiScenario {
  events = Array.from({ length: 3 }, (_, index) => eventFixture(index));
  heatmap: Array<{ cell: EventFixture['cell']; count: number; categories?: Partial<Record<EventFixture['category'], number>>; severity?: Severity; severityCounts?: Partial<Record<Severity, number>> }> = [
    { cell: publicCell(0), count: 1 },
    { cell: publicCell(1), count: 8 },
  ];
  localities = localityFixtures;
  reports = [reportFixture(0)];
  moderatorRole: 'moderator' | 'admin' | null = null;
  streamMode: StreamMode = 'unavailable';
  calls: ApiCall[] = [];
  publicationCount = 0;
  private responseQueues = new Map<string, ResponsePlan[]>();

  enqueue(method: string, path: string, ...responses: ResponsePlan[]) {
    const key = `${method} ${path}`;
    this.responseQueues.set(key, [...(this.responseQueues.get(key) ?? []), ...responses]);
  }

  takeResponse(method: string, path: string) {
    const key = `${method} ${path}`;
    const queue = this.responseQueues.get(key);
    const response = queue?.shift();
    if (queue?.length === 0) this.responseQueues.delete(key);
    return response;
  }
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return { status, contentType: 'application/json', headers, body: JSON.stringify(body) };
}

function errorBody(code: string) {
  return { error: { code, requestId: 'e2e-request' } };
}

async function fulfillJson(route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) {
  await route.fulfill(jsonResponse(body, status, headers));
}

async function installApiRoutes(page: Page, scenario: ApiScenario) {
  await page.context().route('https://tiles.openfreemap.org/styles/liberty', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      version: 8,
      sources: {},
      layers: [{ id: 'e2e-background', type: 'background', paint: { 'background-color': '#e8edf0' } }],
    }),
  }));

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const body: unknown = (() => {
      try { return request.postDataJSON() as unknown; } catch { return null; }
    })();
    scenario.calls.push({ method: request.method(), path, query: url.searchParams, body });
    if (path === '/api/v1/events' && request.method() === 'POST') scenario.publicationCount += 1;

    if (path === '/api/v1/stream') {
      if (scenario.streamMode === 'created-event') {
        scenario.streamMode = 'connected';
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          headers: { 'cache-control': 'no-cache' },
          body: 'retry: 60000\nevent: event.created\ndata: {}\n\n',
        });
        return;
      }
      if (scenario.streamMode === 'connected') {
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': connected\n\n' });
        return;
      }
      await route.fulfill({ status: 503, headers: { 'retry-after': '15' }, body: '' });
      return;
    }

    const queued = scenario.takeResponse(request.method(), path);
    if (queued) {
      await fulfillJson(route, queued.body, queued.status, queued.headers);
      return;
    }

    if (path === '/api/v1/localities' && request.method() === 'GET') {
      await fulfillJson(route, { items: scenario.localities });
      return;
    }
    if (path === '/api/v1/heatmap' && request.method() === 'GET') {
      await fulfillJson(route, { resolutionMeters: 250, cells: scenario.heatmap.map((entry, index) => ({ ...entry, severity: entry.severity ?? 'unknown', severityCounts: entry.severityCounts ?? { unknown: entry.count, informational: 0, caution: 0, high: 0, critical: 0 }, zone: `250:${index}:1`, categories: url.searchParams.has('category') ? { [url.searchParams.get('category')!]: entry.count } : entry.categories ?? { public_services: entry.count } })) });
      return;
    }
    if (path === '/api/v1/events' && request.method() === 'GET') {
      const limit = Number(url.searchParams.get('limit') ?? 20);
      const cursor = url.searchParams.get('cursor');
      const selected = scenario.events.filter((event) =>
        (!url.searchParams.has('category') || event.category === url.searchParams.get('category'))
        && (!url.searchParams.has('localityId') || event.locality.id === url.searchParams.get('localityId'))
        && (!url.searchParams.has('zone') || event.cell.coordinates[0]?.[0]?.[0] === scenario.heatmap[Number(url.searchParams.get('zone')?.split(':')[1])]?.cell.coordinates[0]?.[0]?.[0]));
      const offset = cursor === 'e2e-next-page' ? limit : 0;
      const items = selected.slice(offset, offset + limit);
      await fulfillJson(route, {
        items,
        nextCursor: selected.length > offset + limit ? 'e2e-next-page' : null,
      });
      return;
    }
    if (path === '/api/v1/events' && request.method() === 'POST') {
      const source = body as { title?: string; description?: string; category?: string; impactScope?: EventFixture['impactScope'] } | null;
      const event = eventFixture(scenario.events.length, {
        title: source?.title ?? 'Aviso publicado',
        impactScope: source?.impactScope ?? 'unspecified',
        description: source?.description ?? '',
        category: (source?.category ?? 'public_services') as EventFixture['category'],
      });
      await fulfillJson(route, {
        event: {
          id: event.id,
          severity: event.severity, severitySource: event.severitySource,
          createdAt: event.createdAt,
          category: event.category,
          impactScope: event.impactScope,
          locality: { name: 'Santa Fe', accuracy: 'approximate' },
          neighborhood: { name: 'Centro' },
        },
      }, 201);
      return;
    }

    const voteMatch = path.match(/^\/api\/v1\/events\/([0-9a-f-]+)\/vote$/i);
    if (voteMatch && request.method() === 'PUT') {
      const event = scenario.events.find(({ id }) => id === voteMatch[1]);
      if (!event) {
        await fulfillJson(route, errorBody('EVENT_NOT_VISIBLE'), 404);
        return;
      }
      const value = (body as { value?: 'up' | 'down' } | null)?.value;
      if (value !== 'up' && value !== 'down') {
        await fulfillJson(route, errorBody('VALIDATION_ERROR'), 400);
        return;
      }
      const previous = event.myVote;
      if (previous !== value) {
        if (previous) event.voteSummary[previous] = Math.max(0, event.voteSummary[previous] - 1);
        event.voteSummary[value] += 1;
      }
      event.myVote = value;
      await fulfillJson(route, { value, summary: event.voteSummary });
      return;
    }

    const reportMatch = path.match(/^\/api\/v1\/events\/([0-9a-f-]+)\/reports$/i);
    if (reportMatch && request.method() === 'POST') {
      const exists = scenario.events.some(({ id }) => id === reportMatch[1]);
      await fulfillJson(route, exists ? { status: 'received' } : errorBody('EVENT_NOT_VISIBLE'), exists ? 202 : 404);
      return;
    }

    if (path === '/api/v1/admin/auth/session' && request.method() === 'GET') {
      if (!scenario.moderatorRole) {
        await fulfillJson(route, errorBody('UNAUTHENTICATED'), 401);
        return;
      }
      await fulfillJson(route, { role: scenario.moderatorRole });
      return;
    }
    if (path === '/api/v1/admin/queue' && request.method() === 'GET') {
      if (!scenario.moderatorRole) {
        await fulfillJson(route, errorBody('UNAUTHENTICATED'), 401);
        return;
      }
      await fulfillJson(route, { items: scenario.reports, nextCursor: null });
      return;
    }
    const severityMatch = path.match(/^\/api\/v1\/admin\/events\/([0-9a-f-]+)\/severity$/i);
    if (severityMatch && request.method() === 'POST') {
      if (!scenario.moderatorRole) { await fulfillJson(route, errorBody('UNAUTHENTICATED'), 401); return; }
      const item = scenario.reports.find(({ eventId }) => eventId === severityMatch[1]);
      if (!item) { await fulfillJson(route, errorBody('EVENT_NOT_VISIBLE'), 404); return; }
      const payload = body as { severity: Severity };
      const changed = item.severity !== payload.severity;
      if (changed) { item.severity = payload.severity; item.severitySource = 'moderator'; }
      await fulfillJson(route, { eventId: item.eventId, severity: item.severity, severitySource: item.severitySource, changed }); return;
    }
    const moderationMatch = path.match(/^\/api\/v1\/admin\/events\/([0-9a-f-]+)\/moderation$/i);
    if (moderationMatch && request.method() === 'POST') {
      if (!scenario.moderatorRole) {
        await fulfillJson(route, errorBody('UNAUTHENTICATED'), 401);
        return;
      }
      const item = scenario.reports.find(({ eventId }) => eventId === moderationMatch[1]);
      if (!item) {
        await fulfillJson(route, errorBody('EVENT_NOT_VISIBLE'), 404);
        return;
      }
      const payload = body as { action?: 'hide' | 'restore' } | null;
      item.hidden = payload?.action === 'hide';
      await fulfillJson(route, {
        eventId: item.eventId,
        action: payload?.action,
        hidden: item.hidden,
        changed: true,
      });
      return;
    }

    await fulfillJson(route, errorBody('NOT_FOUND'), 404);
  });
}

type Fixtures = { api: ApiScenario };

export const test = base.extend<Fixtures>({
  api: [async ({ page }, use) => {
    const scenario = new ApiScenario();
    await installApiRoutes(page, scenario);
    await use(scenario);
  }, { auto: true }],
});

export { expect };

export async function choosePublicationCenter(page: Page) {
  const canvas = page.getByRole('region', { name: /Mapa para elegir el punto del aviso/ });
  await expect(canvas).toBeVisible();
  await expect(page.getByText('Cargando el mapa…', { exact: true })).toHaveCount(0);
  await canvas.press('Enter');
}
