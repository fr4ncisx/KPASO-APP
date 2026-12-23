import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import styles from './App.module.css';
import { PublicationForm } from './features/events/PublicationForm.tsx';
import { useLiveUpdates } from './features/events/use-live-updates.ts';

const appFixture = vi.hoisted(() => ({ heatmapUnavailable: false, recoverMap: null as (() => void) | null }));

vi.mock('./features/events/use-live-updates.ts', () => ({
  useLiveUpdates: vi.fn(() => ({ listRevision: 0, heatmapRevision: 0 })),
}));

vi.mock('./features/map/ReferenceMap.tsx', async () => {
  const { useEffect } = await import('react');
  return {
    ReferenceMap: ({
      onLocationSelect,
      onRequestLocation,
      locating,
      disabled,
      onReadAvailabilityChange,
    }: {
      onLocationSelect?: (location: { longitude: number; latitude: number }) => void;
      onRequestLocation?: () => void;
      locating?: boolean;
      disabled?: boolean;
      onReadAvailabilityChange?: (resource: string, unavailable: boolean) => void;
    }) => {
      useEffect(() => {
        if (appFixture.heatmapUnavailable) {
          onReadAvailabilityChange?.('heatmap', true);
          appFixture.recoverMap = () => {
            onReadAvailabilityChange?.('heatmap', false);
            onReadAvailabilityChange?.('events', false);
          };
        }
      }, [onReadAvailabilityChange]);
      return <div role="region" aria-label={onLocationSelect ? 'Mapa para elegir el punto del aviso' : 'Mapa de referencia'} aria-disabled={disabled || undefined}>
        <p>Mapa de referencia</p>
        {onLocationSelect && <button type="button" onClick={() => onLocationSelect({ longitude: -60.7, latitude: -31.63 })} disabled={disabled}>Elegir punto en el mapa</button>}
        {onRequestLocation && <button type="button" onClick={onRequestLocation} disabled={disabled || locating} aria-label="Usar mi ubicación actual">Ubicación</button>}
      </div>;
    },
  };
});

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  appFixture.heatmapUnavailable = false;
  appFixture.recoverMap = null;
  vi.mocked(useLiveUpdates).mockReturnValue({ listRevision: 0, heatmapRevision: 0 });
});

describe('community navigation', () => {
  it('offers one publication action without redundant location or cancellation controls', () => {
    render(<PublicationForm onBack={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Elegir el centro del mapa' })).toBeNull();
    expect(screen.getByText('Marcá dónde ocurrió. Publicamos una zona aproximada.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Publicar aviso' })).toHaveLength(1);
  });
  it('renders the editorial home page on / with navigation to /map and /publish', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items: [], nextCursor: null }), {
      headers: { 'content-type': 'application/json' },
    }))));

    render(<App />);
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    expect(within(navigation).getByRole('link', { name: 'Inicio' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 1, name: 'Mirá qué pasa cerca y ayudá a mantenerlo al día' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Explorar el mapa' }).getAttribute('href')).toBe('/map');
    expect(within(navigation).getByRole('link', { name: 'Cómo funciona' }).getAttribute('href')).toBe('/help');
    fireEvent.click(within(navigation).getByRole('button', { name: 'Información' }));
    expect(within(navigation).getByRole('link', { name: /Privacidad/ }).getAttribute('href')).toBe('/privacy');
    expect(within(navigation).getByRole('link', { name: /Normas de uso/ }).getAttribute('href')).toBe('/terms');
  });

  it('opens the map on /map from the global navigation without a preview label', () => {
    window.history.replaceState(null, '', '/map');
    render(<App />);
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    expect(within(navigation).getByRole('link', { name: 'Mapa' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 1, name: '¿Qué pasa cerca?' })).toBeTruthy();
    expect(screen.getByText('Explorá los avisos de tu comunidad en Santa Fe, Santo Tomé y alrededores. Indicá si siguen o ya pasaron.')).toBeTruthy();
    expect(within(navigation).getByRole('link', { name: 'Cómo funciona' }).getAttribute('href')).toBe('/help');
    expect(screen.queryByText('Entre vecinos')).toBeNull();
    expect(screen.getByText('Mapa de referencia')).toBeTruthy();
    expect(screen.queryByText('Vista previa')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Avisos recientes' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Saltar al contenido' }).getAttribute('href')).toBe('#content');
  });

  it('keeps the selected route so reload and browser history restore the view', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items: [], nextCursor: null }), {
      headers: { 'content-type': 'application/json' },
    }))));

    const firstMount = render(<App />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Navegación principal' })).getByRole('link', { name: 'Avisos' }));
    expect(window.location.pathname).toBe('/events');
    firstMount.unmount();

    const restoredList = render(<App />);
    expect(within(screen.getByRole('navigation', { name: 'Navegación principal' })).getByRole('link', { name: 'Avisos' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('link', { name: 'Publicar un aviso' }));
    expect(window.location.pathname).toBe('/publish');
    restoredList.unmount();

    render(<App />);
    expect(screen.getByRole('heading', { name: 'Publicar un aviso' })).toBeTruthy();
    act(() => {
      window.history.pushState(null, '', '/events');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(within(screen.getByRole('navigation', { name: 'Navegación principal' })).getByRole('link', { name: 'Avisos' }).getAttribute('aria-current')).toBe('page');
  });

  it('does not show an SSE warning when HTTP data is available', async () => {
    window.history.replaceState(null, '', '/map');
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve(new Response(JSON.stringify(
      String(input) === '/api/v1/localities' ? { items: [] } : { items: [], nextCursor: null },
    ), { headers: { 'content-type': 'application/json' } })));
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sin avisos en las últimas 24 h.' })).toBeTruthy();
    expect(screen.queryByText(/Sin conexión en tiempo real/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('blocks the public shell during a critical map outage and restores it on recovery', async () => {
    window.history.replaceState(null, '', '/map');
    appFixture.heatmapUnavailable = true;
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve(new Response(JSON.stringify(
      String(input) === '/api/v1/localities' ? { items: [] } : { items: [], nextCursor: null },
    ), { headers: { 'content-type': 'application/json' } })));
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    const outage = await screen.findByRole('alert');
    expect(outage.textContent).toContain('Error');
    expect(outage.textContent).not.toContain('Error 503');
    expect(outage.textContent).toContain('No podemos cargar los avisos ahora');
    const shell = document.getElementById('top');
    expect(shell?.hasAttribute('inert')).toBe(true);
    expect(shell?.getAttribute('aria-hidden')).toBe('true');
    expect(shell?.className).toContain('pageUnavailable');
    expect(screen.getByRole('navigation', { name: 'Navegación principal' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Privacidad' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole('link', { name: 'Cómo funciona' }).length).toBeGreaterThanOrEqual(1);
    expect(document.activeElement).toBe(outage);
    act(() => appFixture.recoverMap?.());
    expect(await screen.findByRole('navigation', { name: 'Navegación principal' })).toBeTruthy();
    expect(document.activeElement).toBe(document.getElementById('content'));
  });

  it('keeps the page available when only the optional locality catalog fails', async () => {
    window.history.replaceState(null, '', '/map');
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'TEMPORARILY_UNAVAILABLE' } }), { status: 503, headers: { 'content-type': 'application/json' } }))
      : Promise.resolve(new Response(JSON.stringify({ items: [], nextCursor: null }), { headers: { 'content-type': 'application/json' } })));
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    expect(await screen.findByRole('navigation', { name: 'Navegación principal' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Sin avisos en las últimas 24 h.' })).toBeTruthy();
  });

  it('keeps definitive filter errors next to the list', async () => {
    window.history.replaceState(null, '', '/map');
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: { code: 'INVALID_FILTER' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    }))));

    render(<App />);

    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron aplicar estos filtros.');
    expect(screen.queryByText('No pudimos actualizar los datos. Reintentamos automáticamente.')).toBeNull();
  });

  it('keeps Retry-After guidance local to rate-limited reads', async () => {
    window.history.replaceState(null, '', '/map');
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '8' },
    }))));

    render(<App />);

    expect((await screen.findByRole('alert')).textContent).toContain('Volveremos a consultar en 8 s.');
    expect(screen.queryByText('No pudimos actualizar los datos. Reintentamos automáticamente.')).toBeNull();
  });

  it('switches to the live list and returns to the map', async () => {
    window.history.replaceState(null, '', '/map');
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => Promise.resolve(new Response(JSON.stringify(
      String(input) === '/api/v1/localities' ? { items: [] } : { items: [], nextCursor: null },
    ), { headers: { 'content-type': 'application/json' } }))));

    render(<App />);
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('link', { name: 'Avisos' }));
    expect(screen.queryByText('Mapa de referencia')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Avisos de la comunidad' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Sin avisos en las últimas 24 h.' })).toBeTruthy();
    expect(within(navigation).getByRole('link', { name: 'Avisos' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(navigation).getByRole('link', { name: 'Mapa' }));
    expect(screen.getByText('Mapa de referencia')).toBeTruthy();
  });

  it('explains publication availability without exposing a fake form', () => {
    window.history.replaceState(null, '', '/map');
    render(<App />);
    const publish = screen.getByRole('link', { name: 'Publicar un aviso' });
    expect(publish.hasAttribute('aria-pressed')).toBe(false);
    fireEvent.click(publish);
    expect(within(screen.getByRole('banner', { name: 'Encabezado de KPASÓ' })).queryByRole('link', { name: 'Publicar un aviso' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Publicar un aviso' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Título' })).toBeTruthy();
  });

  it('returns through the existing map navigation without a cancel action', () => {
    window.history.replaceState(null, '', '/map');
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: 'Publicar un aviso' }));
    const navigation = within(screen.getByRole('navigation', { name: 'Navegación principal' }));
    navigation.getByRole('link', { name: 'Mapa' }).focus();
    fireEvent.click(navigation.getByRole('link', { name: 'Mapa' }));
    expect(window.location.pathname).toBe('/map');
  });

  it('uses the vector community logo and keeps the footer guidance visible', () => {
    render(<App />);
    expect(screen.getAllByRole('img', { name: 'KPASÓ' })).toHaveLength(2);
    for (const image of screen.getAllByRole('img', { name: 'KPASÓ' })) {
      expect(image.getAttribute('src')).toBe('/brand/kpaso-wordmark.svg');
    }
    expect(screen.queryByText('Acerca de KPASÓ')).toBeNull();
    const footer = screen.getByRole('contentinfo');
    expect(within(footer).queryAllByRole('button')).toHaveLength(0);
    expect(within(footer).getByRole('link', { name: 'Privacidad' }).getAttribute('href')).toBe('/privacy');
    expect(within(footer).getByRole('link', { name: 'Normas de uso' }).getAttribute('href')).toBe('/terms');
    expect(within(footer).getByRole('link', { name: 'Cómo funciona' }).getAttribute('href')).toBe('/help');
    expect(within(footer).queryByText('Equipo')).toBeNull();
    expect(within(footer).queryByRole('link', { name: 'Acceso de moderación' })).toBeNull();
    expect(footer.textContent).toContain('No reemplaza a los servicios de emergencia.');
    expect(screen.getByRole('link', {
      name: 'Cartografía © OpenStreetMap contributors · ODbL',
    }).getAttribute('href')).toBe('https://www.openstreetmap.org/copyright');
    expect(screen.queryByRole('link', { name: 'Volver arriba' })).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Navegación del pie' })).toBeTruthy();
  });
});

describe('publication form', () => {
  it('guides a title-only notice without a separate description or redundant location note', () => {
    render(<PublicationForm onBack={vi.fn()} />);

    expect(screen.getByPlaceholderText('Ej.: Corte de luz')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Descripción' })).toBeNull();
    expect(screen.queryByText('Mostraremos el barrio solo cuando podamos identificarlo con claridad.')).toBeNull();
  });
});

describe('publication form', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps privacy guidance next to location selection without repeating the neighborhood note', () => {
    render(<PublicationForm onBack={vi.fn()} />);

    expect(screen.getByText('Marcá dónde ocurrió. Publicamos una zona aproximada.')).toBeTruthy();
    expect(screen.queryByText('Mostraremos el barrio solo cuando podamos identificarlo con claridad.')).toBeNull();
    expect(screen.queryByText(/Los barrios todavía no están disponibles/)).toBeNull();
  });

  it('publishes a selected location and shows only the approximate locality', async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => success({
      coords: { latitude: -31.63, longitude: -60.7 } as GeolocationCoordinates,
    } as GeolocationPosition));
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      event: {
        id: 'c50fd3f8-0b45-4e2d-98e7-4bfb80b9b329',
        createdAt: '2026-10-19T12:00:00.000Z',
        category: 'public_services',
        locality: { name: 'Santa Fe', accuracy: 'approximate' },
        neighborhood: null,
      },
    }), { status: 201, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublicationForm onBack={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Usar mi ubicación actual' }));
    expect(await screen.findByText('Ubicación elegida.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    const successHeading = await screen.findByRole('heading', { level: 1, name: 'Aviso publicado' });
    await waitFor(() => expect(document.activeElement).toBe(successHeading));
    expect(screen.getByText('Santa Fe').parentElement?.textContent).toBe('Zona aproximada: Santa Fe');
    expect(screen.queryByText(/-31\.63|-60\.7/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      title: 'Corte de luz',
      category: 'public_services',
      impactScope: 'block',
      location: { longitude: -60.7, latitude: -31.63 },
    });
  });

  it('keeps the form when publication outcome is uncertain and does not retry automatically', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: (success: PositionCallback) => success({
        coords: { latitude: -31.63, longitude: -60.7 } as GeolocationCoordinates,
      } as GeolocationPosition) },
    });
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Network error'));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublicationForm onBack={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Usar mi ubicación actual' }));
    await screen.findByText('Ubicación elegida.');
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos confirmar si el aviso se publicó. No lo envíes otra vez todavía.');
    expect((screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement).value).toBe('Corte de luz');
    expect((screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('combobox', { name: 'Tipo de aviso' }) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Usar mi ubicación actual' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('region', { name: 'Mapa para elegir el punto del aviso' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Publicación sin confirmar' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('treats an invalid successful response as an uncertain publication', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublicationForm onBack={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos confirmar si el aviso se publicó. No lo envíes otra vez todavía.');
    expect((screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement).value).toBe('Corte de luz');
    expect((screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('combobox', { name: 'Tipo de aviso' }) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Usar mi ubicación actual' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('region', { name: 'Mapa para elegir el punto del aviso' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Publicación sin confirmar' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('explains coverage and rate-limit failures while preserving the draft', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'OUTSIDE_COVERAGE' } }), { status: 422 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
        status: 429,
        headers: { 'retry-after': '10' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublicationForm onBack={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    expect(await screen.findByText('Ese punto queda fuera del área aproximada de KPASÓ. Elegí otra ubicación.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    expect(await screen.findByRole('button', { name: 'Publicar aviso' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Probá de nuevo en 10 segundos.');
    expect((screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement).value).toBe('Corte de luz');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('loads the challenge only when required and resubmits only after explicit confirmation', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: (success: PositionCallback) => success({
        coords: { latitude: -31.63, longitude: -60.7 } as GeolocationCoordinates,
      } as GeolocationPosition) },
    });
    const turnstileRender = vi.fn((_container: HTMLElement, options: { callback: (token: string) => void }) => {
      options.callback('single-use-token');
      return 'widget-1';
    });
    const removeWidget = vi.fn();
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: { render: turnstileRender, remove: removeWidget },
    });
    const published = {
      event: {
        id: 'c50fd3f8-0b45-4e2d-98e7-4bfb80b9b329',
        createdAt: '2026-10-19T12:00:00.000Z',
        category: 'public_services',
        locality: { name: 'Santa Fe', accuracy: 'approximate' },
        neighborhood: null,
      },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'CHALLENGE_REQUIRED' } }), { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(published), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublicationForm onBack={vi.fn()} turnstileSiteKey="public-test-key" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Usar mi ubicación actual' }));
    await screen.findByText('Ubicación elegida.');
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));
    expect(await screen.findByRole('heading', { name: 'Verificación adicional' })).toBeTruthy();
    expect(await screen.findByText('Verificación completada. Podés publicar el aviso.')).toBeTruthy();
    expect(turnstileRender).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Aviso publicado' })).toBeTruthy();
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toMatchObject({ challengeToken: 'single-use-token' });
    expect(removeWidget).toHaveBeenCalledWith('widget-1');
  });

  it('announces an expired challenge with warning styling', async () => {
    let expireChallenge: (() => void) | undefined;
    const turnstileRender = vi.fn((_container: HTMLElement, options: { 'expired-callback': () => void }) => {
      expireChallenge = options['expired-callback'];
      return 'widget-1';
    });
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: { render: turnstileRender, remove: vi.fn() },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'CHALLENGE_REQUIRED' } }), { status: 403 }),
    ));

    render(<PublicationForm onBack={vi.fn()} turnstileSiteKey="public-test-key" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));
    await screen.findByRole('heading', { name: 'Verificación adicional' });
    await waitFor(() => expect(turnstileRender).toHaveBeenCalledOnce());

    await act(async () => expireChallenge?.());
    const expiredMessage = screen.getByText('La verificación venció. Completala otra vez.');
    expect(expiredMessage.className).toBe(styles.challengeExpired);
  });

  it('fails closed when the API requires a challenge but no public site key is configured', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'CHALLENGE_REQUIRED' } }), { status: 403 }),
    ));

    render(<PublicationForm onBack={vi.fn()} turnstileSiteKey="" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    expect(await screen.findByRole('heading', { name: 'Verificación adicional' })).toBeTruthy();
    expect(await screen.findByText('No pudimos abrir la verificación. Intentá más tarde.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar verificación' })).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('recovers a failed verification widget without resubmitting the publication', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'CHALLENGE_REQUIRED' } }), { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    let attempts = 0;
    const renderWidget = vi.fn((_container: HTMLElement, options: { callback: (token: string) => void }) => {
      if (++attempts === 1) throw new Error('Transient widget failure');
      options.callback('synthetic-token');
      return 'widget-recovered';
    });
    Object.defineProperty(window, 'turnstile', { configurable: true, value: { render: renderWidget, remove: vi.fn() } });
    render(<PublicationForm onBack={vi.fn()} turnstileSiteKey="public-test-key" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(renderWidget).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Reintentar verificación' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(renderWidget).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Verificación completada. Podés publicar el aviso.')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(fetchMock).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('shows field guidance and avoids a request until valid text and location are provided', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<PublicationForm onBack={vi.fn()} />);
    const title = screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement;
    expect(title.required).toBe(true);
    expect(title.minLength).toBe(5);
    expect(title.placeholder).toBe('Ej.: Corte de luz');
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));
    expect(screen.getByText('Escribí al menos 5 caracteres.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));
    expect(screen.getByRole('alert').textContent).toContain('Elegí una ubicación');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows choosing the point from the keyboard-accessible map action', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      event: {
        id: 'c50fd3f8-0b45-4e2d-98e7-4bfb80b9b329',
        createdAt: '2026-10-19T12:00:00.000Z',
        category: 'public_services',
        locality: { name: 'Santa Fe', accuracy: 'approximate' },
        neighborhood: { name: 'BARRIO YACIRETA' },
      },
    }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublicationForm onBack={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    expect(screen.getByText('Ubicación elegida.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    await screen.findByRole('heading', { level: 1, name: 'Aviso publicado' });
    expect(screen.getByText('BARRIO YACIRETA · Santa Fe')).toBeTruthy();
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toMatchObject({
      location: { longitude: -60.7, latitude: -31.63 },
    });
  });
});

it('requires an explicit impact scope and sends the choice without changing location privacy', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ event: { id: '8ba43d9b-22ce-4a73-95dd-000000000001', createdAt: new Date().toISOString(), category: 'public_services', impactScope: 'point', locality: { name: 'Santa Fe', accuracy: 'approximate' }, neighborhood: null } }) });
  vi.stubGlobal('fetch', fetchMock);
  render(<PublicationForm onBack={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Semáforo fuera de servicio' } });
  fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
  fireEvent.click(screen.getByRole('button', { name: /^Publicar aviso$/ }));
  expect(screen.getByText('Elegí el alcance del aviso.')).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'point' } });
  fireEvent.click(screen.getByRole('button', { name: /^Publicar aviso$/ }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ impactScope: 'point', location: { longitude: -60.7, latitude: -31.63 } });
});

describe('mandatory pre-publication AI review', () => {
  it('does not offer an opt-out control', () => {
    render(<PublicationForm onBack={vi.fn()} />);

    expect(screen.queryByRole('checkbox', { name: /Gemini|análisis/i })).toBeNull();
  });

  it('shows the review state and sends no consent or availability request', async () => {
    let resolvePublication: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      if (String(input) !== '/api/v1/events') throw new Error(`Unexpected request: ${String(input)}`);
      return new Promise<Response>((resolve) => { resolvePublication = resolve; });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<PublicationForm onBack={vi.fn()} />);

    expect(screen.getByText('Antes de publicarse, la IA revisa el título y estima la gravedad. No verifica el hecho.')).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Título' }), { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));
    await waitFor(() => expect(resolvePublication).toBeDefined());

    expect(screen.getByText('Revisando las normas y estimando la gravedad…').getAttribute('role')).toBe('status');
    expect(screen.getByRole('button', { name: 'Revisando el aviso…' }).hasAttribute('disabled')).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(payload).not.toHaveProperty('moderationAiConsent');
    await act(async () => resolvePublication?.(new Response(JSON.stringify({ event: {
      id: 'c50fd3f8-0b45-4e2d-98e7-4bfb80b9b329',
      createdAt: '2026-10-19T12:00:00.000Z',
      category: 'public_services',
      impactScope: 'block',
      locality: { name: 'Santa Fe', accuracy: 'approximate' },
      neighborhood: null,
    } }), { status: 201, headers: { 'content-type': 'application/json' } })));
    await screen.findByRole('heading', { level: 1, name: 'Aviso publicado' });
  });

  it('keeps the draft when AI rejects the notice', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'MODERATION_REJECTED' } }), {
      status: 422, headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    render(<PublicationForm onBack={vi.fn()} />);
    const title = screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    expect((await screen.findByRole('alert')).textContent).toContain('El aviso no se aprobó');
    expect(title.value).toBe('Corte de luz');
  });

  it('keeps the draft and does not claim publication when AI is unavailable', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'MODERATION_UNAVAILABLE' } }), {
      status: 503, headers: { 'content-type': 'application/json', 'retry-after': '30' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    render(<PublicationForm onBack={vi.fn()} />);
    const title = screen.getByRole('textbox', { name: 'Título' }) as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'Corte de luz' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'public_services' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alcance del aviso' }), { target: { value: 'block' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elegir punto en el mapa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar aviso' }));

    expect((await screen.findByRole('alert')).textContent).toContain('No se publicó');
    expect(title.value).toBe('Corte de luz');
  });
});
