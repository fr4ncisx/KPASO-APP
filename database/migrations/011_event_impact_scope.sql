ALTER TABLE events
  ADD COLUMN impact_scope text NOT NULL DEFAULT 'unspecified'
  CHECK (impact_scope IN ('point', 'block', 'blocks', 'neighborhood', 'locality', 'unspecified'));
