ALTER TABLE events
  ADD COLUMN severity text NOT NULL DEFAULT 'unknown'
    CHECK (severity IN ('unknown', 'informational', 'caution', 'high', 'critical')),
  ADD COLUMN severity_source text CHECK (severity_source IN ('ai', 'moderator')),
  ADD CONSTRAINT events_severity_attribution_check CHECK (severity = 'unknown' OR severity_source IS NOT NULL);

ALTER TABLE event_moderation_analysis
  ADD COLUMN ai_severity text CHECK (ai_severity IN ('unknown', 'informational', 'caution', 'high', 'critical')),
  ADD COLUMN severity_model text CHECK (length(severity_model) BETWEEN 1 AND 120),
  ADD COLUMN severity_policy_version text CHECK (length(severity_policy_version) BETWEEN 1 AND 40);

CREATE TABLE event_severity_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  actor_issuer text COLLATE "C" NOT NULL CHECK (length(actor_issuer) BETWEEN 1 AND 2048),
  actor_subject text COLLATE "C" NOT NULL CHECK (length(actor_subject) BETWEEN 1 AND 512),
  actor_role text NOT NULL CHECK (actor_role IN ('moderator', 'admin')),
  from_severity text NOT NULL CHECK (from_severity IN ('unknown', 'informational', 'caution', 'high', 'critical')),
  to_severity text NOT NULL CHECK (to_severity IN ('unknown', 'informational', 'caution', 'high', 'critical')),
  reason_code text NOT NULL CHECK (reason_code IN ('classification_error', 'new_context')),
  acted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (from_severity <> to_severity)
);

CREATE INDEX event_severity_audit_event_idx ON event_severity_audit (event_id, id);
CREATE INDEX events_severity_review_idx ON events (created_at, id) WHERE severity IN ('high', 'critical');
