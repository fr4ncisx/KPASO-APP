import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import {
  importCoverageDataset,
  loadCoverageDataset,
  validateCoverageDataset,
} from './import.ts';

let admin: Pool;
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `kpaso_geodata_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionTimeoutMillis: 5_000,
    options: `-c search_path=${schema},public`,
  });
});

afterEach(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

describe('coverage candidate import against PostGIS', () => {
  it('imports nine valid boundaries once and preserves source provenance', async () => {
    await applyMigrations(pool);
    const dataset = await loadCoverageDataset();

    await expect(importCoverageDataset(pool, dataset)).resolves.toBe(9);
    const firstCatalog = await pool.query<{ id: string; source_code: string; name: string; is_enabled: boolean }>(`
      SELECT id, source_code, name, is_enabled FROM localities ORDER BY source_code
    `);
    expect(firstCatalog.rows).toHaveLength(9);
    expect(new Set(firstCatalog.rows.map(({ id }) => id)).size).toBe(9);
    expect(firstCatalog.rows.every(({ is_enabled }) => is_enabled)).toBe(true);
    await expect(importCoverageDataset(pool, dataset)).resolves.toBe(0);
    await expect(pool.query('SELECT id, source_code, name, is_enabled FROM localities ORDER BY source_code'))
      .resolves.toMatchObject({ rows: firstCatalog.rows });

    const result = await pool.query<{
      source_code: string;
      name: string;
      srid: number;
      valid: boolean;
      dataset_version: string;
      attribution: string;
      west: number;
      east: number;
      south: number;
      north: number;
    }>(`
      SELECT boundary.source_code, boundary.name, ST_SRID(boundary.geom) AS srid,
        ST_IsValid(boundary.geom) AS valid, dataset.version::text AS dataset_version,
        dataset.attribution, ST_XMin(boundary.geom) AS west, ST_XMax(boundary.geom) AS east,
        ST_YMin(boundary.geom) AS south, ST_YMax(boundary.geom) AS north
      FROM coverage_candidates AS boundary
      JOIN coverage_datasets AS dataset USING (dataset_id, version)
      ORDER BY boundary.source_code
    `);

    expect(result.rows).toHaveLength(9);
    expect(result.rows.every(({ srid, valid }) => srid === 4326 && valid)).toBe(true);
    expect(result.rows.every(({ attribution }) => attribution.includes('Instituto Geográfico Nacional'))).toBe(true);
    expect(result.rows.every(({ west, east, south, north }) =>
      west > -62 && east < -59 && south > -33 && north < -30)).toBe(true);
  });

  it('stores a new version independently and permits repeated names', async () => {
    await applyMigrations(pool);
    const source = await loadCoverageDataset();
    await importCoverageDataset(pool, source);

    const next = structuredClone(source);
    next.manifest.version = '2026-10-20';
    next.manifest.capturedAt = '2026-10-20';
    next.features[1]!.properties.name = next.features[0]!.properties.name;
    next.manifest.features[1]!.name = next.manifest.features[0]!.name;
    const dataset = validateCoverageDataset(next.manifest, {
      type: 'FeatureCollection',
      features: next.features,
    });

    await expect(importCoverageDataset(pool, dataset)).resolves.toBe(9);

    const result = await pool.query<{ count: number; versions: number }>(`
      SELECT count(*)::integer AS count, count(DISTINCT version)::integer AS versions
      FROM coverage_candidates
    `);
    expect(result.rows[0]).toEqual({ count: 18, versions: 2 });
    await expect(pool.query('SELECT count(*)::integer AS count FROM localities'))
      .resolves.toMatchObject({ rows: [{ count: 9 }] });
  });

  it('rejects an invalid polygon and rolls back its dataset version', async () => {
    await applyMigrations(pool);
    const source = await loadCoverageDataset();
    const invalid = structuredClone(source);
    invalid.manifest.version = '2026-10-21';
    invalid.manifest.capturedAt = '2026-10-21';
    invalid.features[0]!.geometry.coordinates[0]![0] = [
      [-60, -31], [-59.99, -30.99], [-59.99, -31], [-60, -30.99], [-60, -31],
    ];
    const dataset = validateCoverageDataset(invalid.manifest, {
      type: 'FeatureCollection',
      features: invalid.features,
    });

    await expect(importCoverageDataset(pool, dataset)).rejects.toThrow(/invalid geometry/i);

    const result = await pool.query<{ count: number }>(`
      SELECT count(*)::integer AS count FROM coverage_datasets WHERE version = '2026-10-21'
    `);
    expect(result.rows[0]?.count).toBe(0);
  });

  it('rejects changed data under an existing immutable version', async () => {
    await applyMigrations(pool);
    const source = await loadCoverageDataset();
    await importCoverageDataset(pool, source);

    const changed = structuredClone(source);
    changed.manifest.source.attribution += ' Revisada.';
    const dataset = validateCoverageDataset(changed.manifest, {
      type: 'FeatureCollection',
      features: changed.features,
    });

    await expect(importCoverageDataset(pool, dataset)).rejects.toThrow(/different content/i);
  });
});
