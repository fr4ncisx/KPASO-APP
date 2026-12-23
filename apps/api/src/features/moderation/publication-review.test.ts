import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createPublicationReviewer } from './analysis-service.ts';
import type { GeminiResult } from './gemini.ts';

const input = {
  eventId: '4ad4ea61-6a2e-4581-81ef-54f013fbaaa8',
  title: 'Corte de luz en ana@example.com',
  description: null,
  category: 'public_services',
  localitySourceCode: '820140',
};

function createPool(duplicate = false) {
  const query = vi.fn(async (...args: [string, unknown[]?]) => {
    const [sql] = args;
    return sql.includes('SELECT EXISTS') ? { rows: [{ found: duplicate }] } : { rows: [] };
  });
  return { pool: { query } as unknown as Pick<Pool, 'query'>, query };
}

describe('pre-publication moderation gate', () => {
  it('fails closed when the provider key is missing', async () => {
    const { pool } = createPool();
    const classify = vi.fn(async (): Promise<GeminiResult> => ({ kind: 'success', decision: 'approve', signals: [], severity: 'unknown' }));

    await expect(createPublicationReviewer(pool, undefined, classify)(input))
      .resolves.toMatchObject({ kind: 'unavailable' });
    expect(classify).not.toHaveBeenCalled();
  });

  it('sends only a pattern-redacted title and category and rejects a detected personal identifier', async () => {
    const { pool } = createPool();
    const classify = vi.fn(async (): Promise<GeminiResult> => ({ kind: 'success', decision: 'approve', signals: [], severity: 'unknown' }));

    await expect(createPublicationReviewer(pool, 'server-key', classify)(input))
      .resolves.toEqual({ kind: 'rejected' });
    expect(classify).toHaveBeenCalledWith('Corte de luz en [DATO PERSONAL]', 'public_services', 'server-key');
  });

  it('approves only a clean title with a valid positive decision', async () => {
    const { pool } = createPool();
    const classify = vi.fn(async (): Promise<GeminiResult> => ({ kind: 'success', decision: 'approve', signals: [], severity: 'unknown' }));

    await expect(createPublicationReviewer(pool, 'server-key', classify)({ ...input, title: 'Corte de luz en barrio Candioti' }))
      .resolves.toEqual({ kind: 'approved', localSignals: [], geminiSignals: [], severity: 'unknown' });
  });

  it('does not approve a title rejected by Gemini or a response that cannot be validated', async () => {
    const { pool } = createPool();
    const reject = vi.fn(async (): Promise<GeminiResult> => ({ kind: 'success', decision: 'reject', signals: ['inappropriate'], severity: 'unknown' }));
    const unavailable = vi.fn(async (): Promise<GeminiResult> => ({ kind: 'unavailable' }));

    await expect(createPublicationReviewer(pool, 'server-key', reject)({ ...input, title: 'Amenaza en la plaza' }))
      .resolves.toMatchObject({ kind: 'rejected' });
    await expect(createPublicationReviewer(pool, 'server-key', unavailable)({ ...input, title: 'Corte de luz' }))
      .resolves.toMatchObject({ kind: 'unavailable' });
  });

  it('keeps duplicate information local while still allowing an AI-approved notice', async () => {
    const { pool } = createPool(true);
    const classify = vi.fn<typeof import('./gemini.ts').classifyWithGemini>()
      .mockResolvedValue({ kind: 'success', decision: 'approve', signals: [], severity: 'unknown' });

    await expect(createPublicationReviewer(pool, 'server-key', classify)({ ...input, title: 'Corte de luz en barrio Candioti' }))
      .resolves.toEqual({ kind: 'approved', localSignals: ['duplicate'], geminiSignals: [], severity: 'unknown' });
    expect(classify.mock.calls[0]?.[0]).toBe('Corte de luz en barrio Candioti');
  });
});
