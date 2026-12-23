CREATE TABLE coverage_datasets (
  dataset_id text NOT NULL,
  version date NOT NULL,
  source_title text NOT NULL CHECK (btrim(source_title) <> ''),
  source_layer text NOT NULL CHECK (btrim(source_layer) <> ''),
  source_url text NOT NULL CHECK (source_url LIKE 'https://%'),
  metadata_url text NOT NULL CHECK (metadata_url LIKE 'https://%'),
  license text NOT NULL CHECK (btrim(license) <> ''),
  attribution text NOT NULL CHECK (btrim(attribution) <> ''),
  captured_at date NOT NULL,
  source_geometry_modified_at date NOT NULL,
  expected_feature_count smallint NOT NULL CHECK (expected_feature_count = 9),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (dataset_id, version),
  CHECK (source_geometry_modified_at <= version)
);

CREATE TABLE coverage_candidates (
  dataset_id text NOT NULL,
  version date NOT NULL,
  source_code text NOT NULL CHECK (source_code ~ '^[0-9]{6}$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  geom geometry(MultiPolygon, 4326) NOT NULL,
  PRIMARY KEY (dataset_id, version, source_code),
  FOREIGN KEY (dataset_id, version)
    REFERENCES coverage_datasets (dataset_id, version)
    ON DELETE CASCADE,
  CHECK (NOT ST_IsEmpty(geom) AND ST_IsValid(geom))
);

CREATE INDEX coverage_candidates_geom_gix ON coverage_candidates USING GIST (geom);
