import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';

const localitySourceCodes = new Set([
  '820140', '820142', '820143', '820147', '820154', '820158', '820161', '820171', '823001',
]);
const placeValues = new Set(['neighbourhood', 'suburb', 'quarter']);
const propertyKeys = ['localitySourceCode', 'modifiedAt', 'name', 'osmId', 'osmType', 'place', 'version'];

type NeighborhoodProperties = {
  osmType: 'way';
  osmId: string;
  version: number;
  modifiedAt: string;
  name: string;
  place: 'neighbourhood' | 'suburb' | 'quarter';
  localitySourceCode: string;
};

type NeighborhoodManifest = {
  datasetId: 'osm-neighborhoods';
  version: string;
  capturedAt: string;
  source: {
    title: 'OpenStreetMap contributors';
    apiUrl: string;
    license: 'Open Database License 1.0 (ODbL)';
    licenseUrl: string;
    attribution: '© OpenStreetMap contributors';
  };
  features: NeighborhoodProperties[];
};

type NeighborhoodFeature = {
  type: 'Feature';
  properties: NeighborhoodProperties;
  geometry: { type: 'Polygon'; coordinates: number[][][] };
};

export type NeighborhoodDataset = { manifest: NeighborhoodManifest; features: NeighborhoodFeature[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertKeys(value: Record<string, unknown>, keys: string[], message: string) {
  assert(Object.keys(value).sort().join(',') === [...keys].sort().join(','), message);
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value.replace('Z', '.000Z');
}

function isHttps(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function readProperties(value: unknown, message: string): NeighborhoodProperties {
  assert(isRecord(value), message);
  assertKeys(value, propertyKeys, message);
  assert(value.osmType === 'way', 'Only explicit OSM way areas are accepted');
  assert(typeof value.osmId === 'string' && /^[1-9]\d{0,18}$/.test(value.osmId), 'Invalid OSM object ID');
  assert(Number.isSafeInteger(value.version) && (value.version as number) > 0, 'Invalid OSM object version');
  assert(isIsoTimestamp(value.modifiedAt), 'Invalid OSM modification timestamp');
  assert(typeof value.name === 'string' && value.name.trim().length > 0, 'OSM area name is required');
  assert(typeof value.place === 'string' && placeValues.has(value.place), 'Unsupported OSM place tag');
  assert(typeof value.localitySourceCode === 'string' && localitySourceCodes.has(value.localitySourceCode),
    'Invalid locality source code');

  return {
    osmType: 'way',
    osmId: value.osmId,
    version: value.version as number,
    modifiedAt: value.modifiedAt,
    name: value.name,
    place: value.place as NeighborhoodProperties['place'],
    localitySourceCode: value.localitySourceCode,
  };
}

function validateRings(input: unknown, osmId: string): number[][][] {
  assert(Array.isArray(input) && input.length > 0, `Missing polygon rings for OSM way ${osmId}`);
  const rings = input.map((ring) => {
    assert(Array.isArray(ring) && ring.length >= 4, `Invalid polygon ring for OSM way ${osmId}`);
    const positions = ring.map((position) => {
      assert(Array.isArray(position) && position.length === 2
        && position.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate)),
      `Invalid coordinate for OSM way ${osmId}`);
      const [longitude, latitude] = position as number[];
      assert(longitude! >= -180 && longitude! <= 180 && latitude! >= -90 && latitude! <= 90,
        `Coordinate range is invalid for OSM way ${osmId}`);
      return [longitude!, latitude!];
    });
    const first = positions[0]!;
    const last = positions[positions.length - 1]!;
    assert(first[0] === last[0] && first[1] === last[1], `Unclosed polygon ring for OSM way ${osmId}`);
    return positions;
  });
  return rings;
}

export function validateNeighborhoodDataset(manifestInput: unknown, collectionInput: unknown): NeighborhoodDataset {
  assert(isRecord(manifestInput), 'Invalid neighborhood manifest');
  assertKeys(manifestInput, ['capturedAt', 'datasetId', 'features', 'source', 'version'], 'Invalid neighborhood manifest fields');
  assert(isRecord(collectionInput) && collectionInput.type === 'FeatureCollection'
    && Array.isArray(collectionInput.features), 'Invalid neighborhood GeoJSON FeatureCollection');
  assertKeys(collectionInput, ['features', 'type'], 'Invalid neighborhood GeoJSON fields');

  const sourceInput = manifestInput.source;
  assert(isRecord(sourceInput), 'Invalid OpenStreetMap source metadata');
  assertKeys(sourceInput, ['apiUrl', 'attribution', 'license', 'licenseUrl', 'title'], 'Invalid OpenStreetMap source fields');
  const datasetId = manifestInput.datasetId;
  const version = manifestInput.version;
  const capturedAt = manifestInput.capturedAt;
  assert(datasetId === 'osm-neighborhoods', 'Unsupported neighborhood dataset');
  assert(typeof version === 'string' && isDate(version), 'Invalid neighborhood dataset version');
  assert(typeof capturedAt === 'string' && isDate(capturedAt) && capturedAt === version,
    'Capture date must match the neighborhood dataset version');
  assert(sourceInput.title === 'OpenStreetMap contributors' && sourceInput.license === 'Open Database License 1.0 (ODbL)'
    && sourceInput.attribution === '© OpenStreetMap contributors', 'OpenStreetMap attribution and ODbL are required');
  assert(sourceInput.licenseUrl === 'https://opendatacommons.org/licenses/odbl/1-0/', 'Link directly to the ODbL 1.0 license');
  assert(isHttps(sourceInput.apiUrl) && isHttps(sourceInput.licenseUrl), 'OpenStreetMap source URLs must use HTTPS');

  const manifestFeaturesInput = manifestInput.features;
  assert(Array.isArray(manifestFeaturesInput) && manifestFeaturesInput.length > 0,
    'Neighborhood manifest must enumerate its source objects');
  const expectedById = new Map<string, NeighborhoodProperties>();
  for (const input of manifestFeaturesInput) {
    const properties = readProperties(input, 'Invalid neighborhood manifest feature');
    assert(new Date(properties.modifiedAt).getTime() <= new Date(`${capturedAt}T23:59:59.999Z`).getTime(),
      `OSM way ${properties.osmId} was modified after its capture`);
    assert(!expectedById.has(properties.osmId), `Duplicate OSM way in manifest: ${properties.osmId}`);
    expectedById.set(properties.osmId, properties);
  }
  assert(collectionInput.features.length === expectedById.size,
    'Neighborhood GeoJSON must contain every manifest object exactly once');

  const seen = new Set<string>();
  const features = collectionInput.features.map((input): NeighborhoodFeature => {
    assert(isRecord(input), 'Invalid neighborhood GeoJSON feature');
    assertKeys(input, ['geometry', 'properties', 'type'], 'Invalid neighborhood GeoJSON feature fields');
    assert(input.type === 'Feature' && isRecord(input.geometry), 'Invalid neighborhood GeoJSON feature');
    assertKeys(input.geometry, ['coordinates', 'type'], 'Invalid neighborhood geometry fields');
    const properties = readProperties(input.properties, 'Invalid neighborhood GeoJSON properties');
    const expected = expectedById.get(properties.osmId);
    assert(expected && JSON.stringify(properties) === JSON.stringify(expected),
      `Neighborhood GeoJSON does not match manifest for OSM way ${properties.osmId}`);
    assert(!seen.has(properties.osmId), `Duplicate OSM way in GeoJSON: ${properties.osmId}`);
    assert(input.geometry.type === 'Polygon', `Expected Polygon geometry for OSM way ${properties.osmId}`);
    seen.add(properties.osmId);
    return {
      type: 'Feature',
      properties,
      geometry: { type: 'Polygon', coordinates: validateRings(input.geometry.coordinates, properties.osmId) },
    };
  });
  assert(seen.size === expectedById.size, 'Neighborhood GeoJSON is missing a manifest object');

  return {
    manifest: {
      datasetId,
      version,
      capturedAt,
      source: {
        title: 'OpenStreetMap contributors',
        apiUrl: sourceInput.apiUrl,
        license: 'Open Database License 1.0 (ODbL)',
        licenseUrl: sourceInput.licenseUrl,
        attribution: '© OpenStreetMap contributors',
      },
      features: [...expectedById.values()],
    },
    features,
  };
}

export async function loadNeighborhoodDataset(): Promise<NeighborhoodDataset> {
  const directory = new URL('../../../../../database/geodata/osm-neighborhoods/', import.meta.url);
  const [manifestText, collectionText] = await Promise.all([
    readFile(new URL('manifest.json', directory), 'utf8'),
    readFile(new URL('neighborhoods.geojson', directory), 'utf8'),
  ]);
  return validateNeighborhoodDataset(JSON.parse(manifestText), JSON.parse(collectionText));
}

export async function importNeighborhoodDataset(pool: Pool, dataset: NeighborhoodDataset): Promise<number> {
  const checksum = createHash('sha256').update(JSON.stringify(dataset)).digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query(`
      INSERT INTO neighborhood_datasets (
        dataset_id, version, source_title, api_url, license, license_url,
        attribution, captured_at, expected_feature_count, content_sha256
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (dataset_id, version) DO NOTHING
    `, [
      dataset.manifest.datasetId,
      dataset.manifest.version,
      dataset.manifest.source.title,
      dataset.manifest.source.apiUrl,
      dataset.manifest.source.license,
      dataset.manifest.source.licenseUrl,
      dataset.manifest.source.attribution,
      dataset.manifest.capturedAt,
      dataset.features.length,
      checksum,
    ]);

    const storedDataset = await client.query<{ content_sha256: string; expected_feature_count: number }>(`
      SELECT content_sha256, expected_feature_count FROM neighborhood_datasets
      WHERE dataset_id = $1 AND version = $2
    `, [dataset.manifest.datasetId, dataset.manifest.version]);
    const stored = storedDataset.rows[0];
    if (!stored || stored.content_sha256 !== checksum) {
      throw new Error('Neighborhood dataset version already exists with different content');
    }
    if (stored.expected_feature_count !== dataset.features.length) {
      throw new Error('Stored neighborhood feature count does not match manifest');
    }

    const storedFeatures = await client.query<{
      osm_id: string;
      source_version: number;
      modified_at: string;
      name: string;
      place: string;
      source_code: string;
      same_geometry: boolean;
    }>(`
      WITH input AS (
        SELECT (feature->'properties'->>'osmId')::bigint AS osm_id,
          (feature->'properties'->>'version')::integer AS source_version,
          feature->'properties'->>'modifiedAt' AS modified_at,
          feature->'properties'->>'name' AS name,
          feature->'properties'->>'place' AS place,
          feature->'properties'->>'localitySourceCode' AS source_code,
          ST_SetSRID(ST_GeomFromGeoJSON((feature->'geometry')::text), 4326) AS geom
        FROM jsonb_array_elements($3::jsonb) AS items(feature)
      )
      SELECT candidate.osm_id::text, candidate.source_version,
        to_char(candidate.source_modified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS modified_at,
        candidate.name, candidate.place, locality.source_code,
        ST_Equals(candidate.geom, input.geom) AS same_geometry
      FROM input
      JOIN neighborhood_candidates AS candidate
        ON candidate.dataset_id = $1 AND candidate.version = $2 AND candidate.osm_id = input.osm_id
      JOIN localities AS locality ON locality.id = candidate.locality_id
      ORDER BY candidate.osm_id
    `, [dataset.manifest.datasetId, dataset.manifest.version, JSON.stringify(dataset.features)]);
    if (storedFeatures.rows.length > 0) {
      const expected = [...dataset.features].sort((left, right) =>
        BigInt(left.properties.osmId) < BigInt(right.properties.osmId) ? -1 : 1);
      const matches = storedFeatures.rows.length === expected.length
        && storedFeatures.rows.every((row, index) => row.osm_id === expected[index]?.properties.osmId
          && row.source_version === expected[index]?.properties.version
          && row.modified_at === expected[index]?.properties.modifiedAt
          && row.name === expected[index]?.properties.name
          && row.place === expected[index]?.properties.place
          && row.source_code === expected[index]?.properties.localitySourceCode
          && row.same_geometry);
      if (!matches) throw new Error('Stored neighborhood candidate set is incomplete or inconsistent');
      await client.query('COMMIT');
      return 0;
    }

    for (const feature of dataset.features) {
      const geometry = JSON.stringify(feature.geometry);
      const validity = await client.query<{ valid: boolean; reason: string }>(`
        SELECT ST_IsValid(shape.geom) AS valid, ST_IsValidReason(shape.geom) AS reason
        FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom) AS shape
      `, [geometry]);
      if (!validity.rows[0]?.valid) {
        throw new Error(`Invalid geometry for OSM way ${feature.properties.osmId}: ${validity.rows[0]?.reason ?? 'unknown reason'}`);
      }

      const territory = await client.query<{ covering_count: number; declared_count: number; locality_id: string | null }>(`
        WITH shape AS (
          SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom
        )
        SELECT count(boundary.source_code) FILTER (WHERE ST_Covers(boundary.geom, shape.geom))::integer AS covering_count,
          count(boundary.source_code) FILTER (WHERE boundary.source_code = $2
            AND ST_Covers(boundary.geom, shape.geom))::integer AS declared_count,
          (SELECT id FROM localities WHERE source_code = $2 AND is_enabled = true) AS locality_id
        FROM shape CROSS JOIN coverage_candidates AS boundary
        WHERE boundary.dataset_id = 'ign-municipio' AND boundary.version = DATE '2026-10-19'
      `, [geometry, feature.properties.localitySourceCode]);
      const coverage = territory.rows[0];
      if (!coverage || coverage.covering_count !== 1 || coverage.declared_count !== 1 || !coverage.locality_id) {
        throw new Error(`OSM way ${feature.properties.osmId} is not uniquely covered by its declared municipality`);
      }

      await client.query(`
        INSERT INTO neighborhood_candidates (
          dataset_id, version, osm_type, osm_id, source_version, source_modified_at,
          name, place, locality_id, geom
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
          ST_SetSRID(ST_GeomFromGeoJSON($10), 4326)::geometry(Polygon, 4326))
      `, [
        dataset.manifest.datasetId,
        dataset.manifest.version,
        feature.properties.osmType,
        feature.properties.osmId,
        feature.properties.version,
        feature.properties.modifiedAt,
        feature.properties.name,
        feature.properties.place,
        coverage.locality_id,
        geometry,
      ]);
    }

    await client.query('COMMIT');
    return dataset.features.length;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'Neighborhood import and rollback failed', { cause: rollbackError });
    }
    throw error;
  } finally {
    client.release();
  }
}

if (import.meta.main) {
  const pool = new Pool({ connectionTimeoutMillis: 5_000, max: 1 });
  try {
    const dataset = await loadNeighborhoodDataset();
    const imported = await importNeighborhoodDataset(pool, dataset);
    console.log(`Imported ${imported} OSM neighborhood boundaries for ${dataset.manifest.version}.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown import error';
    console.error(`Neighborhood import failed: ${message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
