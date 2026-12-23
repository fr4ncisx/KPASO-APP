import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ZonePopup } from './ZonePopup.tsx';

const cell = { type: 'Polygon' as const, coordinates: [[[-60.7, -31.63], [-60.69, -31.63], [-60.69, -31.62], [-60.7, -31.62], [-60.7, -31.63]]] };
const props = {
  cell: { cell, zone: '250:1:1', count: 2, categories: { traffic: 2 } },
  filters: { category: '', localityId: '', hours: '24' }, revision: 0,
  position: { left: 8, top: 8, maxHeight: 320 },
  onClose: vi.fn(), onExplore: vi.fn(),
};
const notice = { id: '8ba43d9b-22ce-4a73-95dd-000000000001', title: 'Demoras sobre avenida', description: '', category: 'traffic', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), locality: { id: '38d226e9-0641-44c9-9cc4-5e367c89e680', name: 'Santa Fe', accuracy: 'approximate' }, neighborhood: null, cell, voteSummary: { up: 0, down: 0 }, myVote: null };
function response(title: string, status = 200) {
  return { ok: status === 200, status, headers: { get: () => null }, json: async () => status === 200 ? { items: [{ ...notice, title }], nextCursor: null } : { error: { code: 'TEMPORARILY_UNAVAILABLE' } } } as unknown as Response;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows a small skeleton for a slow initial zone read', async () => {
  let resolvePage: ((value: Response) => void) | undefined;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { resolvePage = resolve; })));
  const view = render(<ZonePopup {...props} />);
  await waitFor(() => expect(resolvePage).toBeDefined());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });

  expect(view.container.querySelectorAll('[data-slot="zone-skeleton"]')).toHaveLength(3);
  expect(screen.getByRole('heading', { name: '2 avisos' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Avisos por categoría' })).toBeTruthy();

  await act(async () => { resolvePage!(response('Demoras sobre avenida')); });
  expect(await screen.findByText('Demoras sobre avenida')).toBeTruthy();
  expect(view.container.querySelector('[data-slot="zone-skeleton"]')).toBeNull();
});

it('cancels obsolete popup reads and renders titles as safe text', async () => {
  let resolveFirst: ((value: Response) => void) | undefined;
  let firstSignal: AbortSignal | undefined;
  const fetch = vi.fn((_path: string, options: RequestInit) => {
    if (!firstSignal) { firstSignal = options.signal as AbortSignal; return new Promise<Response>((resolve) => { resolveFirst = resolve; }); }
    return Promise.resolve(response('<img src=x onerror=alert(1)>'));
  });
  vi.stubGlobal('fetch', fetch);
  const view = render(<ZonePopup {...props} />);
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  view.rerender(<ZonePopup {...props} cell={{ ...props.cell, zone: '250:2:1' }} />);
  expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeTruthy();
  expect(firstSignal!.aborted).toBe(true);
  expect(view.container.querySelector('[data-slot="zone-skeleton"]')).toBeNull();
  await act(async () => resolveFirst!(response('Obsolete notice')));
  expect(screen.queryByText('Obsolete notice')).toBeNull();
  expect(view.container.querySelector('img')).toBeNull();
});

it('retains valid notices while an SSE refresh recovers from a transient failure', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response('Demoras sobre avenida')).mockResolvedValue(response('', 503));
  vi.stubGlobal('fetch', fetch);
  const view = render(<ZonePopup {...props} />);
  await screen.findByText('Demoras sobre avenida');
  view.rerender(<ZonePopup {...props} revision={1} />);
  expect(view.container.querySelector('[data-slot="zone-skeleton"]')).toBeNull();
  await screen.findByText('Mostrando los últimos avisos disponibles.');
  expect(screen.getByText('Demoras sobre avenida')).toBeTruthy();
});
