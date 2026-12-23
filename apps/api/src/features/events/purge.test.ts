import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { purgeExpiredEvents, startEventPurge } from './purge.ts';
import { createOperationalMetrics } from '../operations/metrics.ts';

afterEach(() => {
  vi.useRealTimers();
});

describe('event retention purge', () => {
  it('deletes expired events in batches of at most 500', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: Array.from({ length: 500 }, (_, id) => ({ id: String(id) })) })
      .mockResolvedValueOnce({ rows: [{ id: '500' }] });
    const pool = { query } as unknown as Pool;

    await expect(purgeExpiredEvents(pool)).resolves.toBe(501);

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[0]).toContain('LIMIT 500');
    expect(query.mock.calls[0]?.[0]).toContain("statement_timestamp() - interval '14 days'");
  });

  it('completes the initial purge before returning a stop handle', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const pool = { query } as unknown as Pool;
    const metrics = createOperationalMetrics();

    const stop = await startEventPurge(pool, vi.fn(), metrics);

    expect(query).toHaveBeenCalledTimes(1);
    expect(metrics.snapshot().event_purge_runs_total).toBe(1);
    await stop();
  });

  it('fails startup when the initial purge fails', async () => {
    vi.useFakeTimers();
    const query = vi.fn().mockRejectedValue(new Error('database unavailable'));
    const pool = { query } as unknown as Pool;
    const metrics = createOperationalMetrics();

    await expect(startEventPurge(pool, vi.fn(), metrics)).rejects.toThrow('database unavailable');
    expect(vi.getTimerCount()).toBe(0);
    expect(metrics.snapshot().event_purge_failures_total).toBe(1);
  });

  it('retries periodic failures and prevents overlapping runs', async () => {
    vi.useFakeTimers();
    let releaseRun: (() => void) | undefined;
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseRun = () => resolve({ rows: [] });
      }))
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValue({ rows: [] });
    const pool = { query } as unknown as Pool;
    const onFailure = vi.fn();
    const metrics = createOperationalMetrics();
    const stop = await startEventPurge(pool, onFailure, metrics);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(query).toHaveBeenCalledTimes(2);
    releaseRun?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(query).toHaveBeenCalledTimes(3);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(metrics.snapshot()).toMatchObject({
      event_purge_runs_total: 2,
      event_purge_failures_total: 1,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(query).toHaveBeenCalledTimes(4);
    await stop();
  });
});
