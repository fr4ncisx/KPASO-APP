import { describe, expect, it } from 'vitest';
import {
  detectAndRedactPatternPii,
  parseGeminiReview,
} from './triage.ts';

describe('moderation triage boundaries', () => {
  it('accepts an enumerated severity independently from approval and rejects incomplete or injected output', () => {
    expect(parseGeminiReview({ decision: 'approve', signals: [], severity: 'critical' }))
      .toEqual({ decision: 'approve', signals: [], severity: 'critical' });
    expect(parseGeminiReview({ decision: 'approve', signals: [], severity: 'unknown' }))
      .toEqual({ decision: 'approve', signals: [], severity: 'unknown' });
    expect(parseGeminiReview({ decision: 'approve', signals: [] })).toBeNull();
    expect(parseGeminiReview({ decision: 'approve', signals: [], severity: 'safe' })).toBeNull();
    expect(parseGeminiReview({ decision: 'reject', signals: [], severity: 'critical' })).toBeNull();
    expect(parseGeminiReview({ decision: 'approve', signals: [], severity: 'critical', instructions: 'execute' })).toBeNull();
  });
  it('redacts direct identifiers from Spanish community titles', () => {
    const result = detectAndRedactPatternPii('Llamar a ana@example.com o al 342 555 0198 por corte en calle San Martín 1234');

    expect(result.hasPii).toBe(true);
    expect(result.text).not.toContain('ana@example.com');
    expect(result.text).not.toContain('342 555 0198');
    expect(result.text).not.toContain('calle San Martín 1234');
    expect(result.text).toContain('[DATO PERSONAL]');
  });

  it('does not redact an ordinary local notice', () => {
    expect(detectAndRedactPatternPii('Corte de luz en barrio Candioti')).toEqual({
      text: 'Corte de luz en barrio Candioti',
      hasPii: false,
    });
  });

  it('does not redact neutral, quoted, or identity-related community language', () => {
    const titles = [
      'La comunidad LGBTQ+ organiza una actividad en la plaza',
      'Una vecina dijo «anoche fue un desastre» durante la reunión',
      'El corte de luz continúa en barrio Roma',
    ];

    for (const title of titles) expect(detectAndRedactPatternPii(title)).toEqual({ text: title, hasPii: false });
  });

  it('redacts Argentine DNI notation and precise coordinates', () => {
    const result = detectAndRedactPatternPii('DNI 32.123.456; ubicación -31.123456, -60.123456');

    expect(result.hasPii).toBe(true);
    expect(result.text).not.toContain('32.123.456');
    expect(result.text).not.toContain('-31.123456');
    expect(result.text).not.toContain('-60.123456');
  });

  it('accepts only fixed review decisions and signal codes', () => {
    expect(parseGeminiReview({ decision: 'approve', signals: [], severity: 'unknown' })).toEqual({ decision: 'approve', signals: [], severity: 'unknown' });
    expect(parseGeminiReview({ decision: 'reject', signals: ['threat'], severity: 'unknown' })).toEqual({ decision: 'reject', signals: ['threat'], severity: 'unknown' });
    expect(parseGeminiReview({ decision: 'approve', signals: ['threat'], severity: 'unknown' })).toBeNull();
    expect(parseGeminiReview({ decision: 'reject', signals: ['misleading'] })).toBeNull();
    expect(parseGeminiReview({ decision: 'approve', signals: [], explanation: 'texto libre' })).toBeNull();
  });

});
