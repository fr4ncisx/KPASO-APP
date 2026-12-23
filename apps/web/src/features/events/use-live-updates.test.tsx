import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLiveUpdates } from './use-live-updates.ts';

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readyState = FakeEventSource.CONNECTING;
  close = vi.fn();
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener as (event: MessageEvent<string>) => void);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    this.listeners.get(type)?.delete(listener as (event: MessageEvent<string>) => void);
  }

  emit(type: string, readyState?: number) {
    const event = new MessageEvent(type, { data: '{}' });
    if (type === 'open') {
      this.readyState = FakeEventSource.OPEN;
      this.onopen?.(event);
    } else if (type === 'error') {
      if (readyState !== undefined) this.readyState = readyState;
      this.onerror?.(event);
    }
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

afterEach(() => {
  cleanup();
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('live updates', () => {
  it('refreshes active queries when the stream first opens', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const { result } = renderHook(() => useLiveUpdates());
    const stream = FakeEventSource.instances[0]!;

    act(() => stream.emit('open'));

    expect(result.current).toMatchObject({ listRevision: 1, heatmapRevision: 1 });
  });

  it('uses one stream, refreshes only affected queries, and closes it on unmount', () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const { result, unmount } = renderHook(() => useLiveUpdates());
    const stream = FakeEventSource.instances[0]!;

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(stream.url).toBe('/api/v1/stream');
    act(() => stream.emit('event.vote_summary_changed'));
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current).toMatchObject({ listRevision: 1, heatmapRevision: 0 });
    act(() => stream.emit('event.created'));
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current).toMatchObject({ listRevision: 2, heatmapRevision: 1 });
    act(() => stream.emit('event.moderation_changed'));
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current).toMatchObject({ listRevision: 3, heatmapRevision: 2 });
    unmount();

    expect(stream.close).toHaveBeenCalledOnce();
  });

  it('uses a visible-tab HTTP fallback until the same stream reconnects', () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    const { result } = renderHook(() => useLiveUpdates());
    const stream = FakeEventSource.instances[0]!;

    act(() => stream.emit('error'));
    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current).toMatchObject({ listRevision: 0, heatmapRevision: 0 });

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(result.current).toMatchObject({ listRevision: 1, heatmapRevision: 1 });
    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current).toMatchObject({ listRevision: 2, heatmapRevision: 2 });
    act(() => stream.emit('open'));

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(result.current).toMatchObject({ listRevision: 3, heatmapRevision: 3 });
    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current).toMatchObject({ listRevision: 3, heatmapRevision: 3 });
  });

  it('recreates a stream closed by a rejected HTTP response after the retry delay', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.stubGlobal('EventSource', FakeEventSource);
    const { result, unmount } = renderHook(() => useLiveUpdates());
    const rejectedStream = FakeEventSource.instances[0]!;

    act(() => rejectedStream.emit('error', FakeEventSource.CLOSED));
    act(() => vi.advanceTimersByTime(14_999));
    expect(FakeEventSource.instances).toHaveLength(1);

    act(() => vi.advanceTimersByTime(1));
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(rejectedStream.close).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(15_000));
    expect(result.current).toMatchObject({ listRevision: 1, heatmapRevision: 1 });

    act(() => FakeEventSource.instances[1]!.emit('open'));
    expect(result.current).toMatchObject({ listRevision: 2, heatmapRevision: 2 });
    unmount();
  });

  it('coalesces a burst and pauses notification reads while hidden', () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const { result } = renderHook(() => useLiveUpdates());
    const stream = FakeEventSource.instances[0]!;
    for (let index = 0; index < 50; index += 1) act(() => stream.emit('event.created'));
    expect(result.current.listRevision).toBe(0);
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current).toMatchObject({ listRevision: 1, heatmapRevision: 1 });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => stream.emit('event.created'));
    act(() => vi.advanceTimersByTime(5000));
    expect(result.current.listRevision).toBe(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(result.current).toMatchObject({ listRevision: 2, heatmapRevision: 2 });
  });
});
