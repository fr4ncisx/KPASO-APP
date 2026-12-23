ALTER TABLE moderator_allowlist RENAME COLUMN mfa_verified_at TO approved_at;

CREATE TABLE admin_email_challenges (
  browser_hash bytea PRIMARY KEY CHECK (octet_length(browser_hash) = 32),
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  issuer text COLLATE "C" NOT NULL,
  subject text COLLATE "C" NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  FOREIGN KEY (issuer, subject) REFERENCES moderator_allowlist (issuer, subject) ON DELETE CASCADE,
  UNIQUE (issuer, subject)
);

CREATE TABLE admin_refresh_tokens (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  session_hash bytea NOT NULL REFERENCES admin_sessions(token_hash) ON DELETE CASCADE,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admin_refresh_tokens_session_idx ON admin_refresh_tokens (session_hash);
CREATE INDEX admin_email_challenges_expiry_idx ON admin_email_challenges (expires_at);
