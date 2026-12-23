import { severityLevels, type Severity } from '../events/severity.ts';

export const localModerationSignals = ['personal_data', 'duplicate'] as const;
export const geminiModerationSignals = ['inappropriate', 'threat'] as const;
export const moderationPriorities = ['urgent', 'elevated', 'review'] as const;

export type LocalModerationSignal = typeof localModerationSignals[number];
export type GeminiModerationSignal = typeof geminiModerationSignals[number];
export type ModerationPriority = typeof moderationPriorities[number];
export const geminiDecisions = ['approve', 'reject'] as const;
export type GeminiDecision = typeof geminiDecisions[number];

const piiPatterns = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu,
  /(?<!\d)(?:\+?54\s?(?:9\s?)?)?(?:\d{2,4}[\s.-]?)\d{3,4}[\s.-]?\d{4}(?!\d)/gu,
  /\b(?:DNI|documento)\s*(?:n[º°.]?\s*)?[:#-]?\s*(?:\d{7,8}|\d{1,2}\.\d{3}\.\d{3})\b/giu,
  /\b(?:calle|av(?:enida)?\.?|pasaje|bulevar|bv\.?)\s+[\p{L}\p{M} .'-]{2,35}?\s+\d{1,5}\b/giu,
  /(?<!\d)-?\d{1,2}\.\d{4,}\s*[,;]\s*-?\d{1,3}\.\d{4,}(?!\d)/gu,
  /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/gu,
];

export function detectAndRedactPatternPii(text: string) {
  let safeText = text;
  let hasPii = false;
  for (const pattern of piiPatterns) {
    safeText = safeText.replace(pattern, () => {
      hasPii = true;
      return '[DATO PERSONAL]';
    });
  }
  return { text: safeText, hasPii };
}

export function parseGeminiReview(value: unknown): { decision: GeminiDecision; signals: GeminiModerationSignal[]; severity: Severity } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'decision,severity,signals'
    || !severityLevels.includes(record.severity as Severity)
    || (record.decision === 'reject' && record.severity !== 'unknown')
    || !geminiDecisions.includes(record.decision as GeminiDecision)
    || !Array.isArray(record.signals) || record.signals.length > 2) return null;
  const signals = record.signals;
  if (!signals.every((signal) => geminiModerationSignals.includes(signal as GeminiModerationSignal))) return null;
  const result = signals as GeminiModerationSignal[];
  if (new Set(result).size !== result.length || (record.decision === 'approve' && result.length > 0)) return null;
  return { decision: record.decision as GeminiDecision, signals: result, severity: record.severity as Severity };
}

