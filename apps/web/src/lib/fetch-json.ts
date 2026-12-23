export async function fetchJson(path: string, options: RequestInit = {}, timeout = 5000) {
  const deadline = AbortSignal.timeout(timeout);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  signal.throwIfAborted();
  try {
    const response = await fetch(path, { ...options, signal });
    const body: unknown = await response.json().catch((error: unknown) => {
      signal.throwIfAborted();
      if (response.ok) throw error;
      return null;
    });
    return { response, body };
  } catch (error) {
    if (deadline.aborted && !options.signal?.aborted) throw new TypeError('Request exceeded its time limit', { cause: error });
    throw error;
  }
}
