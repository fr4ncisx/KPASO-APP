type ReadFailure = { status?: number; retryAfter?: number | null };
export type ReadFailureHandler = (error: unknown) => void;
export type ReadResource = 'events' | 'heatmap' | 'localities' | 'basemap';
export type ReadAvailabilityChange = (resource: ReadResource, unavailable: boolean) => void;
const transportDeadlines = new WeakMap<typeof fetch, Map<string, number>>();

export function isSharedReadFailure(error: unknown) {
  return (error as ReadFailure | null)?.status !== 429;
}

export function waitForReadRecovery(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + delay;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
    const abort = () => { cleanup(); reject(new DOMException('The read was cancelled.', 'AbortError')); };
    const check = () => {
      clearTimeout(timer);
      if (signal.aborted) return abort();
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
      const remaining = deadline - Date.now();
      if (remaining > 0) { timer = setTimeout(check, remaining); return; }
      cleanup();
      resolve();
    };
    signal.addEventListener('abort', abort, { once: true });
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    check();
  });
}

export async function recoverRead<T>(read: () => Promise<T>, signal: AbortSignal, onFailure?: ReadFailureHandler, key?: string): Promise<T> {
  const deadlines = transportDeadlines.get(fetch) ?? new Map<string, number>();
  transportDeadlines.set(fetch, deadlines);
  let attempt = 0;
  while (!signal.aborted) {
    await waitForReadRecovery(Math.max(0, (key ? deadlines.get(key) ?? 0 : 0) - Date.now()), signal);
    try {
      const result = await read();
      if (key) deadlines.delete(key);
      return result;
    } catch (error) {
      if (signal.aborted) throw new DOMException('The read was cancelled.', 'AbortError');
      const failure = error as ReadFailure | null;
      const status = failure?.status;
      if (!(error instanceof TypeError) && !(status === 408 || status === 429 || (typeof status === 'number' && status >= 500))) throw error;
      onFailure?.(error);
      const delay = Math.max([5, 10, 20, 30][Math.min(attempt++, 3)]!, failure?.retryAfter ?? 0);
      if (key && failure?.retryAfter) deadlines.set(key, Date.now() + failure.retryAfter * 1000);
      await waitForReadRecovery(delay * 1000, signal);
    }
  }
  throw new DOMException('The read was cancelled.', 'AbortError');
}
