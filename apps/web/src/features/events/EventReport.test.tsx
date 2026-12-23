import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventReport } from './EventReport.tsx';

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

describe('event report', () => {
  it('opens with the first reason focused and restores focus when Escape closes it', () => {
    render(<EventReport eventId="d51f38ef-b5dc-48d2-ac3c-89a721cbeee3" eventTitle="Corte de luz" onRefresh={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Reportar aviso' });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Reportar aviso' });
    expect(screen.getByRole('radio', { name: 'Aviso duplicado' })).toBe(document.activeElement);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));

    expect(screen.queryByRole('dialog', { name: 'Reportar aviso' })).toBeNull();
    expect(trigger).toBe(document.activeElement);
  });

  it('keeps the selected reason after a temporary limit and retries after Retry-After', async () => {
    const requests: RequestInit[] = [];
    let requestCount = 0;
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, options?: RequestInit) => {
      if (options) requests.push(options);
      requestCount += 1;
      return Promise.resolve(requestCount === 1
        ? jsonResponse({ error: { code: 'RATE_LIMITED' } }, 429, { 'retry-after': '1' })
        : jsonResponse({ status: 'received' }, 202));
    }));
    render(<EventReport eventId="d51f38ef-b5dc-48d2-ac3c-89a721cbeee3" eventTitle="Corte de luz" onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reportar aviso' }));
    const option = screen.getByRole('radio', { name: 'Información engañosa' }) as HTMLInputElement;
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));

    expect((await screen.findByRole('alert')).textContent).toContain('muchas solicitudes');
    expect(option.checked).toBe(true);
    const retryButton = await screen.findByRole('button', { name: 'Enviar reporte' });
    await waitFor(() => expect(retryButton.getAttribute('aria-disabled')).toBe('false'), { timeout: 2500 });
    fireEvent.click(retryButton);

    expect((await screen.findByRole('status')).textContent).toContain('Recibimos tu reporte para revisión.');
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBe(document.activeElement);
    expect(requestCount).toBe(2);
    expect(requests.map(({ body }) => body)).toEqual([
      JSON.stringify({ reason: 'misleading' }),
      JSON.stringify({ reason: 'misleading' }),
    ]);
  });

  it('refreshes notices when the report target is no longer visible', async () => {
    const onRefresh = vi.fn();
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({ error: { code: 'EVENT_NOT_VISIBLE' } }, 404))));
    render(<EventReport eventId="d51f38ef-b5dc-48d2-ac3c-89a721cbeee3" eventTitle="Corte de luz" onRefresh={onRefresh} />);
    const trigger = screen.getByRole('button', { name: 'Reportar aviso' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('radio', { name: 'Contenido inapropiado' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));

    expect((await screen.findByRole('alert')).textContent).toContain('ya no está disponible');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar avisos' }));

    expect(onRefresh).toHaveBeenCalledOnce();
    expect(trigger).toBe(document.activeElement);
    expect(screen.queryByRole('dialog', { name: 'Reportar aviso' })).toBeNull();
  });

  it('keeps the dialog open and blocks cancel while the report is pending', async () => {
    let resolveRequest: ((response: Response) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { resolveRequest = resolve; })));
    render(<EventReport eventId="d51f38ef-b5dc-48d2-ac3c-89a721cbeee3" eventTitle="Corte de luz" onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reportar aviso' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Aviso duplicado' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));

    const dialog = screen.getByRole('dialog', { name: 'Reportar aviso' });
    expect((screen.getByRole('button', { name: 'Cancelar' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.getByRole('dialog', { name: 'Reportar aviso' })).toBe(dialog);

    resolveRequest?.(jsonResponse({ status: 'received' }, 202));
    expect(await screen.findByRole('button', { name: 'Cerrar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBe(document.activeElement);
  });

  it('honors Retry-After for a temporary service error', async () => {
    let requestCount = 0;
    vi.stubGlobal('fetch', vi.fn(() => {
      requestCount += 1;
      return Promise.resolve(requestCount === 1
        ? jsonResponse({ error: { code: 'SERVICE_UNAVAILABLE' } }, 503, { 'retry-after': '1' })
        : jsonResponse({ status: 'received' }, 202));
    }));
    render(<EventReport eventId="d51f38ef-b5dc-48d2-ac3c-89a721cbeee3" eventTitle="Corte de luz" onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reportar aviso' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Información engañosa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));

    expect((await screen.findByRole('alert')).textContent).toContain('no está disponible');
    const retryButton = await screen.findByRole('button', { name: 'Enviar reporte' });
    expect(retryButton.getAttribute('aria-disabled')).toBe('true');
    await waitFor(() => expect(retryButton.getAttribute('aria-disabled')).toBe('false'), { timeout: 2500 });
    fireEvent.click(retryButton);

    expect((await screen.findByRole('status')).textContent).toContain('Recibimos tu reporte para revisión.');
    expect(requestCount).toBe(2);
  });

  it('keeps an uncertain report idempotent when the person retries after a network error', async () => {
    const bodies: unknown[] = [];
    let requestCount = 0;
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, options?: RequestInit) => {
      bodies.push(options?.body);
      requestCount += 1;
      return requestCount === 1
        ? Promise.reject(new TypeError('Network error'))
        : Promise.resolve(jsonResponse({ status: 'received' }, 202));
    }));
    render(<EventReport eventId="d51f38ef-b5dc-48d2-ac3c-89a721cbeee3" eventTitle="Corte de luz" onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reportar aviso' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Datos personales expuestos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));

    expect((await screen.findByRole('alert')).textContent).toContain('repetirlo de forma segura');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));

    expect((await screen.findByRole('status')).textContent).toContain('Recibimos tu reporte para revisión.');
    expect(requestCount).toBe(2);
    expect(bodies).toEqual([
      JSON.stringify({ reason: 'personal_data' }),
      JSON.stringify({ reason: 'personal_data' }),
    ]);
  });
});
