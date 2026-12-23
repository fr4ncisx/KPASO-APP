import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { severityLevels } from '../events/severity.ts';
import { eventCategories } from '../events/publish.ts';

it.each(['severity-corpus.json', 'severity-holdout.json'])('keeps one hundred unique Spanish cases with twenty per severity and valid public input in %s', (filename) => {
  const rows = JSON.parse(readFileSync(new URL(`./${filename}`, import.meta.url), 'utf8')) as Array<{ id: string; title: string; category: typeof eventCategories[number]; expectedSeverity: typeof severityLevels[number] }>;
  expect(rows).toHaveLength(100);
  expect(new Set(rows.map((row) => row.id)).size).toBe(100);
  expect(new Set(rows.map((row) => row.title)).size).toBe(100);
  for (const level of severityLevels) expect(rows.filter((row) => row.expectedSeverity === level)).toHaveLength(20);
  for (const row of rows) { expect(eventCategories).toContain(row.category); expect(Array.from(row.title).length).toBeLessThanOrEqual(120); expect(Array.from(row.title).length).toBeGreaterThanOrEqual(5); }
});
