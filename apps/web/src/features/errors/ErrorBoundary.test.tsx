import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary.tsx';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shows a safe custom error page when a view fails to render', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  function BrokenView(): never { throw new Error('Synthetic rendering failure'); }
  render(<ErrorBoundary><BrokenView /></ErrorBoundary>);
  expect(screen.getByRole('heading', { name: 'Algo salió mal' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Volver al mapa' }).getAttribute('href')).toBe('/map');
  expect(screen.queryByText('Synthetic rendering failure')).toBeNull();
});
