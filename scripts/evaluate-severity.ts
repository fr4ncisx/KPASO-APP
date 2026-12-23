import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { classifyWithGemini, severityModel, severityPolicyVersion, type GeminiResult } from '../apps/api/src/features/moderation/gemini.ts';
import { severityLevels, type Severity } from '../apps/api/src/features/events/severity.ts';
import { detectAndRedactPatternPii } from '../apps/api/src/features/moderation/triage.ts';


export function matchesExpectedSeverity(result: GeminiResult, expected: Severity) {
  return result.kind === 'success' && result.severity === expected && (expected === 'unknown' || result.decision === 'approve');
}

export function severityCorpusUrl(option = '--corpus=calibration') {
  if (!['--corpus=calibration', '--corpus=holdout'].includes(option)) throw new Error('Select a versioned severity corpus');
  return new URL(option === '--corpus=holdout' ? '../apps/api/src/features/moderation/severity-holdout.json' : '../apps/api/src/features/moderation/severity-corpus.json', import.meta.url);
}

async function main() {
  if (process.argv.length > 3) throw new Error('Expected at most one corpus selection');
  const corpusUrl = severityCorpusUrl(process.argv[2]);
  const corpusText = await readFile(corpusUrl, 'utf8');
  const corpusHash = createHash('sha256').update(corpusText).digest('hex');
  const corpus: unknown = JSON.parse(corpusText);
  if (!Array.isArray(corpus) || corpus.length !== 100 || corpus.some((row) => !row || typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.category !== 'string' || !severityLevels.includes(row.expectedSeverity))) throw new Error('Invalid severity evaluation corpus');
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    console.error('Severity evaluation blocked: configure the approved QA provider key through the normal runtime environment.');
    process.exitCode = 2;
  } else {
    const runs: Array<{ run: number; matched: number; total: number; criticalMatched: number; criticalTotal: number }> = [];
    const mismatches: Array<{ run: number; id: string; expected: Severity; actual: Severity }> = [];
    const requestIntervalMs = 5000;
    const requestTimes: number[] = [];
    let nextRequestAt = 0;
    let unavailable = false;
    let failure: { kind: string; providerStatus: number | null; transport: string | null; retryAfterSeconds?: number } | null = null;
    const observations: Array<{ run: number; id: string; decision: string; severity: Severity }> = [];
    for (let run = 1; run <= 3 && !unavailable; run++) {
      let matched = 0, total = 0, criticalMatched = 0, criticalTotal = 0;
      for (const row of corpus) {
        await delay(Math.max(0, nextRequestAt - performance.now()));
        const requestStartedAt = performance.now();
        requestTimes.push(requestStartedAt);
        nextRequestAt = requestStartedAt + requestIntervalMs;
        let providerStatus: number | null = null;
        let transport: string | null = null;
        const result = await classifyWithGemini(detectAndRedactPatternPii(row.title).text, row.category, key, async (input, init) => {
          try { const response = await fetch(input, init); providerStatus = response.status; return response; }
          catch (error) { transport = error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network'; throw error; }
        });
        if (result.kind !== 'success') { unavailable = true; failure = { kind: result.kind, providerStatus, transport, ...(result.kind === 'retry' ? { retryAfterSeconds: result.retryAfterSeconds } : {}) }; break; }
        observations.push({ run, id: row.id, decision: result.decision, severity: result.severity });
        total++;
        const actual = result.severity;
        if (matchesExpectedSeverity(result, row.expectedSeverity)) matched++;
        else mismatches.push({ run, id: row.id, expected: row.expectedSeverity, actual });
        if (row.expectedSeverity === 'critical') { criticalTotal++; if (matchesExpectedSeverity(result, 'critical')) criticalMatched++; }
        if (total % 20 === 0) console.log(`Severity evaluation: run ${run}, ${total}/100 cases completed.`);
      }
      runs.push({ run, matched, total, criticalMatched, criticalTotal });
    }
    const passed = !unavailable && runs.length === 3 && runs.every((run) => run.total === 100 && run.matched >= 90 && run.criticalMatched === run.criticalTotal);
    assert(requestTimes.slice(1).every((time, index) => time - requestTimes[index]! >= requestIntervalMs - 10), 'Severity evaluation pace exceeded its request rate');
    const resultRoot = fileURLToPath(new URL('../e2e/test-results/', import.meta.url));
    await mkdir(resultRoot, { recursive: true });
    const directory = await mkdtemp(join(resultRoot, 'severity-'));
    await writeFile(join(directory, 'evaluation.json'), JSON.stringify({ model: severityModel, policy: severityPolicyVersion, corpus: corpusUrl.pathname.split('/').at(-1), corpusHash, passed, unavailable, failure, requestIntervalMs, runs, mismatches, observations }, null, 2));
    console.log(JSON.stringify({ passed, unavailable, failure, runs, evidence: join(directory, 'evaluation.json') }));
    if (!passed) process.exitCode = unavailable ? 2 : 1;
  }
}

if (import.meta.main) await main();
