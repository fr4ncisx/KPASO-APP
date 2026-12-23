import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReferenceMap } from './ReferenceMap.tsx';
import { MercatorCoordinate } from 'maplibre-gl';
import { viewportForCamera } from './map-viewport.ts';

type MockMapEvent = { point?: { x: number; y: number }; lngLat?: { lng: number; lat: number }; localityNavigation?: number };
type MockMapHandler = (event?: MockMapEvent) => void;

const maps = vi.hoisted(() => ({
  instances: [] as Array<{
    style: string;
    handlers: Record<string, MockMapHandler>;
    remove: ReturnType<typeof vi.fn>;
    container: HTMLElement;
    bounds: { west: number; south: number; east: number; north: number };
    sources: Record<string, { setData: ReturnType<typeof vi.fn> }>;
    layers: unknown[];
    addSource: ReturnType<typeof vi.fn>;
    addLayer: ReturnType<typeof vi.fn>;
    getSource: ReturnType<typeof vi.fn>;
    zoomIn: ReturnType<typeof vi.fn>;
    fitBounds: ReturnType<typeof vi.fn>;
    cameraForBounds: ReturnType<typeof vi.fn>;
    setPaintProperty: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    getCanvas: () => HTMLCanvasElement;
  }>,
}));

vi.mock('maplibre-gl', async () => ({
  MercatorCoordinate: (await vi.importActual<typeof import('maplibre-gl')>('maplibre-gl')).MercatorCoordinate,
  setWorkerUrl: vi.fn(),
  Map: class {
    handlers: Record<string, MockMapHandler> = {};
    remove = vi.fn();
    style = '';
    bounds = { west: -60.8, south: -31.7, east: -60.6, north: -31.5 };
    sources: Record<string, { setData: ReturnType<typeof vi.fn> }> = {};
    layers: unknown[] = [];
    addSource = vi.fn((id: string) => { this.sources[id] = { setData: vi.fn().mockResolvedValue(undefined) }; });
    addLayer = vi.fn((layer: unknown) => { this.layers.push(layer); });
    getSource = vi.fn((id: string) => this.sources[id]);
    getStyle() { return { layers: [{ id: 'map-labels', type: 'symbol' }] }; }
    getBounds() {
      return {
        getWest: () => this.bounds.west,
        getSouth: () => this.bounds.south,
        getEast: () => this.bounds.east,
        getNorth: () => this.bounds.north,
      };
    }
    zoomIn = vi.fn();
    fitBounds = vi.fn();
    cameraForBounds = vi.fn(() => ({ center: [-60.7, -31.6], zoom: 12.5, bearing: 0 }));
    setPaintProperty = vi.fn();
    resize = vi.fn();
    container: HTMLElement;
    constructor(options: { container: HTMLElement }) { this.container = options.container; maps.instances.push(this); }
    setStyle(style: string) { this.style = style; }
    on(event: string, handler: MockMapHandler) { this.handlers[event] = handler; }
    addControl() {}
    canvas = document.createElement('canvas');
    getZoom() { return 12.5; }
    getCenter() { return { lng: -60.72, lat: -31.64 }; }
    project() { return { x: 200, y: 200 }; }
    queryRenderedFeatures() { return [{ properties: { zone: '250:0:1' } }]; }
    getCanvas() {
      const canvas = this.canvas;
      canvas.tabIndex = 0;
      canvas.setAttribute('role', 'region');
      this.container.appendChild(canvas);
      return canvas;
    }
  },
  Marker: class {},
  NavigationControl: class {},
}));

const fetchMock = vi.fn();
const localityId = '7c4ab97d-c61e-4b63-9fc2-42c296a7c170';
const cell = {
  type: 'Polygon',
  coordinates: [[[-60.72, -31.64], [-60.719, -31.64], [-60.719, -31.639], [-60.72, -31.639], [-60.72, -31.64]]],
};

function response(body: unknown, status = 200, retryAfter: number | null = null): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => name === 'retry-after' && retryAfter ? String(retryAfter) : null },
    json: async () => body && typeof body === 'object' && 'cells' in body
      ? { ...body, resolutionMeters: 250, cells: (body as { cells: { count: number }[] }).cells.map((entry, index) => ({ ...entry, zone: `250:${index}:1`, categories: { traffic: entry.count } })) }
      : body,
  } as unknown as Response;
}

function heatmapRequests() {
  return fetchMock.mock.calls
    .map(([input]) => String(input))
    .filter((input) => input.startsWith('/api/v1/heatmap?'));
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/api/v1/localities') return response({ items: [{ id: localityId, name: 'Santa Fe' }] });
    return response({ cells: [{ cell, count: 2 }] });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  maps.instances.length = 0;
  vi.unstubAllGlobals();
});

async function loadMap() {
  await act(async () => {});
  const map = maps.instances[0]!;
  act(() => map.handlers['style.load']!());
  if (vi.isFakeTimers()) await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  if (vi.isFakeTimers()) expect(heatmapRequests()).toHaveLength(1);
  else await waitFor(() => expect(heatmapRequests()).toHaveLength(1));
  return map;
}

describe('reference map heatmap', () => {
  for (const early of [true, false]) it(`loads during flight without duplicate arrival reads when response is early ${early}`, async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [{ id: localityId, name: 'Santo Tomé', bounds: [-60.86, -31.71, -60.73, -31.59] }] })
      : response({ cells: [{ cell, count: 2 }] }));
    render(<ReferenceMap />);
    const map = await loadMap();
    await waitFor(() => expect(map.sources['kpaso-heatmap']!.setData).toHaveBeenCalledOnce());
    map.cameraForBounds.mockReturnValue({ center: [-61, -31.3], zoom: 12.5, bearing: 0 });
    map.fitBounds.mockImplementation((_bounds, _options, event) => map.handlers.movestart!(event));
    let resolve: ((value: Response) => void) | undefined;
    fetchMock.mockImplementation(() => new Promise<Response>((done) => { resolve = done; }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: localityId } });
    await waitFor(() => expect(heatmapRequests()).toHaveLength(2));
    const target = viewportForCamera({ center: [-61, -31.3], zoom: 12.5 }, 320, 400, MercatorCoordinate);
    expect(new URL(heatmapRequests()[1]!, 'http://localhost').searchParams.get('bbox')).toBe(target.bbox);
    if (early) await act(async () => resolve!(response({ cells: [{ cell, count: 3 }] })));
    expect(map.sources['kpaso-heatmap']!.setData).toHaveBeenCalledOnce();
    const [west, south, east, north] = target.bbox.split(',').map(Number);
    map.bounds = { west: west!, south: south!, east: east!, north: north! };
    act(() => map.handlers.moveend!(map.fitBounds.mock.calls[0]![2]));
    if (!early) {
      expect(map.sources['kpaso-heatmap']!.setData).toHaveBeenCalledOnce();
      await act(async () => resolve!(response({ cells: [{ cell, count: 3 }] })));
    }
    await waitFor(() => expect(screen.getByText('3 avisos en 1 zona visible')).toBeTruthy());
    expect(heatmapRequests()).toHaveLength(2);
  });
  it('cancels a replaced destination and ignores its late response and movement event', async () => {
    const secondId = '38d226e9-0641-44c9-9cc4-5e367c89e680';
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [{ id: localityId, name: 'Santo Tomé', bounds: [-60.86, -31.71, -60.73, -31.59] }, { id: secondId, name: 'Santa Fe', bounds: [-60.78, -31.75, -60.42, -31.55] }] })
      : response({ cells: [{ cell, count: 2 }] }));
    render(<ReferenceMap />);
    const map = await loadMap();
    map.fitBounds.mockImplementation((_bounds, _options, event) => map.handlers.movestart!(event));
    const pending: { resolve: (value: Response) => void; signal: AbortSignal }[] = [];
    fetchMock.mockImplementation((_path, options) => new Promise<Response>(resolve => pending.push({ resolve, signal: options.signal })));
    const selector = screen.getByRole('combobox', { name: 'Localidad' });
    fireEvent.change(selector, { target: { value: localityId } });
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.change(selector, { target: { value: secondId } });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[0]!.signal.aborted).toBe(true);
    act(() => map.handlers.moveend!(map.fitBounds.mock.calls[0]![2]));
    await act(async () => pending[0]!.resolve(response({ cells: [{ cell, count: 99 }] })));
    const target = viewportForCamera({ center: [-60.7, -31.6], zoom: 12.5 }, 320, 400, MercatorCoordinate);
    const [west, south, east, north] = target.bbox.split(',').map(Number);
    map.bounds = { west: west!, south: south!, east: east!, north: north! };
    act(() => map.handlers.moveend!(map.fitBounds.mock.calls[1]![2]));
    await act(async () => pending[1]!.resolve(response({ cells: [{ cell, count: 5 }] })));
    await screen.findByText('5 avisos en 1 zona visible');
    expect(screen.queryByText('99 avisos en 1 zona visible')).toBeNull();
    expect(heatmapRequests()).toHaveLength(3);
  });
  it('refreshes the prepared destination on SSE without another camera trip', async () => {
    let count = 2;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [{ id: localityId, name: 'Santo Tomé', bounds: [-60.86, -31.71, -60.73, -31.59] }] })
      : response({ cells: [{ cell, count }] }));
    const view = render(<ReferenceMap heatmapRevision={0} />);
    const map = await loadMap();
    map.fitBounds.mockImplementation((_bounds, _options, event) => map.handlers.movestart!(event));
    count = 3;
    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: localityId } });
    await waitFor(() => expect(heatmapRequests()).toHaveLength(2));
    count = 7;
    view.rerender(<ReferenceMap heatmapRevision={1} />);
    await waitFor(() => expect(heatmapRequests()).toHaveLength(3));
    const target = viewportForCamera({ center: [-60.7, -31.6], zoom: 12.5 }, 320, 400, MercatorCoordinate);
    const [west, south, east, north] = target.bbox.split(',').map(Number);
    map.bounds = { west: west!, south: south!, east: east!, north: north! };
    act(() => map.handlers.moveend!(map.fitBounds.mock.calls[0]![2]));
    await screen.findByText('7 avisos en 1 zona visible');
    expect(map.fitBounds).toHaveBeenCalledOnce();
    expect(heatmapRequests()).toHaveLength(3);
  });
  for (const interruption of ['manual', 'resize']) it(`discards destination data after a ${interruption} interruption`, async () => {
    let notify: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { notify = callback; }
      observe() {}
      disconnect() {}
    });
    let count = 2;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [{ id: localityId, name: 'Santo Tomé', bounds: [-60.86, -31.71, -60.73, -31.59] }] })
      : response({ cells: [{ cell, count }] }));
    render(<ReferenceMap />);
    const map = await loadMap();
    map.fitBounds.mockImplementation((_bounds, _options, event) => map.handlers.movestart!(event));
    count = 3;
    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: localityId } });
    await waitFor(() => expect(heatmapRequests()).toHaveLength(2));
    act(() => {
      if (interruption === 'resize') notify!([], {} as ResizeObserver);
      else map.handlers.movestart!();
    });
    map.bounds = { west: -60.5, south: -31.6, east: -60.4, north: -31.5 };
    count = 8;
    act(() => map.handlers.moveend!(interruption === 'resize' ? map.fitBounds.mock.calls[0]![2] : undefined));
    await screen.findByText('8 avisos en 1 zona visible');
    expect(new URL(heatmapRequests().at(-1)!, 'http://localhost').searchParams.get('bbox')).toBe('-60.5,-31.6,-60.4,-31.5');
    expect(heatmapRequests()).toHaveLength(3);
  });
  for (const reduced of [false, true]) {
    it(`fits the selected locality and preserves filters with reduced motion ${reduced}`, async () => {
      vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: reduced, addListener: vi.fn(), removeListener: vi.fn() })));
      const bounds = [-60.815, -31.704, -60.728, -31.625];
      fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
        ? response({ items: [{ id: localityId, name: 'Santo Tomé', bounds: [-60.86, -31.71, -60.73, -31.59], viewBounds: bounds }] })
        : response({ cells: [{ cell, count: 2 }] }));
      const filters = { category: 'traffic', localityId, hours: '72' };
      const view = render(<ReferenceMap filters={filters} />);
      const map = await loadMap();
      await waitFor(() => expect(map.fitBounds).toHaveBeenCalledWith([bounds.slice(0, 2), bounds.slice(2)], expect.objectContaining({ duration: reduced ? 0 : 900, essential: false }), expect.objectContaining({ localityNavigation: expect.any(Number) })));
      expect((screen.getByRole('radio', { name: 'Últimas 72 h' }) as HTMLInputElement).checked).toBe(true);
      view.rerender(<ReferenceMap filters={{ ...filters, category: 'weather' }} />);
      expect(map.fitBounds).toHaveBeenCalledOnce();
    });
  }

  it('fits all enabled localities after clearing a selection without fitting the initial default', async () => {
    const secondId = '38d226e9-0641-44c9-9cc4-5e367c89e680';
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [{ id: localityId, name: 'Santo Tomé', bounds: [-60.86, -31.71, -60.73, -31.59] }, { id: secondId, name: 'Santa Fe', bounds: [-60.78, -31.75, -60.42, -31.55] }] })
      : response({ cells: [{ cell, count: 2 }] }));
    render(<ReferenceMap />);
    const map = await loadMap();
    expect(map.fitBounds).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: localityId } });
    await waitFor(() => expect(map.fitBounds).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: '' } });
    await waitFor(() => expect(map.fitBounds).toHaveBeenLastCalledWith([[-60.86, -31.75], [-60.42, -31.55]], expect.anything(), expect.anything()));
  });
  it('applies new heat and click ranges without a delayed radius transition', async () => {
    render(<ReferenceMap />);
    const map = await loadMap();
    expect(map.addLayer.mock.calls[0]?.[0]).toMatchObject({ paint: { 'circle-radius-transition': { duration: 0, delay: 0 } } });
    expect(map.addLayer.mock.calls[1]?.[0]).toMatchObject({ paint: { 'circle-radius-transition': { duration: 0, delay: 0 } } });
  });
  it('hides context references throughout a move and until replacement data is ready', async () => {
    render(<ReferenceMap />);
    const map = await loadMap();
    const reference = await screen.findByRole('button', { name: /Tránsito · 2 avisos en esta zona · Sin determinar/ });
    reference.focus();
    act(() => map.handlers.movestart!());
    expect(screen.queryByRole('button', { name: /avisos en esta zona/ })).toBeNull();
    expect(document.activeElement).toBe(map.getCanvas());
    let resolve: ((response: Response) => void) | undefined;
    let commit: (() => void) | undefined;
    map.sources['kpaso-heatmap']!.setData.mockImplementationOnce(() => new Promise<void>((done) => { commit = done; }));
    fetchMock.mockImplementation(() => new Promise<Response>((done) => { resolve = done; }));
    act(() => map.handlers.moveend!());
    await waitFor(() => expect(heatmapRequests()).toHaveLength(2));
    expect(screen.queryByRole('button', { name: /avisos en esta zona/ })).toBeNull();
    await act(async () => resolve!(response({ cells: [{ cell, count: 3 }] })));
    expect(screen.queryByRole('button', { name: /avisos en esta zona/ })).toBeNull();
    await act(async () => commit!());
    await screen.findByRole('button', { name: /Tránsito · 3 avisos en esta zona · Sin determinar/ });
  });
  it('requests the settled viewport immediately without an extra debounce delay', async () => {
    vi.useFakeTimers();
    render(<ReferenceMap />);
    const map = await loadMap();
    act(() => map.handlers.moveend!());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(heatmapRequests()).toHaveLength(2);
  });
  it('resizes the canvas when its container changes and disconnects on unmount', async () => {
    let notify: ResizeObserverCallback | undefined;
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { notify = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    const view = render(<ReferenceMap />);
    const map = await loadMap();
    expect(observe).toHaveBeenCalledWith(map.container);
    act(() => notify!([], {} as ResizeObserver));
    expect(map.resize).toHaveBeenCalled();
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  });
  it('queries the visible area and renders only approximate cell counts', async () => {
    render(<ReferenceMap />);
    const map = await loadMap();

    expect(new URL(heatmapRequests()[0]!, 'http://localhost').searchParams.get('bbox')).toBe('-60.8,-31.7,-60.6,-31.5');
    expect(new URL(heatmapRequests()[0]!, 'http://localhost').searchParams.get('hours')).toBe('24');
    expect(map.addSource).toHaveBeenCalledWith('kpaso-heatmap', expect.objectContaining({ type: 'geojson' }));
    expect(map.addLayer.mock.calls[0]?.[0]).toMatchObject({ id: 'kpaso-heatmap', type: 'circle' });
    expect(map.addLayer.mock.calls[0]?.[0]).toMatchObject({ paint: { 'circle-color': ['get', 'color'] } });
    expect(map.addLayer).toHaveBeenCalledTimes(2);
    expect(map.addLayer.mock.calls[0]?.[1]).toBe('map-labels');
    expect(map.sources['kpaso-heatmap']!.setData).toHaveBeenCalledWith(expect.objectContaining({
      type: 'FeatureCollection',
      features: [expect.objectContaining({ geometry: expect.objectContaining({ type: 'Point' }), properties: expect.objectContaining({ count: 2 }) })],
    }));
    expect(screen.getByText('2 avisos en 1 zona visible')).toBeTruthy();
    expect(screen.getByText('Ubicación aproximada · 250 m')).toBeTruthy();
    expect(screen.getByText('Gravedad estimada')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Escala del área visible' })).toBeTruthy();
  });

  it('shows the total notices represented by visible aggregate zones', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [] })
      : response({ cells: [{ cell, count: 120000 }, { cell, count: 80000 }] }));
    render(<ReferenceMap />);
    await loadMap();

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('200.000 avisos en 2 zonas visibles'));
  });

  it('opens a pinned zone popup from the keyboard and sends exact zone filters', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input).startsWith('/api/v1/events?')
      ? response({ items: [], nextCursor: null })
      : String(input) === '/api/v1/localities' ? response({ items: [] }) : response({ cells: [{ cell, count: 2 }] }));
    const explore = vi.fn();
    render(<ReferenceMap onExploreZone={explore} />);
    const map = await loadMap();
    await screen.findByText('2 avisos en 1 zona visible');
    fireEvent.keyDown(map.getCanvas(), { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: 'Avisos de esta zona' })).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => String(path).includes('zone=250%3A0%3A1'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Ver avisos de esta zona' }));
    expect(explore).toHaveBeenCalledWith('250:0:1');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not open on hover and refreshes a clicked popup on live updates', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input).startsWith('/api/v1/events?')
      ? response({ items: [], nextCursor: null })
      : String(input) === '/api/v1/localities' ? response({ items: [] }) : response({ cells: [{ cell, count: 2 }] }));
    const view = render(<ReferenceMap />);
    const map = await loadMap();
    act(() => map.handlers.mousemove!({ point: { x: 200, y: 200 } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.queryByRole('dialog', { name: 'Avisos de esta zona' })).toBeNull();
    expect(fetchMock.mock.calls.filter(([path]) => String(path).includes('/api/v1/events?'))).toHaveLength(0);
    act(() => map.handlers.click!({ point: { x: 200, y: 200 } }));
    await act(async () => {});
    const panel = screen.getByRole('dialog', { name: 'Avisos de esta zona' });
    act(() => map.handlers.mouseout!());
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(panel.isConnected).toBe(true);
    const before = fetchMock.mock.calls.filter(([path]) => String(path).includes('/api/v1/events?')).length;
    view.rerender(<ReferenceMap heatmapRevision={1} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(fetchMock.mock.calls.filter(([path]) => String(path).includes('/api/v1/events?')).length).toBeGreaterThan(before);
  });

  it('updates the query for filters and after the map finishes moving', async () => {
    render(<ReferenceMap />);
    const map = await loadMap();

    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: localityId } });
    fireEvent.click(screen.getByRole('radio', { name: 'Filtrar por Tránsito' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Últimas 72 h' }));
    await waitFor(() => expect(heatmapRequests()).toHaveLength(2));
    const filtered = new URL(heatmapRequests()[1]!, 'http://localhost').searchParams;
    expect(filtered.get('localityId')).toBe(localityId);
    expect(filtered.get('category')).toBe('traffic');
    expect(filtered.get('hours')).toBe('72');

    map.bounds = { west: -60.5, south: -31.6, east: -60.4, north: -31.5 };
    act(() => map.handlers.moveend!());
    await waitFor(() => expect(heatmapRequests()).toHaveLength(3));
    expect(new URL(heatmapRequests()[2]!, 'http://localhost').searchParams.get('bbox')).toBe('-60.5,-31.6,-60.4,-31.5');
  });

  it('explains an empty result without hiding the basemap', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [] })
      : response({ cells: [] }));
    render(<ReferenceMap />);
    await loadMap();

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Sin avisos para estos filtros.'));
    expect(screen.queryByText('Gravedad estimada')).toBeNull();
    expect(screen.queryByText('12')).toBeNull();
    expect(screen.getByRole('region', { name: /Mapa de avisos aproximados/ })).toBeTruthy();
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('does not offer a misleading zoom action when an obsolete API rejects density', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [] })
      : response({ error: { code: 'VIEWPORT_TOO_DENSE', message: 'The viewport contains too many cells.' } }, 422));
    render(<ReferenceMap />);
    const map = await loadMap();

    expect(screen.getByRole('alert').textContent).toContain('No pudimos actualizar esta zona.');
    expect(screen.queryByRole('button', { name: 'Acercar el mapa' })).toBeNull();
    expect(map.zoomIn).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: /Mapa de avisos aproximados/ })).toBeTruthy();
  });

  it('keeps the basemap available and retries a failed heatmap request', async () => {
    vi.useFakeTimers();
    let shouldFail = true;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/localities') return response({ items: [] });
      if (shouldFail) return response({ error: { code: 'TEMPORARILY_UNAVAILABLE' } }, 503);
      return response({ cells: [{ cell, count: 1 }] });
    });
    render(<ReferenceMap />);
    const map = await loadMap();

    expect(screen.getByRole('alert').textContent).toContain('Avisos del mapa no disponibles.');
    expect(screen.getByRole('region', { name: /Mapa de avisos aproximados/ })).toBeTruthy();
    shouldFail = false;
    expect(screen.queryByRole('button', { name: 'Reintentar avisos' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(heatmapRequests()).toHaveLength(2);
    expect(map.sources['kpaso-heatmap']!.setData).toHaveBeenLastCalledWith(expect.objectContaining({
      features: [expect.objectContaining({ properties: expect.objectContaining({ count: 1 }) })],
    }));
  });

  it('reports transient API failures to the shared view without local error copies', async () => {
    const reportAvailability = vi.fn();
    fetchMock.mockImplementation(async () => response({}, 503));
    render(<ReferenceMap onReadAvailabilityChange={reportAvailability} />);
    await loadMap();

    await waitFor(() => expect(reportAvailability).toHaveBeenCalledWith('localities', true));
    expect(reportAvailability).toHaveBeenCalledWith('heatmap', true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Localidades no disponibles.')).toBeNull();
  });

  it('waits for the API retry delay after temporary unavailability', async () => {
    vi.useFakeTimers();
    let requests = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [] })
      : ++requests === 1 ? response({ error: { code: 'TEMPORARILY_UNAVAILABLE' } }, 503, 8) : response({ cells: [] }));
    render(<ReferenceMap />);
    await loadMap();

    expect(screen.getByRole('alert').textContent).toContain('8 s.');
    await act(async () => { await vi.advanceTimersByTimeAsync(7600); });
    expect(heatmapRequests()).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(heatmapRequests()).toHaveLength(2);
  });

  it('explains locality unavailability and recovers on a live refresh without a retry button', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ error: { code: 'TEMPORARILY_UNAVAILABLE' } }, 503)
      : response({ cells: [] }));
    const view = render(<ReferenceMap />);
    await loadMap();

    expect(screen.getByRole('combobox', { name: 'Localidad' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar localidades' })).toBeNull();
    expect(screen.getByText('Localidades no disponibles.')).toBeTruthy();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? response({ items: [{ id: localityId, name: 'Santa Fe' }] })
      : response({ cells: [] }));
    view.rerender(<ReferenceMap heatmapRevision={1} />);
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Localidad' }) as HTMLSelectElement).disabled).toBe(false));
  });

  it('does not let an aborted heatmap response replace the current filter result', async () => {
    let resolveFirstRequest: ((value: Response) => void) | undefined;
    let requestCount = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/localities') return Promise.resolve(response({ items: [] }));
      requestCount += 1;
      if (requestCount === 1) return new Promise((resolve) => { resolveFirstRequest = resolve; });
      return Promise.resolve(response({ cells: [{ cell, count: 1 }] }));
    });
    render(<ReferenceMap />);
    const map = await loadMap();

    fireEvent.click(screen.getByRole('radio', { name: 'Filtrar por Tránsito' }));
    await waitFor(() => expect(heatmapRequests()).toHaveLength(2));
    expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    await waitFor(() => expect(map.sources['kpaso-heatmap']!.setData).toHaveBeenLastCalledWith(expect.objectContaining({
      features: [expect.objectContaining({ properties: expect.objectContaining({ count: 1 }) })],
    })));

    await act(async () => {
      resolveFirstRequest?.(response({ cells: [{ cell, count: 9 }] }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(map.sources['kpaso-heatmap']!.setData).toHaveBeenLastCalledWith(expect.objectContaining({
      features: [expect.objectContaining({ properties: expect.objectContaining({ count: 1 }) })],
    }));
  });

  it('keeps the current heatmap visible while a live refresh is pending', async () => {
    let resolveRefresh: ((value: Response) => void) | undefined;
    const { rerender } = render(<ReferenceMap heatmapRevision={0} />);
    const map = await loadMap();
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('2 avisos en 1 zona visible'));
    const source = map.sources['kpaso-heatmap']!;
    source.setData.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? Promise.resolve(response({ items: [{ id: localityId, name: 'Santa Fe' }] }))
      : new Promise<Response>((resolve) => { resolveRefresh = resolve; }));

    rerender(<ReferenceMap heatmapRevision={1} />);
    await waitFor(() => expect(heatmapRequests()).toHaveLength(2));

    expect(source.setData).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('Actualizando avisos');

    await act(async () => resolveRefresh?.(response({ cells: [{ cell, count: 3 }] })));
    await waitFor(() => expect(source.setData).toHaveBeenCalledWith(expect.objectContaining({
      features: [expect.objectContaining({ properties: expect.objectContaining({ count: 3 }) })],
    })));
  });

  it('does not request public heatmap data while selecting a publication location', async () => {
    render(<ReferenceMap onLocationSelect={vi.fn()} />);
    await act(async () => {});
    act(() => maps.instances[0]!.handlers['style.load']!());

    expect(heatmapRequests()).toHaveLength(0);
    expect(screen.queryByRole('radiogroup', { name: 'Filtrar por tema' })).toBeNull();
  });

  it('keeps the severity legend and cell data when a live refresh fails', async () => {
    const view = render(<ReferenceMap />);
    const map = await loadMap();
    await screen.findByText('2 avisos en 1 zona visible');
    expect(screen.getByText('Precaución', { exact: true })).toBeTruthy();
    expect(screen.getByText('Crítica')).toBeTruthy();
    map.sources['kpaso-heatmap']!.setData.mockClear();
    fetchMock.mockImplementation(async () => response({}, 503));
    view.rerender(<ReferenceMap heatmapRevision={1} />);
    await screen.findByRole('alert');
    expect(screen.getByText('Precaución', { exact: true })).toBeTruthy();
    expect(screen.getByText('Crítica')).toBeTruthy();
    expect(screen.getByText('Mostrando la última actualización.')).toBeTruthy();
    expect(map.sources['kpaso-heatmap']!.setData).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Reintentar/ })).toBeNull();
  });
});
