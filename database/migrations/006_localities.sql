CREATE TABLE localities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_code text NOT NULL UNIQUE CHECK (source_code ~ '^[0-9]{6}$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  source_dataset_id text NOT NULL,
  source_version date NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  FOREIGN KEY (source_dataset_id, source_version, source_code)
    REFERENCES coverage_candidates (dataset_id, version, source_code)
);
