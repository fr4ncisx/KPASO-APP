import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ErrorPage } from './ErrorPage.tsx';
import { getModerationOrigin } from '../moderation/moderation-origin.ts';

afterEach(cleanup);

it.each([
  [400, 'No pudimos completar la solicitud', 'lucide-circle-alert'],
  [401, 'Este acceso es privado', 'lucide-lock-keyhole'],
  [404, 'No encontramos esta página', 'lucide-search-x'],
  [500, 'Algo salió mal', 'lucide-server-crash'],
  [503, 'Los avisos no están disponibles', 'lucide-map-pin-off'],
] as const)('presents the custom message and icon for error %s', (status, title, iconClass) => {
  const { container } = render(<ErrorPage status={status} />);
  expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy();
  expect(container.querySelector(`svg.${iconClass}`)).toBeTruthy();
  expect(container.querySelector(`[data-slot="error-signal-art"][data-status="${status}"] svg`)).toBeTruthy();
  expect(screen.getByText('Error')).toBeTruthy();
  expect(screen.queryByText(`Error ${status}`)).toBeNull();
  expect(screen.getByRole('link', { name: 'Volver al mapa' }).getAttribute('href')).toBe('/map');
  expect(screen.queryByRole('button', { name: /Reintentar/ })).toBeNull();
  const logos = screen.getAllByRole('img', { name: 'KPASÓ' });
  expect(logos).toHaveLength(2);
  for (const logo of logos) {
    expect(logo.getAttribute('src')).toBe('/brand/kpaso-wordmark.svg');
  }
  expect(screen.getByRole('navigation', { name: 'Navegación principal' })).toBeTruthy();
  expect(screen.getByRole('contentinfo')).toBeTruthy();
  expect(screen.queryByText(/Código de referencia/)).toBeNull();
  if (status === 401) {
    expect(screen.getByRole('link', { name: 'Acceso de moderación' }).getAttribute('href'))
      .toBe(`${getModerationOrigin(window.location.origin)}/`);
  }
});

it('renders an inaccessible-page recovery state with informational navigation during automatic recovery', () => {
  const view = render(<ErrorPage status={503} recovering />);
  expect(screen.getByText('Error')).toBeTruthy();
  expect(screen.queryByText('Error 503')).toBeNull();
  expect(screen.getByRole('heading', { level: 1 }).textContent).not.toContain('KPASÓ');
  expect(screen.getByText(/No podemos cargar los avisos ahora/)).toBeTruthy();
  expect(screen.getByRole('alert').querySelector('svg.lucide-map-pin-off')).toBeTruthy();
  view.rerender(<ErrorPage status={503} recovering />);
  expect(screen.queryByText(/Código de referencia/)).toBeNull();
  expect(screen.getAllByRole('link', { name: 'Cómo funciona' }).some((link) => link.getAttribute('href') === '/help')).toBe(true);
  expect(screen.getAllByRole('link', { name: 'Privacidad' }).some((link) => link.getAttribute('href') === '/privacy')).toBe(true);
  expect(screen.getByRole('navigation', { name: 'Navegación principal' })).toBeTruthy();
  expect(screen.getByRole('contentinfo')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Reintentar/ })).toBeNull();
});
