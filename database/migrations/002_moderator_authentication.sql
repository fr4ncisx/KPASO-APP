CREATE TABLE moderator_allowlist (
  issuer text COLLATE "C" NOT NULL CHECK (issuer <> '' AND length(issuer) <= 2048),
  subject text COLLATE "C" NOT NULL CHECK (subject <> '' AND length(subject) <= 512),
  role text NOT NULL CHECK (role IN ('moderator', 'admin')),
  active boolean NOT NULL DEFAULT false,
  mfa_verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject)
);

CREATE TABLE admin_sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  issuer text COLLATE "C" NOT NULL,
  subject text COLLATE "C" NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  absolute_expires_at timestamptz NOT NULL,
  FOREIGN KEY (issuer, subject) REFERENCES moderator_allowlist (issuer, subject) ON DELETE CASCADE,
  CHECK (absolute_expires_at > created_at),
  CHECK (absolute_expires_at <= created_at + interval '8 hours'),
  CHECK (last_seen_at >= created_at)
);

CREATE TABLE admin_login_transactions (
  state_hash bytea PRIMARY KEY CHECK (octet_length(state_hash) = 32),
  browser_binding_hash bytea NOT NULL CHECK (octet_length(browser_binding_hash) = 32),
  nonce text NOT NULL CHECK (nonce <> '' AND length(nonce) <= 128),
  code_verifier text NOT NULL CHECK (length(code_verifier) BETWEEN 43 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at),
  CHECK (expires_at <= created_at + interval '5 minutes')
);

CREATE INDEX admin_login_transactions_browser_idx ON admin_login_transactions (browser_binding_hash);

CREATE FUNCTION revoke_moderator_sessions() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.active AND NOT NEW.active THEN
    DELETE FROM admin_sessions WHERE issuer = OLD.issuer AND subject = OLD.subject;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER moderator_inactivation_revokes_sessions
AFTER UPDATE OF active ON moderator_allowlist
FOR EACH ROW
EXECUTE FUNCTION revoke_moderator_sessions();
