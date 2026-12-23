import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../coverage-data/import.ts';
import { createPublicationReviewer } from './analysis-service.ts';
import type { GeminiResult } from './gemini.ts';

let admin: Pool;
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `kpaso_review_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5_000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
  await importCoverageDataset(pool, await loadCoverageDataset());
});

afterEach(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

async function createEvent(title: string, category = 'public_services', locality = '820140', ageHours = 0) {
  const result = await pool.query<{ id: string }>(`
    INSERT INTO events (id, title, category, location, locality_source_code, locality_name, created_at)
    VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint(-60.7, -31.6), 4326), $4, 'Localidad de prueba',
      statement_timestamp() - ($5 * interval '1 hour'))
    RETURNING id
  `, [randomUUID(), title, category, locality, ageHours]);
  return result.rows[0]!.id;
}

function input(eventId: string, title: string, category = 'public_services', localitySourceCode = '820140') {
  return { eventId, title, description: null, category, localitySourceCode };
}

const approve = vi.fn(async (): Promise<GeminiResult> => ({ kind: 'success', decision: 'approve', signals: [], severity: 'unknown' }));

describe('pre-publication local duplicate review', () => {
  it('flags a similar notice in the same category and locality within 144 hours', async () => {
    await createEvent('Corte de luz en calle Rivadavia', 'public_services', '820140', 143);
    const reviewer = createPublicationReviewer(pool, 'server-key', approve);
    const result = await reviewer(input(randomUUID(), 'Corte de luz en calle Rivadavia y alrededores'));

    expect(result).toEqual({ kind: 'approved', localSignals: ['duplicate'], geminiSignals: [], severity: 'unknown' });
    expect(approve).toHaveBeenCalledWith('Corte de luz en calle Rivadavia y alrededores', 'public_services', 'server-key');
  });

  it('ignores old, other-category, other-locality, and synthetic candidates', async () => {
    await createEvent('Corte de luz en barrio Candioti', 'public_services', '820140', 145);
    await createEvent('Corte de luz en barrio Candioti', 'traffic', '820140');
    await createEvent('Corte de luz en barrio Candioti', 'public_services', '820210');
    await createEvent('SIMULACIÓN · Corte de luz en barrio Candioti');
    const reviewer = createPublicationReviewer(pool, 'server-key', approve);
    const result = await reviewer(input(randomUUID(), 'Corte de luz en barrio Candioti'));

    expect(result).toEqual({ kind: 'approved', localSignals: [], geminiSignals: [], severity: 'unknown' });
  });
});
