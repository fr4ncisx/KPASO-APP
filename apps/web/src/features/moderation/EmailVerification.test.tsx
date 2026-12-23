import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EmailVerification } from './EmailVerification.tsx';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps an invalid email code editable and focuses it without authenticating', async () => {
  const verified = vi.fn();
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'INVALID_EMAIL_CODE' } }), { status: 400 }));
  vi.stubGlobal('fetch', fetcher);
  render(<EmailVerification onVerified={verified} />);
  const input = screen.getByLabelText('Código de verificación');
  expect(input.getAttribute('type')).toBe('text');
  expect(input.getAttribute('autocomplete')).toBe('one-time-code');
  fireEvent.change(input, { target: { value: '012345' } });
  fireEvent.submit(screen.getByRole('form'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('no es válido o venció'));
  expect(document.activeElement).toBe(input);
  expect((input as HTMLInputElement).value).toBe('012345');
  expect(verified).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledOnce();
});
