CREATE TABLE event_moderation_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  actor_issuer text COLLATE "C" NOT NULL CHECK (actor_issuer <> '' AND length(actor_issuer) <= 2048),
  actor_subject text COLLATE "C" NOT NULL CHECK (actor_subject <> '' AND length(actor_subject) <= 512),
  actor_role text NOT NULL CHECK (actor_role IN ('moderator', 'admin')),
  from_hidden boolean NOT NULL,
  to_hidden boolean NOT NULL,
  reason_code text NOT NULL CHECK (reason_code IN (
    'duplicate', 'misleading', 'inappropriate', 'personal_data', 'mistaken_hide', 'new_evidence'
  )),
  acted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (from_hidden <> to_hidden),
  CHECK (
    (to_hidden AND reason_code IN ('duplicate', 'misleading', 'inappropriate', 'personal_data'))
    OR (NOT to_hidden AND reason_code IN ('mistaken_hide', 'new_evidence'))
  )
);

CREATE INDEX event_moderation_audit_event_idx ON event_moderation_audit (event_id, id);
