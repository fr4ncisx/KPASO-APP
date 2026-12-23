import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { importCoverageDataset, loadCoverageDataset, validateCoverageDataset } from '../coverage-data/import.ts';
import { importNeighborhoodDataset, validateNeighborhoodDataset } from '../neighborhood-data/import.ts';
import { createCoverageResolver } from './resolve.ts';

let admin: Pool;
let pool: Pool;
let schema: string;

const datasetVersion = '2026-10-19';

function ring(left: number, bottom: number, right: number, top: number): number[][] {
  return [[left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]];
}

async function importSyntheticDataset(withHole = false) {
  const source = await loadCoverageDataset();
  const manifest = structuredClone(source.manifest);
  manifest.version = datasetVersion;
  manifest.capturedAt = datasetVersion;
  const features = source.features.map((feature, index) => {
    const left = [0, 20, 40, 45, 80, 100, 120, 140, 160][index]!;
    const right = [10, 30, 50, 55, 90, 110, 130, 150, 170][index]!;
    const outer = ring(left, 0, right, 10);
    const holes = withHole && index === 0 ? [ring(2, 2, 8, 8)] : [];
    return {
      ...feature,
      geometry: { type: 'MultiPolygon' as const, coordinates: [[outer, ...holes]] },
    };
  });
  const dataset = validateCoverageDataset(manifest, { type: 'FeatureCollection', features });
  await importCoverageDataset(pool, dataset);
}

function makeNeighborhoodDataset(shapes: Array<{ osmId: string; name: string; bounds: [number, number, number, number] }>) {
  const features = shapes.map(({ osmId, name, bounds }) => {
    const properties = {
      osmType: 'way',
      osmId,
      version: 1,
      modifiedAt: '2024-01-01T00:00:00Z',
      name,
      place: 'neighbourhood',
      localitySourceCode: '820140',
    };
    const [left, bottom, right, top] = bounds;
    return {
      type: 'Feature',
      properties,
      geometry: { type: 'Polygon', coordinates: [ring(left, bottom, right, top)] },
    };
  });
  const manifestFeatures = features.map(({ properties }) => ({ ...properties }));

  return validateNeighborhoodDataset({
    datasetId: 'osm-neighborhoods',
    version: '2026-10-20',
    capturedAt: '2026-10-20',
    source: {
      title: 'OpenStreetMap contributors',
      apiUrl: 'https://api.openstreetmap.org/api/0.6/way/',
      license: 'Open Database License 1.0 (ODbL)',
      licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
      attribution: '© OpenStreetMap contributors',
    },
    features: manifestFeatures,
  }, {
    type: 'FeatureCollection',
    features: features.map(({ type, properties, geometry }) => ({ type, properties: { ...properties }, geometry })),
  });
}

beforeEach(async () => {
  schema = `kpaso_coverage_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionTimeoutMillis: 5_000,
    options: `-c search_path=${schema},public`,
  });
  await applyMigrations(pool);
});

afterEach(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

describe('approximate municipal coverage resolution', () => {
  it('keeps a GiST index on the candidate geometries', async () => {
    const indexes = await pool.query<{ indexdef: string }>(`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'coverage_candidates'
    `);

    expect(indexes.rows.some(({ indexdef }) => /USING gist\s*\(geom\)/i.test(indexdef))).toBe(true);
  });

  it('derives locality and leaves neighborhood unassigned for a single match', async () => {
    await importSyntheticDataset();
    const resolveCoverage = createCoverageResolver(pool);
    const catalog = await pool.query<{ id: string }>(
      "SELECT id FROM localities WHERE source_code = '820140'",
    );

    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toEqual({
      status: 'covered',
      locality: { id: catalog.rows[0]?.id, sourceCode: '820140', name: 'Laguna Paiva' },
      neighborhood: null,
      accuracy: 'approximate',
      datasetVersion,
    });
  });

  it('assigns a uniquely covered OSM neighborhood including a point on its boundary', async () => {
    await importSyntheticDataset();
    await importNeighborhoodDataset(pool, makeNeighborhoodDataset([
      { osmId: '900000001', name: 'Barrio Centro', bounds: [2, 2, 8, 8] },
    ]));
    const resolveCoverage = createCoverageResolver(pool);

    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toMatchObject({
      status: 'covered',
      locality: { sourceCode: '820140' },
      neighborhood: { name: 'Barrio Centro' },
    });
    await expect(resolveCoverage({ longitude: 2, latitude: 5 })).resolves.toMatchObject({
      status: 'covered',
      neighborhood: { name: 'Barrio Centro' },
    });
  });

  it('keeps locality when no neighborhood matches or multiple neighborhoods cover the point', async () => {
    await importSyntheticDataset();
    await importNeighborhoodDataset(pool, makeNeighborhoodDataset([
      { osmId: '900000001', name: 'Barrio Uno', bounds: [2, 2, 6, 8] },
      { osmId: '900000002', name: 'Barrio Dos', bounds: [4, 2, 8, 8] },
    ]));
    const resolveCoverage = createCoverageResolver(pool);

    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toMatchObject({
      status: 'covered',
      neighborhood: null,
    });
    await expect(resolveCoverage({ longitude: 1, latitude: 1 })).resolves.toMatchObject({
      status: 'covered',
      neighborhood: null,
    });
  });

  it('includes a point on a polygon boundary', async () => {
    await importSyntheticDataset();
    const resolveCoverage = createCoverageResolver(pool);

    await expect(resolveCoverage({ longitude: 0, latitude: 5 })).resolves.toMatchObject({
      status: 'covered',
      locality: { sourceCode: '820140' },
    });
  });

  it('rejects points in gaps and polygon holes', async () => {
    await importSyntheticDataset(true);
    const resolveCoverage = createCoverageResolver(pool);

    await expect(resolveCoverage({ longitude: 15, latitude: 5 })).resolves.toEqual({ status: 'outside_coverage' });
    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toEqual({ status: 'outside_coverage' });
  });

  it('rejects points covered by multiple jurisdictions as ambiguous', async () => {
    await importSyntheticDataset();
    const resolveCoverage = createCoverageResolver(pool);

    await expect(resolveCoverage({ longitude: 47, latitude: 5 })).resolves.toEqual({ status: 'ambiguous_coverage' });
  });

  it('does not validate a point in a disabled locality for publication', async () => {
    await importSyntheticDataset();
    await pool.query("UPDATE localities SET is_enabled = false WHERE source_code = '820140'");
    const resolveCoverage = createCoverageResolver(pool);

    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toEqual({ status: 'outside_coverage' });
  });

  it('fails closed when the selected dataset is missing or incomplete', async () => {
    const resolveCoverage = createCoverageResolver(pool);
    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toEqual({ status: 'unavailable' });

    await importSyntheticDataset();
    await pool.query("DELETE FROM localities WHERE source_code = '820140'");
    await pool.query(`DELETE FROM coverage_candidates WHERE source_code = '820140'`);

    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toEqual({ status: 'unavailable' });
  });

  it('fails closed when the stable locality catalog is incomplete', async () => {
    await importSyntheticDataset();
    await pool.query("DELETE FROM localities WHERE source_code = '820140'");
    const resolveCoverage = createCoverageResolver(pool);

    await expect(resolveCoverage({ longitude: 5, latitude: 5 })).resolves.toEqual({ status: 'unavailable' });
  });
});
