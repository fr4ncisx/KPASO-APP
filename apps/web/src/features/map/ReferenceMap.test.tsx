import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReferenceMap } from './ReferenceMap.tsx';

type MockMapHandler = (event?: { lngLat: { lng: number; lat: number } }) => void;

const maps = vi.hoisted(() => ({
  instances: [] as {
    style: string;
    handlers: Record<string, MockMapHandler>;
    emit: (event: string) => void;
    remove: ReturnType<typeof vi.fn>;
    container: HTMLElement;
    getCenter: () => { lng: number; lat: number };
    getCanvas: () => HTMLCanvasElement;
    sources: Record<string, { setData: ReturnType<typeof vi.fn> }>;
    addSource: ReturnType<typeof vi.fn>;
    addLayer: ReturnType<typeof vi.fn>;
    getSource: ReturnType<typeof vi.fn>;
    easeTo: ReturnType<typeof vi.fn>;
    options: { center: [number, number]; zoom: number };
  }[],
  markers: [] as { position: [number, number] | null; remove: ReturnType<typeof vi.fn> }[],
}));

vi.mock('maplibre-gl', async () => ({
  MercatorCoordinate: (await vi.importActual<typeof import('maplibre-gl')>('maplibre-gl')).MercatorCoordinate,
  setWorkerUrl: vi.fn(),
  Map: class {
    handlers: Record<string, MockMapHandler> = {};
    remove = vi.fn();
    style = '';
    sources: Record<string, { setData: ReturnType<typeof vi.fn> }> = {};
    addSource = vi.fn((id: string) => { this.sources[id] = { setData: vi.fn().mockResolvedValue(undefined) }; });
    addLayer = vi.fn();
    getSource = vi.fn((id: string) => this.sources[id]);
    getCenter() { return { lng: -60.72, lat: -31.64 }; }
    getBounds() { return { getWest: () => -60.8, getSouth: () => -31.7, getEast: () => -60.6, getNorth: () => -31.5 }; }
    getStyle() { return { layers: [] }; }
    zoomIn = vi.fn();
    easeTo = vi.fn();
    container: HTMLElement;
    options: { center: [number, number]; zoom: number };
    constructor(options: { container: HTMLElement; center: [number, number]; zoom: number }) {
      this.container = options.container;
      this.options = { center: options.center, zoom: options.zoom };
      maps.instances.push(this);
    }
    setStyle(style: string) { this.style = style; }
    on(event: string, handler: MockMapHandler) { this.handlers[event] = handler; }
    emit(event: string) { this.handlers[event]?.(); }
    addControl() {}
    canvas = document.createElement('canvas');
    getCanvas() {
      const canvas = this.canvas;
      canvas.tabIndex = 0;
      canvas.setAttribute('role', 'region');
      this.container.appendChild(canvas);
      return canvas;
    }
  },
  Marker: class {
    position: [number, number] | null = null;
    remove = vi.fn();
    constructor() { maps.markers.push(this); }
    setLngLat(position: [number, number]) { this.position = position; return this; }
    addTo() {
      if (!this.position) throw new Error('Marker must have a position before it is added');
      return this;
    }
  },
  NavigationControl: class {},
}));

beforeEach(async () => {
  await import('maplibre-gl');
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => String(input) === '/api/v1/localities' ? { items: [] } : { cells: [] },
  }) as unknown as Response));
});

afterEach(() => { cleanup(); maps.instances.length = 0; maps.markers.length = 0; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('reference map availability', () => {
  it('uses a light basemap consistent with the community interface', async () => {
    render(<ReferenceMap />);
    await act(async () => {});
    expect(maps.instances[0]!.style).toBe('https://tiles.openfreemap.org/styles/liberty');
  });

  it('opens on Santa Fe at a neighborhood-readable zoom', async () => {
    render(<ReferenceMap />);
    await act(async () => {});
    expect(maps.instances[0]!.options).toEqual({ center: [-60.7, -31.633], zoom: 12.5 });
  });

  it('announces loading, then removes the loading message once ready', async () => {
    render(<ReferenceMap />);
    expect(screen.getByRole('status').textContent).toContain('Cargando');
    await act(async () => {});
    act(() => maps.instances[0]!.handlers['style.load']!());
    expect(screen.queryByText('Cargando el mapa…')).toBeNull();
    expect(screen.getByRole('region', { name: /Mapa de avisos aproximados en Santa Fe, Santo Tomé y localidades cercanas.*teclas \+ y −/ })).toBeTruthy();
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('uses mutually exclusive radio options for the map time range', async () => {
    render(<ReferenceMap />);
    await act(async () => {});
    act(() => maps.instances[0]!.handlers['style.load']!());

    const periodGroup = screen.getByRole('group', { name: 'Período' });
    const period24 = within(periodGroup).getByRole('radio', { name: 'Últimas 24 h' }) as HTMLInputElement;
    const period72 = within(periodGroup).getByRole('radio', { name: 'Últimas 72 h' }) as HTMLInputElement;
    expect(within(periodGroup).getAllByRole('radio')).toHaveLength(2);
    expect(period24.checked).toBe(true);
    expect(period72.checked).toBe(false);
    fireEvent.click(period72);
    expect(period24.checked).toBe(false);
    expect(period72.checked).toBe(true);
  });

  it('returns an individual topic filter to all categories without resetting the period', async () => {
    const onFiltersChange = vi.fn();
    render(<ReferenceMap filters={{ category: 'traffic', localityId: '', hours: '72' }} onFiltersChange={onFiltersChange} />);
    await act(async () => {});
    act(() => maps.instances[0]!.handlers['style.load']!());

    expect((screen.getByRole('radio', { name: 'Últimas 72 h' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Mostrar todas las categorías' }));
    expect(onFiltersChange).toHaveBeenCalledWith({ category: '', localityId: '', hours: '72' });
  });

  it('shows locality and the topic filter without waiting for the map style', () => {
    const onFiltersChange = vi.fn();
    render(<ReferenceMap filters={{ category: '', localityId: '', hours: '72' }} onFiltersChange={onFiltersChange} />);

    expect(screen.getByRole('combobox', { name: 'Localidad' }).getAttribute('data-slot')).toBe('native-select');
    const topicGroup = screen.getByRole('radiogroup', { name: 'Tipo de aviso' });
    const traffic = within(topicGroup).getByRole('radio', { name: 'Filtrar por Tránsito' }) as HTMLInputElement;
    expect(traffic.checked).toBe(false);
    fireEvent.click(traffic);
    expect(onFiltersChange).toHaveBeenCalledWith({ category: 'traffic', localityId: '', hours: '72' });
  });

  it('does not render map topic filters while selecting a publication point', async () => {
    render(<ReferenceMap onLocationSelect={vi.fn()} />);
    await act(async () => {});
    act(() => maps.instances[0]!.handlers['style.load']!());

    expect(screen.queryByRole('combobox', { name: 'Localidad' })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Tipo de aviso' })).toBeNull();
  });

  it('does not show a global filter reset control when a topic is selected', async () => {
    render(<ReferenceMap filters={{ category: 'traffic', localityId: '', hours: '72' }} />);
    await act(async () => {});
    act(() => maps.instances[0]!.handlers['style.load']!());

    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).toBeNull();
  });

  it('keeps the map available after a tile error', async () => {
    const reportAvailability = vi.fn();
    render(<ReferenceMap onReadAvailabilityChange={reportAvailability} />);
    await act(async () => {});
    const map = maps.instances[0]!;
    act(() => map.handlers['style.load']!());
    act(() => map.emit('error'));

    expect(map.remove).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: /Mapa de avisos aproximados/ })).toBeTruthy();
    expect(reportAvailability).not.toHaveBeenCalledWith('basemap', true);
  });

  it('blocks the parent page after map startup times out and recovers automatically', async () => {
    const reportAvailability = vi.fn();
    vi.useFakeTimers();
    render(<ReferenceMap onReadAvailabilityChange={reportAvailability} />);
    await act(async () => {});
    const failedMap = maps.instances[0]!;
    act(() => vi.advanceTimersByTime(15_000));
    expect(screen.getByRole('alert').textContent).toContain('No pudimos cargar el mapa');
    expect(failedMap.remove).toHaveBeenCalledOnce();
    expect(reportAvailability).toHaveBeenCalledWith('basemap', true);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(maps.instances).toHaveLength(2);
    act(() => maps.instances[1]!.handlers['style.load']!());
    expect(reportAvailability).toHaveBeenCalledWith('basemap', false);
    expect(screen.queryByRole('alert')).toBeNull();
    vi.useRealTimers();
  });

  it('offers location recovery when the picker map fails', async () => {
    vi.useFakeTimers();
    render(<ReferenceMap onLocationSelect={vi.fn()} />);
    await act(async () => {});
    act(() => vi.advanceTimersByTime(15_000));
    expect(screen.getByText('Podés usar tu ubicación actual. El mapa se recuperará automáticamente.')).toBeTruthy();
    expect(screen.queryByText(/abrí la vista Lista/)).toBeNull();
  });

  it('does not submit a parent form when retrying the map', async () => {
    const onSubmit = vi.fn();
    render(<form onSubmit={(event) => { event.preventDefault(); onSubmit(); }}><ReferenceMap onLocationSelect={vi.fn()} /></form>);
    await act(async () => {});
    vi.useFakeTimers();
    act(() => vi.advanceTimersByTime(15_000));
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('prevents location changes while publication is pending', async () => {
    const onLocationSelect = vi.fn();
    const view = render(<ReferenceMap onLocationSelect={onLocationSelect} onRequestLocation={vi.fn()} disabled={false} />);
    await act(async () => {});
    const map = maps.instances[0]!;
    act(() => map.handlers['style.load']!());
    view.rerender(<ReferenceMap onLocationSelect={onLocationSelect} onRequestLocation={vi.fn()} disabled />);
    act(() => map.handlers.click!({ lngLat: { lng: -60.7, lat: -31.63 } }));
    expect(onLocationSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(map.getCanvas(), { key: 'Enter' });
    expect(onLocationSelect).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Usar mi ubicación actual' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('keeps an initially locked picker in selection mode without creating public heat layers', async () => {
    const select = vi.fn();
    render(<ReferenceMap onLocationSelect={select} onRequestLocation={vi.fn()} disabled />);
    await act(async () => {});
    const map = maps.instances[0]!;
    act(() => map.handlers['style.load']!());
    expect(map.addSource).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: /Mapa para elegir el punto del aviso/ })).toBeTruthy();
    fireEvent.keyDown(map.getCanvas(), { key: 'Enter' });
    expect(select).not.toHaveBeenCalled();
  });

  it('stops waiting after fifteen seconds', async () => {
    vi.useFakeTimers();
    render(<ReferenceMap />);
    await act(async () => {});
    act(() => vi.advanceTimersByTime(15_000));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(maps.instances[0]!.remove).toHaveBeenCalledOnce();
  });

  it('releases the map when leaving the view', async () => {
    const result = render(<ReferenceMap />);
    await act(async () => {});
    const map = maps.instances[0]!;
    result.unmount();
    expect(map.remove).toHaveBeenCalledOnce();
  });

  it('does not create a map after unmounting during module loading', async () => {
    const result = render(<ReferenceMap />);
    result.unmount();
    await act(async () => {});
    expect(maps.instances).toHaveLength(0);
  });

  it('selects a clicked point or the visible center and reflects the selected marker', async () => {
    const onLocationSelect = vi.fn();
    const result = render(<ReferenceMap onLocationSelect={onLocationSelect} selectedLocation={null} />);
    await act(async () => {});
    const map = maps.instances[0]!;
    act(() => map.handlers['style.load']!());

    act(() => map.handlers.click!({ lngLat: { lng: -60.7, lat: -31.63 } }));
    expect(onLocationSelect).toHaveBeenCalledWith({ longitude: -60.7, latitude: -31.63 });
    fireEvent.keyDown(map.getCanvas(), { key: 'Enter' });
    expect(onLocationSelect).toHaveBeenLastCalledWith({ longitude: -60.72, latitude: -31.64 });

    result.rerender(<ReferenceMap onLocationSelect={onLocationSelect} selectedLocation={{ longitude: -60.7, latitude: -31.63 }} />);
    expect(maps.markers[0]?.position).toEqual([-60.7, -31.63]);
    expect(screen.getByRole('region', { name: /Mapa para elegir el punto del aviso/ })).toBeTruthy();
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('selects the center with Enter without submitting and recenters an offscreen location', async () => {
    const submit = vi.fn();
    const select = vi.fn();
    const view = render(<form onSubmit={(event) => { event.preventDefault(); submit(); }}><ReferenceMap onLocationSelect={select} /></form>);
    await act(async () => {});
    const map = maps.instances[0]!;
    act(() => map.handlers['style.load']!());
    expect(select).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(map.getCanvas(), { key: 'Enter' })).toBe(false);
    expect(select).toHaveBeenCalledWith({ longitude: -60.72, latitude: -31.64 });
    expect(submit).not.toHaveBeenCalled();
    view.rerender(<form><ReferenceMap onLocationSelect={select} selectedLocation={{ longitude: -61, latitude: -32 }} /></form>);
    expect(map.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [-61, -32] }));
    expect(screen.queryByRole('button', { name: 'Elegir el centro del mapa' })).toBeNull();
    expect(screen.queryByText('Ubicación del aviso')).toBeNull();
  });
});
