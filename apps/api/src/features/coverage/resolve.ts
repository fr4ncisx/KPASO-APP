import type { Pool } from 'pg';

type CoveragePoint = { longitude: number; latitude: number };

type CoverageResolution =
  | { status: 'covered'; locality: { id: string; sourceCode: string; name: string }; neighborhood: { id: string; name: string } | null; accuracy: 'approximate'; datasetVersion: '2026-10-19' }
  | { status: 'outside_coverage' }
  | { status: 'ambiguous_coverage' }
  | { status: 'unavailable' };

type CoverageRow = {
  expected_feature_count: number;
  actual_feature_count: number;
  actual_locality_count: number;
  locality_id: string | null;
  source_code: string | null;
  name: string | null;
  neighborhood_match_count: number | null;
  neighborhood_id: string | null;
  neighborhood_name: string | null;
};

export function createCoverageResolver(pool: Pool) {
  return async ({ longitude, latitude }: CoveragePoint): Promise<CoverageResolution> => {
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      throw new RangeError('Invalid geographic coordinates');
    }

    try {
      const result = await pool.query<CoverageRow>(`
        WITH selected_dataset AS (
          SELECT expected_feature_count,
            (SELECT count(*)::integer FROM coverage_candidates
             WHERE dataset_id = 'ign-municipio' AND version = DATE '2026-10-19') AS actual_feature_count,
            (SELECT count(*)::integer FROM localities
             WHERE source_dataset_id = 'ign-municipio' AND source_version = DATE '2026-10-19') AS actual_locality_count
          FROM coverage_datasets
          WHERE dataset_id = 'ign-municipio' AND version = DATE '2026-10-19'
        ), matches AS (
          SELECT candidate.source_code, candidate.name, locality.id AS locality_id
          FROM coverage_candidates AS candidate
          JOIN localities AS locality
            ON locality.source_dataset_id = candidate.dataset_id
            AND locality.source_version = candidate.version
            AND locality.source_code = candidate.source_code
            AND locality.is_enabled = true
          WHERE candidate.dataset_id = 'ign-municipio' AND candidate.version = DATE '2026-10-19'
            AND ST_Covers(candidate.geom, ST_SetSRID(ST_MakePoint($1, $2), 4326))
          ORDER BY candidate.source_code
          LIMIT 2
        )
        SELECT selected_dataset.expected_feature_count, selected_dataset.actual_feature_count,
          selected_dataset.actual_locality_count, matches.locality_id, matches.source_code, matches.name,
          neighborhood.match_count AS neighborhood_match_count,
          neighborhood.id AS neighborhood_id, neighborhood.name AS neighborhood_name
        FROM selected_dataset
        LEFT JOIN matches ON TRUE
        LEFT JOIN LATERAL (
          SELECT count(candidate.id)::integer AS match_count,
            CASE WHEN count(candidate.id) = 1 THEN (array_agg(candidate.id))[1] END AS id,
            CASE WHEN count(candidate.id) = 1 THEN (array_agg(candidate.name))[1] END AS name
          FROM neighborhood_candidates AS candidate
          JOIN neighborhood_datasets AS dataset USING (dataset_id, version)
          WHERE dataset.dataset_id = 'osm-neighborhoods' AND dataset.version = DATE '2026-10-20'
            AND dataset.expected_feature_count = (
              SELECT count(*) FROM neighborhood_candidates
              WHERE dataset_id = dataset.dataset_id AND version = dataset.version
            )
            AND candidate.locality_id = matches.locality_id
            AND ST_Covers(candidate.geom, ST_SetSRID(ST_MakePoint($1, $2), 4326))
        ) AS neighborhood ON TRUE
      `, [longitude, latitude]);

      const dataset = result.rows[0];
      if (!dataset || dataset.expected_feature_count !== 9 || dataset.actual_feature_count !== 9
        || dataset.actual_locality_count !== 9) {
        return { status: 'unavailable' };
      }

      const matches = result.rows.filter((row) => row.source_code !== null);
      if (matches.length > 1) return { status: 'ambiguous_coverage' };
      const match = matches[0];
      if (!match) return { status: 'outside_coverage' };
      if (match.locality_id === null || match.source_code === null || match.name === null) {
        return { status: 'unavailable' };
      }

      return {
        status: 'covered',
        locality: { id: match.locality_id, sourceCode: match.source_code, name: match.name },
        neighborhood: dataset.neighborhood_match_count === 1 && dataset.neighborhood_id && dataset.neighborhood_name
          ? { id: dataset.neighborhood_id, name: dataset.neighborhood_name }
          : null,
        accuracy: 'approximate',
        datasetVersion: '2026-10-19',
      };
    } catch {
      return { status: 'unavailable' };
    }
  };
}
