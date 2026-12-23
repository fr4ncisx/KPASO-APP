ALTER TABLE publication_requests ADD COLUMN event_id uuid REFERENCES events(id) ON DELETE CASCADE;
UPDATE publication_requests SET event_id = (response #>> '{event,id}')::uuid WHERE response #>> '{event,id}' IS NOT NULL;
CREATE INDEX publication_requests_event_id_idx ON publication_requests(event_id);
