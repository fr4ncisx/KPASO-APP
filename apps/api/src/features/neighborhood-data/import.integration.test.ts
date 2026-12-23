import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../coverage-data/import.ts';
import {
  importNeighborhoodDataset,
  loadNeighborhoodDataset,
  validateNeighborhoodDataset,
} from './import.ts';

let admin: Pool;
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `kpaso_neighborhoods_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionTimeoutMillis: 5_000,
    options: `-c search_path=${schema},public`,
  });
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

describe('OSM neighborhood import against PostGIS', () => {
  it('imports the four validated areas with ODbL provenance and is idempotent', async () => {
    const dataset = await loadNeighborhoodDataset();

    await expect(importNeighborhoodDataset(pool, dataset)).resolves.toBe(4);
    const result = await pool.query<{
      osm_id: string;
      name: string;
      locality: string;
      valid: boolean;
      source_version: number;
      license: string;
      attribution: string;
    }>(`
      SELECT candidate.osm_id::text, candidate.name, locality.name AS locality,
        ST_IsValid(candidate.geom) AS valid, candidate.source_version,
        dataset.license, dataset.attribution
      FROM neighborhood_candidates AS candidate
      JOIN neighborhood_datasets AS dataset USING (dataset_id, version)
      JOIN localities AS locality ON locality.id = candidate.locality_id
      ORDER BY candidate.osm_id
    `);

    expect(result.rows.map(({ osm_id, locality }) => [osm_id, locality])).toEqual([
      ['374616267', 'Santa Fe'],
      ['457769863', 'Santa Fe'],
      ['756397002', 'Santa Fe'],
      ['763259775', 'Santo Tomé'],
    ]);
    expect(result.rows.every(({ valid, license, attribution }) =>
      valid && license.includes('ODbL') && attribution.includes('OpenStreetMap contributors'))).toBe(true);
    await expect(importNeighborhoodDataset(pool, dataset)).resolves.toBe(0);
  });

  it('rejects an area outside its declared locality and rolls back the snapshot', async () => {
    const source = await loadNeighborhoodDataset();
    const changed = structuredClone(source);
    changed.manifest.version = '2026-10-21';
    changed.manifest.capturedAt = '2026-10-21';
    changed.features[0]!.properties.localitySourceCode = '820154';
    changed.manifest.features[0]!.localitySourceCode = '820154';
    const dataset = validateNeighborhoodDataset(changed.manifest, {
      type: 'FeatureCollection',
      features: changed.features,
    });

    await expect(importNeighborhoodDataset(pool, dataset)).rejects.toThrow(/uniquely covered/i);
    await expect(pool.query(
      "SELECT count(*)::integer AS count FROM neighborhood_datasets WHERE version = '2026-10-21'",
    )).resolves.toMatchObject({ rows: [{ count: 0 }] });
  });

  it('rejects invalid polygon topology and rolls back its snapshot', async () => {
    const source = await loadNeighborhoodDataset();
    const changed = structuredClone(source);
    changed.manifest.version = '2026-10-21';
    changed.manifest.capturedAt = '2026-10-21';
    changed.features[0]!.geometry.coordinates = [[
      [-60, -31], [-59.99, -30.99], [-59.99, -31], [-60, -30.99], [-60, -31],
    ]];
    const dataset = validateNeighborhoodDataset(changed.manifest, {
      type: 'FeatureCollection',
      features: changed.features,
    });

    await expect(importNeighborhoodDataset(pool, dataset)).rejects.toThrow(/invalid geometry/i);
    await expect(pool.query(
      "SELECT count(*)::integer AS count FROM neighborhood_datasets WHERE version = '2026-10-21'",
    )).resolves.toMatchObject({ rows: [{ count: 0 }] });
  });
});
