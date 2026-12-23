import { expect, it } from 'vitest';
import { matchesExpectedSeverity, severityCorpusUrl } from '../../../../../scripts/evaluate-severity.ts';

it('selects only versioned evaluation corpora while preserving the calibration default', () => {
  expect(severityCorpusUrl().pathname).toMatch(/severity-corpus\.json$/);
  expect(severityCorpusUrl('--corpus=holdout').pathname).toMatch(/severity-holdout\.json$/);
  expect(() => severityCorpusUrl('--corpus=../../.env')).toThrow();
});

it('scores an undetermined classification separately from the publication decision', () => {
  expect(matchesExpectedSeverity({ kind: 'success', decision: 'reject', signals: [], severity: 'unknown' }, 'unknown')).toBe(true);
  expect(matchesExpectedSeverity({ kind: 'success', decision: 'approve', signals: [], severity: 'unknown' }, 'unknown')).toBe(true);
  expect(matchesExpectedSeverity({ kind: 'success', decision: 'approve', signals: [], severity: 'caution' }, 'unknown')).toBe(false);
  expect(matchesExpectedSeverity({ kind: 'unavailable' }, 'unknown')).toBe(false);
  expect(matchesExpectedSeverity({ kind: 'success', decision: 'reject', signals: [], severity: 'unknown' }, 'critical')).toBe(false);
});
