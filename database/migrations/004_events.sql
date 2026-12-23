CREATE TABLE events (
  id uuid PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 5 AND 120 AND btrim(title) <> ''),
  description text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 1500 AND btrim(description) <> ''),
  category text NOT NULL CHECK (category IN (
    'public_services', 'traffic', 'security', 'weather', 'infrastructure', 'health', 'other'
  )),
  location geometry(Point, 4326) NOT NULL,
  locality_source_code text NOT NULL CHECK (locality_source_code ~ '^[0-9]{6}$'),
  locality_name text NOT NULL CHECK (btrim(locality_name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  is_hidden boolean NOT NULL DEFAULT false,
  CHECK (
    NOT ST_IsEmpty(location)
    AND ST_IsValid(location)
    AND ST_X(location) BETWEEN -180 AND 180
    AND ST_Y(location) BETWEEN -90 AND 90
  )
);

CREATE INDEX events_created_at_id_idx ON events (created_at DESC, id DESC);
CREATE INDEX events_location_gix ON events USING GIST (location);
