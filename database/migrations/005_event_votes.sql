CREATE TABLE event_votes (
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  browser_hash bytea NOT NULL CHECK (octet_length(browser_hash) = 32),
  value text NOT NULL CHECK (value IN ('up', 'down')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, browser_hash)
);

CREATE INDEX event_votes_event_value_idx ON event_votes (event_id, value);
