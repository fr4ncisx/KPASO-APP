export const severityLevels = ['unknown', 'informational', 'caution', 'high', 'critical'] as const;
export type Severity = typeof severityLevels[number];
export type SeveritySource = 'ai' | 'moderator' | null;
export const severityReasonCodes = ['classification_error', 'new_context'] as const;
export type SeverityReasonCode = typeof severityReasonCodes[number];
export const severitySchema = { type: 'string', enum: severityLevels } as const;
export const severitySourceSchema = { anyOf: [{ type: 'string', enum: ['ai', 'moderator'] }, { type: 'null' }] } as const;
