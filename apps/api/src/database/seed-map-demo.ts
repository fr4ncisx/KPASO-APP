import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { eventCategories } from '../features/events/publish.ts';

const marker = 'KPASO-LOCAL-STRESS-500K-v2';
type DemoLocality = { sourceCode: string; longitude: number; latitude: number; weight: number; radiusX: number; radiusY: number; northOffset: number };
const titles = ['Corte de luz en la zona', 'Demoras sobre avenida', 'Aviso de seguridad en la zona', 'Lluvia intensa en la zona', 'Obras con circulación reducida', 'Atención de salud en la zona', 'Otro aviso vecinal', 'Agua acumulada en la calle'];

export async function seedMapDemo(pool: Pool, total = 500000) {
  if (!Number.isSafeInteger(total) || total < 1000 || total > 500000 || total % 1000 !== 0) throw new Error('Unsupported demonstration size');
  const fixture = JSON.parse(await readFile(new URL('../../../../database/fixtures/map-demo-localities.json', import.meta.url), 'utf8')) as { localities: DemoLocality[] };
  const localities = fixture.localities;
  if (localities.length !== 9 || new Set(localities.map((locality) => locality.sourceCode)).size !== 9 || localities.reduce((sum, locality) => sum + locality.weight, 0) !== 100
    || localities.some((locality) => !/^\d{6}$/.test(locality.sourceCode) || ![locality.longitude, locality.latitude, locality.weight, locality.radiusX, locality.radiusY, locality.northOffset].every(Number.isFinite) || locality.radiusX <= 0 || locality.radiusY <= 0 || locality.weight <= 0)) throw new Error('Invalid demonstration fixture');
  const bands = localities.flatMap((locality) => {
    const count = total * locality.weight / 100;
    const outerCount = Math.floor(count * 3 / 5);
    return [outerCount, count - outerCount].map((sampleCount, band) => ({
      code: locality.sourceCode, longitude: locality.longitude, latitude: locality.latitude,
      radius_x: locality.radiusX, radius_y: locality.radiusY, north_offset: locality.northOffset,
      sample_count: sampleCount, band, scale: band === 0 ? 1 : 0.38, seed: Number(locality.sourceCode) * 2 + band + 1,
    }));
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query("SET LOCAL statement_timeout = '120000ms'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('kpaso-map-demo'))");
    await client.query(`CREATE TEMP TABLE seed_demo_existing ON COMMIT DROP AS
      SELECT id, row_number() OVER (ORDER BY id) AS rn FROM events
      WHERE title LIKE 'SIMULACIÓN · %' AND description LIKE ANY($1::text[])`, [['KPASO-LOCAL-STRESS-200K-v1 |%', `${marker} |%`]]);
    const previous = Number((await client.query('SELECT count(*) AS count FROM seed_demo_existing')).rows[0].count);
    if (previous > total) throw new Error('Existing demonstration exceeds requested size; no rows were changed');
    await client.query(`CREATE TEMP TABLE seed_demo_areas ON COMMIT DROP AS
      SELECT input.code, locality.name, input.band, input.sample_count, input.seed,
        ST_CollectionExtract(ST_Intersection(
          ST_Transform(ST_Difference(coverage.geom, COALESCE((
            SELECT ST_UnaryUnion(ST_Collect(other.geom)) FROM coverage_candidates other
            WHERE other.dataset_id = coverage.dataset_id AND other.version = coverage.version
              AND other.source_code <> coverage.source_code AND ST_Intersects(other.geom, coverage.geom)
          ), ST_GeomFromText('MULTIPOLYGON EMPTY',4326))),32720),
          ST_Translate(ST_Scale(ST_Buffer(ST_SetSRID(ST_MakePoint(0,0),32720),1,32),
            input.radius_x * input.scale, input.radius_y * input.scale),
            ST_X(anchor.point), ST_Y(anchor.point) + input.north_offset)
        ),3) AS geom
      FROM jsonb_to_recordset($1::jsonb) AS input(code text, longitude float8, latitude float8,
        radius_x float8, radius_y float8, north_offset float8, sample_count integer, band integer, scale float8, seed integer)
      JOIN localities locality ON locality.source_code = input.code AND locality.is_enabled = true
      JOIN coverage_candidates coverage ON coverage.source_code = locality.source_code
        AND coverage.dataset_id = locality.source_dataset_id AND coverage.version = locality.source_version
      CROSS JOIN LATERAL (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(input.longitude,input.latitude),4326),32720) AS point) anchor`, [JSON.stringify(bands)]);
    const areas = await client.query<{ count: number; empty: number }>('SELECT count(*)::integer AS count, count(*) FILTER (WHERE ST_IsEmpty(geom) OR geom IS NULL)::integer AS empty FROM seed_demo_areas');
    if (areas.rows[0]?.count !== 18 || areas.rows[0]?.empty !== 0) throw new Error('Demonstration areas do not match enabled coverage');
    await client.query(`CREATE TEMP TABLE seed_demo_points ON COMMIT DROP AS
      SELECT row_number() OVER (ORDER BY area.code, area.band, point.path) AS rn,
        area.code, area.name, ST_Transform(point.geom,4326) AS location
      FROM seed_demo_areas area
      CROSS JOIN LATERAL ST_DumpPoints(ST_GeneratePoints(area.geom, area.sample_count, area.seed)) point`);
    if (Number((await client.query('SELECT count(*) AS count FROM seed_demo_points')).rows[0].count) !== total) throw new Error('Incomplete demonstration sample');
    await client.query('CREATE INDEX ON seed_demo_points (rn)');
    await client.query(`UPDATE events event SET
      title = 'SIMULACIÓN · ' || ($3::text[])[1 + ((point.rn - 1) % array_length($2::text[],1))::integer],
      description = $1 || ' | Registro simulado, no corresponde a un hecho real. Ubicación de prueba en ' || point.name || '.',
      category = ($2::text[])[1 + ((point.rn - 1) % array_length($2::text[],1))::integer], location = point.location,
      locality_source_code = point.code, locality_name = point.name, neighborhood_id = NULL,
      created_at = statement_timestamp() - ((point.rn * 37 % 3300)::integer * interval '1 second')
      FROM seed_demo_existing existing JOIN seed_demo_points point ON point.rn = existing.rn
      WHERE event.id = existing.id`, [marker, eventCategories, titles]);
    await client.query(`INSERT INTO events (id,title,description,category,location,locality_source_code,locality_name,created_at)
      SELECT gen_random_uuid(), 'SIMULACIÓN · ' || ($3::text[])[1 + ((point.rn - 1) % array_length($2::text[],1))::integer],
        $1 || ' | Registro simulado, no corresponde a un hecho real. Ubicación de prueba en ' || point.name || '.',
        ($2::text[])[1 + ((point.rn - 1) % array_length($2::text[],1))::integer], point.location, point.code, point.name,
        statement_timestamp() - ((point.rn * 37 % 3300)::integer * interval '1 second')
      FROM seed_demo_points point WHERE point.rn > $4::integer`, [marker, eventCategories, titles, previous]);
    const distribution = await client.query<{ locality: string; count: number }>(`SELECT locality_name AS locality, count(*)::integer AS count
      FROM events WHERE description LIKE $1 GROUP BY locality_name ORDER BY count(*) DESC`, [`${marker} |%`]);
    if (distribution.rows.length !== 9 || distribution.rows.reduce((sum, row) => sum + row.count, 0) !== total) throw new Error('Demonstration verification failed');
    await client.query('COMMIT');
    return { total, updated: previous, inserted: total - previous, distribution: distribution.rows };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
