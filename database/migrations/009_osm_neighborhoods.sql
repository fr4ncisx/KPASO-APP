CREATE TABLE neighborhood_datasets (
  dataset_id text NOT NULL CHECK (dataset_id = 'osm-neighborhoods'),
  version date NOT NULL,
  source_title text NOT NULL CHECK (btrim(source_title) <> ''),
  api_url text NOT NULL CHECK (api_url LIKE 'https://%'),
  license text NOT NULL CHECK (license = 'Open Database License 1.0 (ODbL)'),
  license_url text NOT NULL CHECK (license_url LIKE 'https://%'),
  attribution text NOT NULL CHECK (btrim(attribution) <> ''),
  captured_at date NOT NULL,
  expected_feature_count smallint NOT NULL CHECK (expected_feature_count > 0),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (dataset_id, version),
  CHECK (captured_at = version)
);

CREATE TABLE neighborhood_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id text NOT NULL,
  version date NOT NULL,
  osm_type text NOT NULL CHECK (osm_type = 'way'),
  osm_id bigint NOT NULL CHECK (osm_id > 0),
  source_version integer NOT NULL CHECK (source_version > 0),
  source_modified_at timestamptz NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> ''),
  place text NOT NULL CHECK (place IN ('neighbourhood', 'suburb', 'quarter')),
  locality_id uuid NOT NULL REFERENCES localities (id),
  geom geometry(Polygon, 4326) NOT NULL,
  UNIQUE (dataset_id, version, osm_type, osm_id),
  FOREIGN KEY (dataset_id, version)
    REFERENCES neighborhood_datasets (dataset_id, version)
    ON DELETE CASCADE,
  CHECK (NOT ST_IsEmpty(geom) AND ST_IsValid(geom))
);

CREATE INDEX neighborhood_candidates_geom_gix ON neighborhood_candidates USING GIST (geom);
CREATE INDEX neighborhood_candidates_locality_idx ON neighborhood_candidates (locality_id);

ALTER TABLE events
  ADD COLUMN neighborhood_id uuid REFERENCES neighborhood_candidates (id) ON DELETE SET NULL;
