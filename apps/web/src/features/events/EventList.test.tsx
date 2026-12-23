import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventList } from './EventList.tsx';
import styles from './EventList.module.css';

const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
      this.querySelector<HTMLElement>('[autofocus]')?.focus();
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
});

afterAll(() => {
  if (originalShowModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShowModal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

const locality = { id: 'e672f4cb-fb6d-499a-a2a2-c8c5963640df', name: 'Santa Fe' };
const event = {
  id: 'd51f38ef-b5dc-48d2-ac3c-89a721cbeee3',
  title: 'Corte de luz en la zona',
  description: 'Varias cuadras están sin suministro desde hace unos minutos.',
  category: 'public_services',
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  expiresAt: new Date(Date.now() + 143 * 60 * 60_000).toISOString(),
  locality: { ...locality, accuracy: 'approximate' },
  neighborhood: null,
  cell: { type: 'Polygon', coordinates: [[[-60.7, -31.6], [-60.69, -31.6], [-60.69, -31.59], [-60.7, -31.59], [-60.7, -31.6]]] },
  voteSummary: { up: 3, down: 1 },
  myVote: 'up',
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function statusWithText(text: string) {
  return screen.getAllByRole('status').find((status) => status.textContent === text);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('event list', () => {
  it('does not leave an empty description block for a title-only notice', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? jsonResponse({ items: [locality] })
      : jsonResponse({ items: [{ ...event, description: '' }], nextCursor: null })));

    render(<EventList />);

    const article = await screen.findByRole('article', { name: event.title });
    expect(article.querySelector(`.${styles.description}`)).toBeNull();
    expect(article.closest('section')?.querySelector('[data-slot="event-skeleton"]')).toBeNull();
  });

  it('shows three placeholders for a slow first page and replaces them with notices', async () => {
    let resolvePage: ((response: Response) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? Promise.resolve(jsonResponse({ items: [] }))
      : new Promise<Response>((resolve) => { resolvePage = resolve; })));

    const view = render(<EventList compact filters={{ category: '', localityId: '', hours: '24' }} onFiltersChange={vi.fn()} />);
    await waitFor(() => expect(resolvePage).toBeDefined());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });

    expect(view.container.querySelectorAll('[data-slot="event-skeleton"]')).toHaveLength(3);
    expect(screen.getByRole('status').textContent).toContain('Cargando avisos…');

    await act(async () => { resolvePage!(jsonResponse({ items: [{ ...event, myVote: null }], nextCursor: null })); });
    expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy();
    expect(view.container.querySelector('[data-slot="event-skeleton"]')).toBeNull();
  });

  it('preserves the selected zone when live updates refresh notices', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/localities') return jsonResponse({ items: [locality] });
      requests.push(url);
      return jsonResponse({ items: [event], nextCursor: null });
    }));
    const filters = { category: '', localityId: '', hours: '24' as const, zone: '250:0:1' };
    const view = render(<EventList filters={filters} onFiltersChange={vi.fn()} refreshRevision={0} />);
    await screen.findByRole('heading', { name: event.title });
    view.rerender(<EventList filters={filters} onFiltersChange={vi.fn()} refreshRevision={1} />);
    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2));
    expect(requests.every((url) => new URL(url, 'http://localhost').searchParams.get('zone') === '250:0:1')).toBe(true);
  });

  it('recovers unavailable localities on a live refresh without a manual retry', async () => {
    let available = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? available ? jsonResponse({ items: [locality] }) : jsonResponse({}, 503)
      : jsonResponse({ items: [], nextCursor: null })));
    const view = render(<EventList refreshRevision={0} />);
    await screen.findByText('Localidades no disponibles.');
    expect(screen.queryByRole('button', { name: 'Reintentar localidades' })).toBeNull();
    available = true;
    view.rerender(<EventList refreshRevision={1} />);
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Localidad' }) as HTMLSelectElement).disabled).toBe(false));
    expect(screen.getByRole('option', { name: 'Santa Fe' })).toBeTruthy();
  });
  it('shows event details and applies locality, category, and period filters', async () => {
    const eventRequests: string[] = [];
    const neighborhoodEvent = { ...event, neighborhood: { name: 'BARRIO YACIRETA' } };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/localities') return jsonResponse({ items: [locality] });
      eventRequests.push(url);
      const params = new URL(url, 'http://127.0.0.1').searchParams;
      return params.has('category') || params.has('localityId')
        ? jsonResponse({ items: [], nextCursor: null })
        : jsonResponse({ items: [neighborhoodEvent], nextCursor: null });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EventList />);

    const periodFilter = screen.getByRole('combobox', {
      name: 'Período',
      description: 'El período muestra los avisos de las últimas horas.',
    });
    expect((periodFilter as HTMLSelectElement).value).toBe('24');
    expect(within(periodFilter).getByRole('option', { name: '24 h' })).toBeTruthy();
    expect(within(periodFilter).getByRole('option', { name: '72 h' })).toBeTruthy();
    expect(within(periodFilter).getByRole('option', { name: '144 h' })).toBeTruthy();

    expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy();
    const article = screen.getByRole('article', { name: event.title });
    expect(within(article).getByText('Servicios públicos')).toBeTruthy();
    expect(screen.getByText('Zona aproximada: BARRIO YACIRETA · Santa Fe')).toBeTruthy();
    expect(screen.getByText('Hace 5 min')).toBeTruthy();
    expect(within(article).getByRole('button', { name: /3 personas indican que sigue ocurriendo/ })).toBeTruthy();
    expect(within(article).getByRole('button', { name: /1 persona indica que ya pasó/ })).toBeTruthy();
    expect(within(article).getByRole('button', { name: /Sigue ocurriendo/ }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: 'traffic' } });
    expect(await screen.findByRole('heading', { name: 'No hay avisos con estos filtros.' })).toBeTruthy();
    await waitFor(() => expect(statusWithText('No hay avisos con estos filtros.')).toBeTruthy());
    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: locality.id } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Período' }), { target: { value: '24' } });

    await waitFor(() => {
      const request = new URL(eventRequests.at(-1)!, 'http://127.0.0.1');
      expect(request.searchParams.get('category')).toBe('traffic');
      expect(request.searchParams.get('localityId')).toBe(locality.id);
      expect(request.searchParams.get('hours')).toBe('24');
    });

    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de aviso' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Localidad' }), { target: { value: '' } });
    expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publicar un aviso' })).toBeNull();
  });

  it('uses shared filters and a compact first page in the map sidebar', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input) === '/api/v1/localities'
      ? jsonResponse({ items: [] })
      : jsonResponse({ items: [{ ...event, myVote: null }], nextCursor: 'next-page' }));
    vi.stubGlobal('fetch', fetchMock);
    const onViewAll = vi.fn();

    render(<EventList
     
      compact
      filters={{ category: 'traffic', localityId: locality.id, hours: '24' }}
      onFiltersChange={vi.fn()}
      onViewAll={onViewAll}
    />);

    expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('limit=3');
    expect(screen.queryByText(event.description)).toBeNull();
    expect(screen.getByRole('button', { name: /Sigue ocurriendo/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reportar aviso' })).toBeTruthy();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('category=traffic');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`localityId=${locality.id}`);
    fireEvent.click(screen.getByRole('button', { name: 'Ver todos los avisos' }));
    expect(onViewAll).toHaveBeenCalledOnce();
  });

  it('updates a reaction only after the server confirms it', async () => {
    const unvotedEvent = { ...event, myVote: null };
    const requests: Array<{ url: string; options: RequestInit | undefined }> = [];
    let confirmVote: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, options?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      if (url.endsWith('/vote')) {
        requests.push({ url, options });
        return new Promise<Response>((resolve) => { confirmVote = resolve; });
      }
      return Promise.resolve(jsonResponse({ items: [unvotedEvent], nextCursor: null }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<EventList />);
    const article = await screen.findByRole('article', { name: event.title });
    const upVote = within(article).getByRole('button', { name: /Sigue ocurriendo/ }) as HTMLButtonElement;
    expect(upVote.type).toBe('button');
    expect(upVote.tabIndex).toBe(0);
    upVote.focus();
    expect(document.activeElement).toBe(upVote);
    expect(upVote.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(upVote);
    fireEvent.click(upVote);

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.options).toMatchObject({
      method: 'PUT',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ value: 'up' }),
    });
    expect(upVote.getAttribute('aria-disabled')).toBe('true');
    expect(upVote.disabled).toBe(false);
    expect(upVote.getAttribute('aria-busy')).toBe('true');
    expect(within(article).queryByText('Actualizando reacción…')).toBeNull();
    expect(within(article).getByRole('button', { name: /3 personas indican que sigue ocurriendo/ })).toBeTruthy();

    confirmVote?.(jsonResponse({ value: 'up', summary: { up: 4, down: 1 } }));

    expect(await within(article).findByRole('button', { name: /4 personas indican que sigue ocurriendo/ })).toBeTruthy();
    expect(within(article).getByRole('button', { name: /Sigue ocurriendo/ }).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(upVote);
    expect(screen.getByText('Marcaste «Sigue». 4 personas indican que sigue ocurriendo; 1 persona indica que ya pasó.')).toBeTruthy();
  });

  it.each([
    { up: 0, down: 4, warning: false },
    { up: 2, down: 3, warning: true },
    { up: 3, down: 2, warning: false },
  ])('shows the validity warning only for five or more reactions with a negative majority', async ({ up, down, warning }) => {
    const scoredEvent = { ...event, voteSummary: { up, down }, myVote: null };
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => Promise.resolve(
      String(input) === '/api/v1/localities'
        ? jsonResponse({ items: [locality] })
        : jsonResponse({ items: [scoredEvent], nextCursor: null }),
    )));

    render(<EventList />);

    const article = await screen.findByRole('article', { name: event.title });
    if (warning) {
      expect(within(article).getByText('La mayoría indica que quizá ya pasó.')).toBeTruthy();
    } else {
      expect(within(article).queryByText('La mayoría indica que quizá ya pasó.')).toBeNull();
    }
    expect(within(article).getByRole('heading', { name: event.title })).toBeTruthy();
  });

  it('shows a rate limit and lets the reader retry after the server delay', async () => {
    let voteRequests = 0;
    const otherEvent = { ...event, id: '03db06b9-9c93-46b1-a13b-5532b8bfe40a', title: 'Agua acumulada en otra calle', myVote: null };
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      if (String(input).endsWith('/vote')) {
        voteRequests += 1;
        return Promise.resolve(voteRequests === 1
          ? new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } })
          : jsonResponse({ value: 'down', summary: { up: 3, down: 2 } }));
      }
      return Promise.resolve(jsonResponse({ items: [{ ...event, myVote: null }, otherEvent], nextCursor: null }));
    }));

    render(<EventList />);
    const article = await screen.findByRole('article', { name: event.title });
    const otherArticle = await screen.findByRole('article', { name: otherEvent.title });
    const downVote = within(article).getByRole('button', { name: /Ya pasó/ }) as HTMLButtonElement;
    downVote.focus();
    fireEvent.click(downVote);

    const pause = await screen.findByText('Por ahora no podés reaccionar en ningún aviso.');
    expect(pause.parentElement?.textContent).toContain('Probá de nuevo en 1 s.');
    expect(within(article).queryByRole('alert')).toBeNull();
    expect(within(article).queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect((within(article).getByRole('button', { name: /Sigue ocurriendo/ }) as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true');
    expect((within(otherArticle).getByRole('button', { name: /Sigue ocurriendo/ }) as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(downVote);
    await waitFor(() => expect(screen.getAllByText('Ya podés reaccionar en cualquier aviso.').length).toBeGreaterThan(0), { timeout: 2500 });
    await waitFor(() => expect((within(otherArticle).getByRole('button', { name: /Sigue ocurriendo/ }) as HTMLButtonElement).getAttribute('aria-disabled')).toBe('false'), { timeout: 2500 });
    fireEvent.click(downVote);

    expect(await within(article).findByRole('button', { name: /2 personas indican que ya pasó/ })).toBeTruthy();
    expect(voteRequests).toBe(2);
  });

  it('refreshes the visible notices when the vote is no longer available', async () => {
    let eventRequests = 0;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      if (url.endsWith('/vote')) {
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 'EVENT_NOT_VISIBLE' } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }));
      }
      eventRequests += 1;
      return Promise.resolve(jsonResponse({ items: eventRequests === 1 ? [{ ...event, myVote: null }] : [], nextCursor: null }));
    }));

    render(<EventList />);
    const article = await screen.findByRole('article', { name: event.title });
    fireEvent.click(within(article).getByRole('button', { name: /Sigue ocurriendo/ }));

    expect((await within(article).findByRole('alert')).textContent).toContain('Este aviso ya no está disponible.');
    fireEvent.click(within(article).getByRole('button', { name: 'Actualizar avisos' }));
    await waitFor(() => expect(eventRequests).toBe(2));
    const emptyHeading = await screen.findByRole('heading', { name: 'Sin avisos en las últimas 24 h.' });
    expect(screen.queryByRole('article', { name: event.title })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(emptyHeading));
  });

  it('applies a service Retry-After as a global reaction pause', async () => {
    let voteRequests = 0;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      if (url.endsWith('/vote')) {
        voteRequests += 1;
        return Promise.resolve(voteRequests === 1
          ? new Response(null, { status: 503, headers: { 'retry-after': '1' } })
          : jsonResponse({ value: 'up', summary: { up: 4, down: 1 } }));
      }
      return Promise.resolve(jsonResponse({ items: [{ ...event, myVote: null }], nextCursor: null }));
    }));

    render(<EventList />);
    const article = await screen.findByRole('article', { name: event.title });
    fireEvent.click(within(article).getByRole('button', { name: /Sigue ocurriendo/ }));

    const pause = await screen.findByText('Por ahora no podés reaccionar en ningún aviso.');
    expect(pause.parentElement?.textContent).toContain('Probá de nuevo en 1 s.');
    expect(within(article).queryByRole('alert')).toBeNull();
    await waitFor(() => expect(screen.getAllByText('Ya podés reaccionar en cualquier aviso.').length).toBeGreaterThan(0), { timeout: 2500 });
    fireEvent.click(within(article).getByRole('button', { name: /Sigue ocurriendo/ }));

    expect(await within(article).findByRole('button', { name: /4 personas indican que sigue ocurriendo/ })).toBeTruthy();
    expect(voteRequests).toBe(2);
  });

  it('appends the next page without replacing current notices', async () => {
    const olderEvent = { ...event, id: '03db06b9-9c93-46b1-a13b-5532b8bfe40a', title: 'Demora en el tránsito' };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      return Promise.resolve(url.includes('cursor=older-page')
        ? jsonResponse({ items: [olderEvent], nextCursor: null })
        : jsonResponse({ items: [event], nextCursor: 'older-page' }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<EventList />);
    expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más avisos' }));

    expect(await screen.findByRole('heading', { name: olderEvent.title })).toBeTruthy();
    expect(screen.getByRole('heading', { name: event.title })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cargar más avisos' })).toBeNull();
    await waitFor(() => expect(statusWithText('Se cargó 1 aviso más. Hay 2 en la lista.')).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: olderEvent.title })));
  });

  it('refreshes every loaded page in the background without clearing the visible list', async () => {
    const olderEvent = { ...event, id: '03db06b9-9c93-46b1-a13b-5532b8bfe40a', title: 'Demora en el tránsito' };
    const refreshedEvent = { ...event, title: 'Corte de luz actualizado' };
    const refreshedOlderEvent = { ...olderEvent, title: 'Tránsito habilitado' };
    let refreshing = false;
    let resolveRefresh: ((value: Response) => void) | undefined;
    let localitiesRequests = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/localities') {
        localitiesRequests += 1;
        return Promise.resolve(jsonResponse({ items: [locality] }));
      }
      const cursor = new URL(url, 'http://127.0.0.1').searchParams.get('cursor');
      if (!refreshing) {
        return Promise.resolve(cursor === 'older-page'
          ? jsonResponse({ items: [olderEvent], nextCursor: null })
          : jsonResponse({ items: [event], nextCursor: 'older-page' }));
      }
      if (cursor === 'newer-page') return Promise.resolve(jsonResponse({ items: [refreshedOlderEvent], nextCursor: null }));
      return new Promise<Response>((resolve) => { resolveRefresh = resolve; });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<EventList refreshRevision={0} />);

    expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más avisos' }));
    expect(await screen.findByRole('heading', { name: olderEvent.title })).toBeTruthy();
    refreshing = true;
    rerender(<EventList refreshRevision={1} />);
    await waitFor(() => expect(resolveRefresh).toBeTypeOf('function'));

    expect(screen.getByRole('heading', { name: event.title })).toBeTruthy();
    expect(screen.getByRole('heading', { name: olderEvent.title })).toBeTruthy();
    expect(document.querySelector('[data-slot="event-skeleton"]')).toBeNull();
    await act(async () => resolveRefresh?.(jsonResponse({ items: [refreshedEvent], nextCursor: 'newer-page' })));

    expect(await screen.findByRole('heading', { name: 'Corte de luz actualizado' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Tránsito habilitado' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: olderEvent.title })).toBeNull();
    expect(localitiesRequests).toBe(1);
  });

  it('does not let an older background refresh overwrite a newer result', async () => {
    let resolveOldRefresh: ((value: Response) => void) | undefined;
    let refreshCount = 0;
    let initialResponseServed = false;
    const latestEvent = { ...event, title: 'Corte de luz confirmado' };
    const staleEvent = { ...event, title: 'Corte de luz desactualizado' };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      if (!initialResponseServed) {
        initialResponseServed = true;
        return Promise.resolve(jsonResponse({ items: [event], nextCursor: null }));
      }
      refreshCount += 1;
      if (refreshCount === 1) return new Promise<Response>((resolve) => { resolveOldRefresh = resolve; });
      return Promise.resolve(jsonResponse({ items: [latestEvent], nextCursor: null }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<EventList refreshRevision={0} />);

    expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy();
    rerender(<EventList refreshRevision={1} />);
    await waitFor(() => expect(resolveOldRefresh).toBeTypeOf('function'));
    rerender(<EventList refreshRevision={2} />);
    expect(await screen.findByRole('heading', { name: latestEvent.title })).toBeTruthy();

    await act(async () => resolveOldRefresh?.(jsonResponse({ items: [staleEvent], nextCursor: null })));
    expect(screen.getByRole('heading', { name: latestEvent.title })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: staleEvent.title })).toBeNull();
  });

  it('recovers after an event query fails without duplicating the global publication action', async () => {
    vi.useFakeTimers();
    let eventRequests = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      eventRequests += 1;
      return eventRequests === 1
        ? Promise.reject(new TypeError('Network error'))
        : Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EventList />);

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Intentar de nuevo' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('heading', { name: 'Sin avisos en las últimas 24 h.' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publicar un aviso' })).toBeNull();
    vi.useRealTimers();
  });

  it('explains query limits using the server retry delay', async () => {
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => Promise.resolve(
      String(input) === '/api/v1/localities'
        ? jsonResponse({ items: [locality] })
        : new Response(null, { status: 429, headers: { 'retry-after': '12' } }),
    )));

    render(<EventList />);

    expect((await screen.findByRole('alert')).textContent).toContain('Volveremos a consultar en 12 s.');
  });

  it('lets a reader send a private report with one of the allowed reasons', async () => {
    const requests: Array<{ url: string; options: RequestInit | undefined }> = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, options?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/localities') return Promise.resolve(jsonResponse({ items: [locality] }));
      if (url.endsWith('/reports')) {
        requests.push({ url, options });
        return Promise.resolve(jsonResponse({ status: 'received' }, 202));
      }
      return Promise.resolve(jsonResponse({ items: [{ ...event, myVote: null }], nextCursor: null }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<EventList />);
    const article = await screen.findByRole('article', { name: event.title });
    fireEvent.click(within(article).getByRole('button', { name: 'Reportar aviso' }));

    expect(screen.getByRole('dialog', { name: 'Reportar aviso' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Aviso duplicado' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));

    await waitFor(() => {
      expect(screen.getAllByRole('status').some((status) => status.textContent?.includes('Recibimos tu reporte para revisión.'))).toBe(true);
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: `/api/v1/events/${event.id}/reports`,
      options: {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'duplicate' }),
      },
    });
    expect(within(article).getByRole('button', { name: 'Reporte recibido' }).getAttribute('aria-disabled')).toBe('true');
  });
});
