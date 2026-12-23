import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ModerationPage } from './ModerationPage.tsx';

const eventId = 'd51f38ef-b5dc-48d2-ac3c-89a721cbeee3';
const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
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

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function reportItem(hidden = false) {
  return {
    eventId,
    title: 'Corte de luz en la zona',
    description: 'Varias cuadras están sin suministro.',
    category: 'public_services',
    locality: 'Laguna Paiva',
    createdAt: '2026-10-19T12:00:00.000Z',
    publicExpiresAt: '2026-10-25T12:00:00.000Z',
    hidden,
    publicExpired: false,
    priority: 'urgent',
    localSignals: [],
    geminiSignals: [],
    reports: {
      total: 2,
      reasons: { duplicate: 1, misleading: 0, inappropriate: 0, personal_data: 1 },
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('moderation page', () => {
  it('explains unavailable email delivery after a browser login redirect without exposing technical details', async () => {
    window.history.replaceState(null, '', '/?auth_error=EMAIL_DELIVERY_UNAVAILABLE');
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { code: 'AUTHENTICATION_REQUIRED' } }, 401)));
    render(<ModerationPage />);
    expect(await screen.findByText('El envío de códigos todavía no está habilitado. Volvé más tarde.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Iniciar sesión con Google' })).toBeTruthy();
  });
  it('distinguishes local, Gemini, and community signals without showing a score', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/auth/session')) return jsonResponse({ role: 'moderator' });
      if (String(input).includes('/admin/queue')) return jsonResponse({
        items: [{ ...reportItem(), priority: 'urgent', localSignals: ['personal_data'], geminiSignals: ['threat'] }],
        nextCursor: null,
      });
      throw new Error(`Unexpected request: ${String(input)}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ModerationPage />);

    expect(await screen.findByText('Revisar primero')).toBeTruthy();
    expect(screen.getByText('Servicios públicos · Laguna Paiva')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Actualizar cola' })).toBeNull();
    expect(screen.getByText('Señal local')).toBeTruthy();
    expect(screen.getByText('Posibles datos personales')).toBeTruthy();
    expect(screen.getByText('Señal de Gemini')).toBeTruthy();
    expect(screen.getByText('Posible amenaza')).toBeTruthy();
    expect(screen.getByText('Reportes de la comunidad')).toBeTruthy();
    expect(screen.queryByText(/puntaje|score/i)).toBeNull();
  });

  it('shows a non-sensitive access skeleton only while a slow session check is pending', async () => {
    let resolveSession: ((value: Response) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => String(input).endsWith('/refresh')
      ? Promise.resolve(jsonResponse({ error: { code: 'AUTHENTICATION_REQUIRED' } }, 401))
      : new Promise<Response>((resolve) => { resolveSession = resolve; })));

    const view = render(<ModerationPage />);
    expect(screen.getByRole('status').textContent).toContain('Verificando acceso…');
    expect(view.container.querySelector('[data-slot="moderation-access-skeleton"]')).toBeNull();

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    try {
      expect(view.container.querySelector('[data-slot="moderation-access-skeleton"]')).toBeTruthy();
      expect(view.container.querySelector('[data-slot="moderation-skeleton"]')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Revisión de avisos' })).toBeNull();
    } finally {
      await act(async () => { resolveSession!(jsonResponse({ error: { code: 'AUTHENTICATION_REQUIRED' } }, 401)); });
    }

    expect(await screen.findByRole('link', { name: 'Iniciar sesión con Google' })).toBeTruthy();
    expect(view.container.querySelector('[data-slot="moderation-access-skeleton"]')).toBeNull();
  });

  it('shows queue placeholders only after a moderator session is confirmed', async () => {
    let resolveQueue: ((value: Response) => void) | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).endsWith('/session')
      ? Promise.resolve(jsonResponse({ role: 'moderator' }))
      : new Promise<Response>((resolve) => { resolveQueue = resolve; }));
    vi.stubGlobal('fetch', fetchMock);

    const view = render(<ModerationPage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });

    expect(screen.getByRole('heading', { name: 'Revisión de avisos' })).toBeTruthy();
    expect(view.container.querySelectorAll('[data-slot="moderation-skeleton-card"]')).toHaveLength(3);
    expect(screen.queryByRole('heading', { name: reportItem().title })).toBeNull();

    await act(async () => { resolveQueue!(jsonResponse({ items: [reportItem()], nextCursor: null })); });
    expect(await screen.findByRole('heading', { name: reportItem().title })).toBeTruthy();
    expect(view.container.querySelector('[data-slot="moderation-skeleton-card"]')).toBeNull();
  });

  it('recovers a transient access check without a retry control or a moderation write', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/session')
      ? ++attempts === 1 ? jsonResponse({}, 503) : jsonResponse({ role: 'moderator' })
      : jsonResponse({ items: [], nextCursor: null }));
    vi.stubGlobal('fetch', fetchMock);
    render(<ModerationPage />);
    const logos = screen.getAllByRole('img', { name: 'KPASÓ' });
    expect(logos).toHaveLength(2);
    for (const logo of logos) {
      expect(logo.getAttribute('src')).toBe('/brand/kpaso-wordmark.svg');
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('No pudimos comprobar el acceso. La recuperación es automática.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('heading', { name: 'Revisión de avisos' })).toBeTruthy();
    expect(fetchMock.mock.calls.every(([input]) => !String(input).endsWith('/moderation'))).toBe(true);
  });
  it('requires an explicit reason and confirmation to hide and restore a reported event', async () => {
    let hidden = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/session')) return jsonResponse({ role: 'moderator' });
      if (url.includes('/admin/queue')) return jsonResponse({ items: [reportItem(hidden)], nextCursor: null });
      if (url.endsWith('/moderation')) {
        const body = JSON.parse(String(init?.body)) as { action: 'hide' | 'restore' };
        hidden = body.action === 'hide';
        return jsonResponse({ eventId, action: body.action, hidden, changed: true });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ModerationPage />);
    expect(await screen.findByRole('heading', { name: 'Corte de luz en la zona', level: 3 })).toBeTruthy();
    expect(screen.getByText(/Datos personales expuestos/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar aviso' }));
    const dialog = screen.getByRole('dialog', { name: 'Ocultar aviso' });
    const confirmHide = screen.getByRole('button', { name: 'Confirmar ocultamiento' }) as HTMLButtonElement;
    expect(confirmHide.disabled).toBe(true);
    expect(confirmHide.className).toContain('bg-destructive');
    fireEvent.change(screen.getByRole('combobox', { name: 'Motivo' }), { target: { value: 'personal_data' } });
    fireEvent.click(confirmHide);
    expect(await screen.findByText('Aviso oculto.')).toBeTruthy();
    expect(screen.getByText('Aviso oculto')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar aviso' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Motivo' }), { target: { value: 'mistaken_hide' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar restauración' }));
    expect(await screen.findByText('Aviso restaurado.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ocultar aviso' })).toBeTruthy();
    expect(dialog.isConnected).toBe(true);
    expect(fetchMock.mock.calls.filter(([, options]) => (options as RequestInit | undefined)?.method === 'POST')).toHaveLength(2);
    const mutations = fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST');
    expect(JSON.parse(String(mutations[0]?.[1]?.body))).toEqual({ action: 'hide', reasonCode: 'personal_data' });
    expect(JSON.parse(String(mutations[1]?.[1]?.body))).toEqual({ action: 'restore', reasonCode: 'mistaken_hide' });
  });

  it('does not request or display the queue without a valid session', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: { code: 'AUTHENTICATION_REQUIRED' } }, 401));
    vi.stubGlobal('fetch', fetchMock);

    const view = render(<ModerationPage />);

    expect(await screen.findByRole('link', { name: 'Iniciar sesión con Google' })).toHaveProperty('href', `${window.location.origin}/api/v1/admin/auth/login`);
    expect(view.container.querySelector('[data-slot="moderation-status-panel"]')).toBeTruthy();
    expect(screen.queryByText('Moderación de KPASÓ')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Corte de luz en la zona' })).toBeNull();
    expect(view.container.querySelector('[data-slot="moderation-skeleton"]')).toBeNull();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/api/v1/admin/auth/session', '/api/v1/admin/auth/refresh']);
  });

  it('explains when moderation is not configured without repeating the brand or return link', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ message: 'Not Found' }, 404)));

    const view = render(<ModerationPage />);

    expect(await screen.findByRole('heading', { name: 'Todavía no podés entrar al panel' })).toBeTruthy();
    expect(screen.getByText('El acceso para moderar avisos no está habilitado. No es un problema de tu cuenta; no hace falta que vuelvas a intentarlo ahora.')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Todavía no podés entrar al panel' })).toBeTruthy();
    expect(view.container.querySelector('[data-slot="moderation-unavailable-state"]')).toBeTruthy();
    expect(view.container.querySelector('[data-slot="moderation-status-panel"]')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Qué falta para habilitarlo' })).toBeTruthy();
    expect(screen.getByText('Lo completa una persona administradora.')).toBeTruthy();
    const setupSteps = screen.getAllByRole('listitem');
    expect(setupSteps).toHaveLength(2);
    expect(setupSteps[0]?.textContent).toContain('Configurar el inicio de sesión');
    expect(setupSteps[1]?.textContent).toContain('Autorizar las cuentas del equipo');
    expect(screen.queryByText('Moderación de KPASÓ')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Volver a KPASÓ' })).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Volver al mapa' })).toHaveLength(1);
    expect(view.container.querySelector('[data-slot="moderation-access-skeleton"]')).toBeNull();
    const publicHome = screen.getByRole('link', { name: 'KPASÓ, ir al inicio' });
    const mapLink = screen.getByRole('link', { name: 'Volver al mapa' });
    const publicUrl = new URL(publicHome.getAttribute('href')!, window.location.origin);
    const mapUrl = new URL(mapLink.getAttribute('href')!, window.location.origin);
    expect(mapUrl.origin).toBe(publicUrl.origin);
    expect(mapUrl.pathname).toBe('/map');
  });

  it('clears the queue when a session expires during a moderation action', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ role: 'admin' }))
      .mockResolvedValueOnce(jsonResponse({ items: [reportItem()], nextCursor: null }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'AUTHENTICATION_REQUIRED' } }, 401));
    vi.stubGlobal('fetch', fetchMock);

    render(<ModerationPage />);
    expect(await screen.findByRole('heading', { name: 'Corte de luz en la zona', level: 3 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar aviso' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Motivo' }), { target: { value: 'duplicate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar ocultamiento' }));

    expect(await screen.findByText('Tu sesión venció. Iniciá sesión para revisar la cola.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Corte de luz en la zona' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Acceso restringido' })));
    expect(screen.getByText('Tu sesión venció. Iniciá sesión para revisar la cola.')).toBeTruthy();
  });

  it('filters the queue by search and switches the inspected item in master-detail mode', async () => {
    const secondItem = {
      ...reportItem(true),
      eventId: 'c50fd3f8-0b45-4e2d-98e7-4bfb80b9b329',
      title: 'Semáforo apagado en avenida principal',
      locality: 'Santo Tomé',
      priority: 'review',
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/auth/session')) return jsonResponse({ role: 'moderator' });
      return jsonResponse({ items: [reportItem(false), secondItem], nextCursor: null });
    }));

    render(<ModerationPage />);
    expect(await screen.findByRole('heading', { name: 'Corte de luz en la zona', level: 3 })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Semáforo apagado en avenida principal/ }));
    expect(screen.getByRole('heading', { name: 'Semáforo apagado en avenida principal', level: 3 })).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar' }), { target: { value: 'Laguna Paiva' } });
    expect(screen.getByRole('heading', { name: 'Corte de luz en la zona', level: 3 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Semáforo apagado/ })).toBeNull();
  });
});
