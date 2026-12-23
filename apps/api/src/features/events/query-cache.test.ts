import { describe, expect, it } from 'vitest';
import { createQueryCache, getQueryCacheTtl } from './query-cache.ts';

describe('event query cache', () => {
  it.each([72, 144])('expires before the %s-hour result window closes', (hours) => {
    const referenceTime = new Date('2026-10-19T12:00:00.000Z');
    const oldestCreatedAt = new Date(referenceTime.getTime() - hours * 60 * 60 * 1000 + 1_000);

    expect(getQueryCacheTtl(referenceTime, oldestCreatedAt, hours, 0)).toBe(950);
    expect(getQueryCacheTtl(referenceTime, new Date(oldestCreatedAt.getTime() - 1_000), hours, 0)).toBe(-50);
  });

  it('caps query results at 15 seconds and subtracts query time', () => {
    const referenceTime = new Date('2026-10-19T12:00:00.000Z');
    const recentCreatedAt = new Date(referenceTime.getTime() - 60_000);

    expect(getQueryCacheTtl(referenceTime, recentCreatedAt, 72, 100)).toBe(15_000);
  });

  it('expires entries at their supplied temporal boundary', () => {
    let now = 100;
    const cache = createQueryCache(() => now);
    const generation = cache.generation('events');

    cache.set('events', 'query', { items: [] }, 500, generation);
    now = 599;
    expect(cache.get('events', 'query')).toEqual({ items: [] });
    now = 600;
    expect(cache.get('events', 'query')).toBeUndefined();
  });

  it('does not store entries that cross an invalidation generation', () => {
    const cache = createQueryCache(() => 100);
    const generation = cache.generation('events');

    cache.invalidate('events');
    cache.set('events', 'query', { items: [] }, 1_000, generation);

    expect(cache.get('events', 'query')).toBeUndefined();
  });

  it('evicts least recently used entries at the entry limit', () => {
    const cache = createQueryCache(() => 100);
    const generation = cache.generation('events');

    for (let index = 0; index < 256; index += 1) {
      cache.set('events', String(index), { index }, 1_000, generation);
    }
    expect(cache.get('events', '0')).toEqual({ index: 0 });
    cache.set('events', '256', { index: 256 }, 1_000, generation);

    expect(cache.get('events', '0')).toEqual({ index: 0 });
    expect(cache.get('events', '1')).toBeUndefined();
  });

  it('does not retain a result larger than the byte limit', () => {
    const cache = createQueryCache(() => 100);
    const generation = cache.generation('heatmap');

    cache.set('heatmap', 'oversized', { body: 'x'.repeat(4 * 1024 * 1024) }, 1_000, generation);

    expect(cache.get('heatmap', 'oversized')).toBeUndefined();
  });

  it('keeps aggregate retained results within the byte limit', () => {
    const cache = createQueryCache(() => 100);
    const generation = cache.generation('events');
    const body = 'x'.repeat(32 * 1024);

    for (let index = 0; index < 128; index += 1) {
      cache.set('events', String(index), { body }, 1_000, generation);
    }

    expect(cache.get('events', '0')).toBeUndefined();
    expect(cache.get('events', '127')).toEqual({ body });
  });

  it('keeps list and heatmap invalidation generations independent', () => {
    const cache = createQueryCache(() => 100);
    const eventsGeneration = cache.generation('events');
    const heatmapGeneration = cache.generation('heatmap');

    cache.set('events', 'query', { items: [] }, 1_000, eventsGeneration);
    cache.set('heatmap', 'query', { cells: [] }, 1_000, heatmapGeneration);
    cache.invalidate('events');

    expect(cache.get('events', 'query')).toBeUndefined();
    expect(cache.get('heatmap', 'query')).toEqual({ cells: [] });
  });
});
