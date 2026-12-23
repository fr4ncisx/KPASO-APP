import type { Pool } from 'pg';
import type { Severity } from '../events/severity.ts';
import { classifyWithGemini } from './gemini.ts';
import { detectAndRedactPatternPii, type GeminiModerationSignal, type LocalModerationSignal } from './triage.ts';

export type PublicationReviewInput = {
  eventId: string;
  title: string;
  description: string | null;
  category: string;
  localitySourceCode: string;
};

export type PublicationReviewResult =
  | { kind: 'approved'; localSignals: LocalModerationSignal[]; geminiSignals: GeminiModerationSignal[]; severity: Severity }
  | { kind: 'rejected' }
  | { kind: 'unavailable'; retryAfterSeconds: number };

export type PublicationReviewer = (input: PublicationReviewInput) => Promise<PublicationReviewResult>;

async function hasSimilarDuplicate(pool: Pick<Pool, 'query'>, input: PublicationReviewInput) {
  const result = await pool.query<{ found: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM events
      WHERE id <> $1
        AND category = $2
        AND locality_source_code = $3
        AND created_at > statement_timestamp() - interval '144 hours'
        AND created_at <= statement_timestamp()
        AND title NOT LIKE 'SIMULACIÓN · %'
        AND lower(title) % lower($4)
        AND similarity(lower(title), lower($4)) >= 0.65
      LIMIT 1
    ) AS found
  `, [input.eventId, input.category, input.localitySourceCode, input.title]);
  return result.rows[0]?.found === true;
}

export function createPublicationReviewer(
  pool: Pick<Pool, 'query'>,
  apiKeyValue: string | undefined,
  classify: typeof classifyWithGemini = classifyWithGemini,
): PublicationReviewer {
  const apiKey = apiKeyValue?.trim() || undefined;

  return async (input) => {
    if (!apiKey) return { kind: 'unavailable', retryAfterSeconds: 30 };

    const piiScan = detectAndRedactPatternPii([input.title, input.description ?? ''].filter(Boolean).join('\n'));
    const localSignals: LocalModerationSignal[] = [];
    if (piiScan.hasPii) localSignals.push('personal_data');
    if (await hasSimilarDuplicate(pool, input)) localSignals.push('duplicate');

    let result;
    try {
      result = await classify(detectAndRedactPatternPii(input.title).text, input.category, apiKey);
    } catch {
      return { kind: 'unavailable', retryAfterSeconds: 30 };
    }

    if (result.kind === 'retry') return { kind: 'unavailable', retryAfterSeconds: result.retryAfterSeconds };
    if (result.kind === 'unavailable') return { kind: 'unavailable', retryAfterSeconds: 30 };
    if (result.decision === 'reject' || result.signals.length > 0 || localSignals.includes('personal_data')) {
      return { kind: 'rejected' };
    }

    return { kind: 'approved', localSignals, geminiSignals: result.signals, severity: result.severity };
  };
}
