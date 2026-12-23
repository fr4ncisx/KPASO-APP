import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublicationProgress } from './PublicationProgress.tsx';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('changes truthful waiting messages at three and six seconds and clears its timers on completion', () => {
  vi.useFakeTimers();
  const view = render(<PublicationProgress />);
  expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('Revisando las normas y estimando la gravedad…');
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.getByRole('status').textContent).toBe('La evaluación sigue en curso. Conservamos tu aviso.');
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.getByRole('status').textContent).toContain('Todavía estamos esperando la respuesta.');
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
