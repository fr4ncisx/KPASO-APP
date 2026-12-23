CREATE TABLE event_reports (
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  browser_hash bytea NOT NULL CHECK (octet_length(browser_hash) = 32),
  reason text NOT NULL CHECK (reason IN ('duplicate', 'misleading', 'inappropriate', 'personal_data')),
  PRIMARY KEY (event_id, browser_hash)
);
