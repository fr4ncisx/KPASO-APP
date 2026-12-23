import { afterEach, expect, it, vi } from 'vitest';
import { recoverRead } from './read-recovery.ts';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('recovers transient reads with backoff without concurrent attempts', async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockRejectedValueOnce({ status: 503, retryAfter: 15 }).mockResolvedValue('ready');
  const failure = vi.fn();
  const result = recoverRead(read, new AbortController().signal, failure);
  await vi.advanceTimersByTimeAsync(4999);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(14999);
  expect(read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toBe('ready');
  expect(failure).toHaveBeenCalledTimes(2);
});

it('does not retry forbidden reads', async () => {
  const read = vi.fn().mockRejectedValue({ status: 403 });
  await expect(recoverRead(read, new AbortController().signal)).rejects.toEqual({ status: 403 });
  expect(read).toHaveBeenCalledTimes(1);
});

it('cancels a pending recovery without another request', async () => {
  const controller = new AbortController();
  const read = vi.fn().mockRejectedValue(new TypeError('offline'));
  const result = recoverRead(read, controller.signal);
  const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await Promise.resolve();
  controller.abort();
  await assertion;
  expect(read).toHaveBeenCalledTimes(1);
});

it('pauses while hidden and offline and resumes when visible and connected', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const read = vi.fn().mockResolvedValue('ready');
  const result = recoverRead(read, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  window.dispatchEvent(new Event('online'));
  expect(await result).toBe('ready');
  visibility.mockRestore();
  online.mockRestore();
});

it('keeps Retry-After when an SSE refresh replaces a pending read', async () => {
  vi.useFakeTimers();
  const transport = vi.fn();
  vi.stubGlobal('fetch', transport);
  const first = new AbortController();
  const result = recoverRead(async () => { throw { status: 429, retryAfter: 20 }; }, first.signal, undefined, 'test');
  const cancelled = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(0);
  first.abort();
  await cancelled;
  const read = vi.fn().mockResolvedValue('fresh');
  const replacement = recoverRead(read, new AbortController().signal, undefined, 'test');
  await vi.advanceTimersByTimeAsync(19_999);
  expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await replacement).toBe('fresh');
});
