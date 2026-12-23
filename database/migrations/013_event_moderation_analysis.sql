CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

CREATE TABLE event_moderation_analysis (
  event_id uuid PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  consent_at timestamptz,
  consent_policy_version text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed')),
  local_signals text[] NOT NULL DEFAULT '{}'::text[],
  gemini_signals text[] NOT NULL DEFAULT '{}'::text[],
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  processing_at timestamptz,
  analyzed_at timestamptz,
  CHECK ((consent_at IS NULL) = (consent_policy_version IS NULL)),
  CHECK (consent_policy_version IS NULL OR (consent_policy_version <> '' AND length(consent_policy_version) <= 40)),
  CHECK (local_signals <@ ARRAY['personal_data', 'duplicate']::text[]),
  CHECK (gemini_signals <@ ARRAY['inappropriate', 'threat']::text[])
);

CREATE INDEX event_moderation_analysis_pending_idx
  ON event_moderation_analysis (next_attempt_at, event_id)
  WHERE status IN ('pending', 'processing');

CREATE INDEX event_moderation_analysis_signals_idx
  ON event_moderation_analysis (event_id)
  WHERE cardinality(local_signals) > 0 OR cardinality(gemini_signals) > 0;

CREATE INDEX events_duplicate_lookup_idx
  ON events (locality_source_code, category, created_at DESC)
  WHERE title NOT LIKE 'SIMULACIÓN · %';

CREATE INDEX events_duplicate_title_trgm_idx
  ON events USING gin (lower(title) gin_trgm_ops)
  WHERE title NOT LIKE 'SIMULACIÓN · %';
