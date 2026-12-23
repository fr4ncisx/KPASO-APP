import assert from 'node:assert/strict';
import test from 'node:test';
import { loadViewPairs, summarizeLoad } from './load-test.mjs';

test('load acceptance counts legitimate rejections and does not certify a shortened profile', () => {
  const groups = { read: [10, 20, 30], write: [10], publish: [100] };
  assert.equal(summarizeLoad(groups, 1, 100, 400, 4800000).passed, false);
  assert.equal(summarizeLoad(groups, 0, 100, 400, 30000).profileComplete, false);
  assert.equal(summarizeLoad({ ...groups, read: [1100] }, 0, 100, 400, 4800000).passed, false);
  assert.equal(summarizeLoad(groups, 0, 100, 399, 4800000).passed, false);
  assert.equal(summarizeLoad(groups, 1, 1000, 400, 4800000, { 'write:401:AUTHENTICATION_REQUIRED': 1 }).passed, false);
  assert.equal(summarizeLoad(groups, 0, 1000, 400, 4800000, {}, { 'GET /api/v1/admin/queue': [1100] }).passed, false);
});

test('the two-tab workload keeps its 60/40 mix and legitimate doubled reads within each browser quota', () => {
  assert.equal(loadViewPairs.length, 200);
  assert.equal(loadViewPairs.flat().filter((view) => view === 'map').length, 240);
  assert.equal(loadViewPairs.flat().filter((view) => view === 'list').length, 160);
  assert.ok(loadViewPairs.every((views) => views.reduce((reads, view) => reads + (view === 'map' ? 7 : 20), 0) * 2 <= 60));
});
