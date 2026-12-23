import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';

const sourceCodes = new Set([
  '820140', '820142', '820143', '820147', '820154', '820158', '820161', '820171', '823001',
]);

type ManifestFeature = { sourceCode: string; name: string };

type CoverageManifest = {
  datasetId: string;
  version: string;
  capturedAt: string;
  source: {
    title: string;
    layer: string;
    url: string;
    metadataUrl: string;
    license: string;
    attribution: string;
    geometryLastModifiedAt: string;
  };
  features: ManifestFeature[];
};

type CoverageFeature = {
  type: 'Feature';
  properties: ManifestFeature;
  geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
};

export type CoverageDataset = { manifest: CoverageManifest; features: CoverageFeature[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateRings(coordinates: unknown, sourceCode: string): asserts coordinates is number[][][][] {
  assert(Array.isArray(coordinates) && coordinates.length > 0, `Missing polygon coordinates for ${sourceCode}`);

  for (const polygon of coordinates) {
    assert(Array.isArray(polygon) && polygon.length > 0, `Missing polygon rings for ${sourceCode}`);
    for (const ring of polygon) {
      assert(Array.isArray(ring) && ring.length >= 4, `Invalid polygon ring for ${sourceCode}`);
      for (const position of ring) {
        assert(Array.isArray(position) && position.length === 2
          && position.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate)),
        `Invalid coordinate for ${sourceCode}`);
        assert(position[0] >= -180 && position[0] <= 180 && position[1] >= -90 && position[1] <= 90,
          `Coordinate range is invalid for ${sourceCode}`);
      }
      const first = ring[0] as number[];
      const last = ring[ring.length - 1] as number[];
      assert(first[0] === last[0] && first[1] === last[1], `Unclosed ring for ${sourceCode}`);
    }
  }
}

export function validateCoverageDataset(manifestInput: unknown, collectionInput: unknown): CoverageDataset {
  assert(isRecord(manifestInput), 'Invalid coverage manifest');
  assert(isRecord(collectionInput) && collectionInput.type === 'FeatureCollection'
    && Array.isArray(collectionInput.features), 'Invalid GeoJSON FeatureCollection');

  const sourceInput = manifestInput.source;
  assert(isRecord(sourceInput), 'Invalid source metadata');
  const featureManifestInput = manifestInput.features;
  assert(Array.isArray(featureManifestInput) && featureManifestInput.length === sourceCodes.size,
    'Manifest must enumerate the complete territorial scope');

  const datasetId = manifestInput.datasetId;
  const version = manifestInput.version;
  const capturedAt = manifestInput.capturedAt;
  const title = sourceInput.title;
  const layer = sourceInput.layer;
  const url = sourceInput.url;
  const metadataUrl = sourceInput.metadataUrl;
  const license = sourceInput.license;
  const attribution = sourceInput.attribution;
  const geometryLastModifiedAt = sourceInput.geometryLastModifiedAt;

  assert(datasetId === 'ign-municipio', 'Unsupported coverage dataset');
  assert(typeof version === 'string' && isDate(version), 'Invalid dataset version');
  assert(typeof capturedAt === 'string' && isDate(capturedAt) && capturedAt === version,
    'Capture date must match the dataset version');
  assert(typeof geometryLastModifiedAt === 'string' && isDate(geometryLastModifiedAt)
    && geometryLastModifiedAt <= version, 'Invalid source geometry modification date');
  assert(title === 'Instituto Geográfico Nacional — Municipio' && layer === 'ign:municipio',
    'Unexpected source layer');
  assert(typeof url === 'string' && new URL(url).protocol === 'https:', 'Source URL must use HTTPS');
  assert(typeof metadataUrl === 'string' && new URL(metadataUrl).protocol === 'https:',
    'Metadata URL must use HTTPS');
  assert(license === 'Libre uso de la información, cumpliendo con la cita adecuada del Instituto Geográfico Nacional',
    'The IGN attribution terms are required');
  assert(typeof attribution === 'string' && attribution.includes('Instituto Geográfico Nacional'),
    'IGN attribution is required');
  assert(collectionInput.features.length === sourceCodes.size, 'GeoJSON must contain all nine jurisdictions');

  const expectedByCode = new Map<string, string>();
  for (const item of featureManifestInput) {
    assert(isRecord(item) && typeof item.sourceCode === 'string' && typeof item.name === 'string'
      && item.name.trim().length > 0, 'Invalid manifest feature');
    assert(sourceCodes.has(item.sourceCode), `Source code outside territorial scope: ${item.sourceCode}`);
    assert(!expectedByCode.has(item.sourceCode), `Duplicate source code in manifest: ${item.sourceCode}`);
    expectedByCode.set(item.sourceCode, item.name);
  }
  assert([...sourceCodes].every((sourceCode) => expectedByCode.has(sourceCode)),
    'Manifest must enumerate the complete territorial scope');

  const seen = new Set<string>();
  const features = collectionInput.features.map((input): CoverageFeature => {
    assert(isRecord(input) && input.type === 'Feature' && isRecord(input.properties)
      && isRecord(input.geometry), 'Invalid GeoJSON feature');
    const sourceCode = input.properties.sourceCode;
    const name = input.properties.name;
    assert(typeof sourceCode === 'string' && sourceCodes.has(sourceCode),
      `Source code outside territorial scope: ${String(sourceCode)}`);
    assert(!seen.has(sourceCode), `Duplicate source code: ${sourceCode}`);
    assert(typeof name === 'string' && name.trim().length > 0 && expectedByCode.get(sourceCode) === name,
      `Feature name does not match manifest for ${sourceCode}`);
    assert(input.geometry.type === 'MultiPolygon', `Expected MultiPolygon for ${sourceCode}`);
    validateRings(input.geometry.coordinates, sourceCode);
    seen.add(sourceCode);
    return {
      type: 'Feature',
      properties: { sourceCode, name },
      geometry: { type: 'MultiPolygon', coordinates: input.geometry.coordinates },
    };
  });

  assert(seen.size === sourceCodes.size && [...sourceCodes].every((sourceCode) => seen.has(sourceCode)),
    'GeoJSON must enumerate the complete territorial scope');

  return {
    manifest: {
      datasetId,
      version,
      capturedAt,
      source: {
        title,
        layer,
        url,
        metadataUrl,
        license,
        attribution,
        geometryLastModifiedAt,
      },
      features: [...expectedByCode].map(([sourceCode, name]) => ({ sourceCode, name })),
    },
    features,
  };
}

export async function loadCoverageDataset(): Promise<CoverageDataset> {
  const directory = new URL('../../../../../database/geodata/ign-municipio/', import.meta.url);
  const [manifestText, collectionText] = await Promise.all([
    readFile(new URL('manifest.json', directory), 'utf8'),
    readFile(new URL('municipalities.geojson', directory), 'utf8'),
  ]);
  return validateCoverageDataset(JSON.parse(manifestText), JSON.parse(collectionText));
}

export async function importCoverageDataset(pool: Pool, dataset: CoverageDataset): Promise<number> {
  const checksum = createHash('sha256').update(JSON.stringify(dataset)).digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query(`
      INSERT INTO coverage_datasets (
        dataset_id, version, source_title, source_layer, source_url, metadata_url,
        license, attribution, captured_at, source_geometry_modified_at,
        expected_feature_count, content_sha256
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      ON CONFLICT (dataset_id, version) DO NOTHING
    `, [
      dataset.manifest.datasetId,
      dataset.manifest.version,
      dataset.manifest.source.title,
      dataset.manifest.source.layer,
      dataset.manifest.source.url,
      dataset.manifest.source.metadataUrl,
      dataset.manifest.source.license,
      dataset.manifest.source.attribution,
      dataset.manifest.capturedAt,
      dataset.manifest.source.geometryLastModifiedAt,
      dataset.features.length,
      checksum,
    ]);

    const storedDataset = await client.query<{ content_sha256: string; expected_feature_count: number }>(`
      SELECT content_sha256, expected_feature_count FROM coverage_datasets
      WHERE dataset_id = $1 AND version = $2
    `, [dataset.manifest.datasetId, dataset.manifest.version]);
    const stored = storedDataset.rows[0];
    if (!stored || stored.content_sha256 !== checksum) {
      throw new Error('Dataset version already exists with different content');
    }
    if (stored.expected_feature_count !== dataset.features.length) {
      throw new Error('Stored dataset feature count does not match manifest');
    }

    const storedFeatures = await client.query<{ source_code: string; name: string }>(`
      SELECT source_code, name FROM coverage_candidates
      WHERE dataset_id = $1 AND version = $2
      ORDER BY source_code
    `, [dataset.manifest.datasetId, dataset.manifest.version]);
    if (storedFeatures.rows.length > 0) {
      const expectedFeatures = [...dataset.features].sort((left, right) =>
        left.properties.sourceCode.localeCompare(right.properties.sourceCode));
      const matches = storedFeatures.rows.length === dataset.features.length
        && storedFeatures.rows.every((storedFeature, index) => storedFeature.source_code
          === expectedFeatures[index]?.properties.sourceCode
          && storedFeature.name === expectedFeatures[index]?.properties.name);
      if (!matches) throw new Error('Stored candidate set is incomplete or inconsistent');
      await syncLocalities(client, dataset);
      await client.query('COMMIT');
      return 0;
    }

    for (const feature of dataset.features) {
      const geometry = JSON.stringify(feature.geometry);
      const validity = await client.query<{ valid: boolean }>(`
        SELECT ST_IsValid(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) AS valid
      `, [geometry]);
      if (!validity.rows[0]?.valid) throw new Error(`Invalid geometry for source code ${feature.properties.sourceCode}`);

      await client.query(`
        INSERT INTO coverage_candidates (dataset_id, version, source_code, name, geom)
        VALUES ($1, $2, $3, $4,
          ST_SetSRID(ST_GeomFromGeoJSON($5), 4326)::geometry(MultiPolygon, 4326))
      `, [
        dataset.manifest.datasetId,
        dataset.manifest.version,
        feature.properties.sourceCode,
        feature.properties.name,
        geometry,
      ]);
    }

    await syncLocalities(client, dataset);
    await client.query('COMMIT');
    return dataset.features.length;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'Coverage import and rollback failed', { cause: rollbackError });
    }
    throw error;
  } finally {
    client.release();
  }
}

async function syncLocalities(client: PoolClient, dataset: CoverageDataset) {
  if (dataset.manifest.datasetId !== 'ign-municipio' || dataset.manifest.version !== '2026-10-19') return;

  await client.query(`
    INSERT INTO localities (
      source_code, name, source_dataset_id, source_version
    )
    SELECT source_code, name, dataset_id, version
    FROM coverage_candidates
    WHERE dataset_id = $1 AND version = $2
    ON CONFLICT (source_code) DO UPDATE SET
      name = EXCLUDED.name,
      source_dataset_id = EXCLUDED.source_dataset_id,
      source_version = EXCLUDED.source_version
  `, [dataset.manifest.datasetId, dataset.manifest.version]);

  const result = await client.query<{ count: number }>(`
    SELECT count(*)::integer AS count FROM localities
    WHERE source_dataset_id = $1 AND source_version = $2
  `, [dataset.manifest.datasetId, dataset.manifest.version]);
  if (result.rows[0]?.count !== 9) throw new Error('The approved locality catalog is incomplete');
}

if (import.meta.main) {
  const pool = new Pool({ connectionTimeoutMillis: 5_000, max: 1 });
  try {
    const dataset = await loadCoverageDataset();
    const imported = await importCoverageDataset(pool, dataset);
    console.log(`Imported ${imported} candidate boundaries for ${dataset.manifest.version}.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown import error';
    console.error(`Geodata import failed: ${message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
