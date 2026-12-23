import { describe, expect, it } from 'vitest';
import { getEventVisibility } from './lifecycle.ts';

const published = new Date('2026-10-01T00:00:00.000Z');
const hour = 3_600_000;

describe('event visibility and retention', () => {
  it.each([
    { label: 'new', age: 0, expected: { heatmap: true, listed: true, purge: false } },
    { label: 'just before 72 hours', age: 72 * hour - 1, expected: { heatmap: true, listed: true, purge: false } },
    { label: 'exactly 72 hours', age: 72 * hour, expected: { heatmap: true, listed: true, purge: false } },
    { label: 'just after 72 hours', age: 72 * hour + 1, expected: { heatmap: false, listed: true, purge: false } },
    { label: 'just before 144 hours', age: 144 * hour - 1, expected: { heatmap: false, listed: true, purge: false } },
    { label: 'exactly 144 hours', age: 144 * hour, expected: { heatmap: false, listed: true, purge: false } },
    { label: 'just after 144 hours', age: 144 * hour + 1, expected: { heatmap: false, listed: false, purge: false } },
    { label: 'just before 14 days', age: 14 * 24 * hour - 1, expected: { heatmap: false, listed: false, purge: false } },
    { label: 'exactly 14 days', age: 14 * 24 * hour, expected: { heatmap: false, listed: false, purge: true } },
    { label: 'after 14 days', age: 14 * 24 * hour + 1, expected: { heatmap: false, listed: false, purge: true } },
    { label: 'future timestamp', age: -1, expected: { heatmap: false, listed: false, purge: false } },
  ])('handles $label', ({ age, expected }) => {
    const now = new Date(published.getTime() + age);

    expect(getEventVisibility(published, now, false)).toEqual(expected);
  });

  it('hides a moderated event without deleting it early', () => {
    const now = new Date('2026-10-02T00:00:00.000Z');

    expect(getEventVisibility(published, now, true)).toEqual({
      heatmap: false, listed: false, purge: false,
    });
  });

  it('purges a moderated event at the same 14-day deadline', () => {
    const now = new Date('2026-10-15T00:00:00.000Z');

    expect(getEventVisibility(published, now, true)).toEqual({
      heatmap: false, listed: false, purge: true,
    });
  });

  it('rejects an invalid publication timestamp', () => {
    expect(() => getEventVisibility(new Date('invalid'), published, false)).toThrow(RangeError);
  });

  it('rejects an invalid current timestamp', () => {
    expect(() => getEventVisibility(published, new Date('invalid'), false)).toThrow(RangeError);
  });

  it('uses elapsed time independently of the input timezone offset', () => {
    const createdAt = new Date('2026-10-01T00:00:00-03:00');
    const now = new Date('2026-10-04T00:00:00-03:00');

    expect(getEventVisibility(createdAt, now, false)).toEqual({
      heatmap: true, listed: true, purge: false,
    });
  });
});
