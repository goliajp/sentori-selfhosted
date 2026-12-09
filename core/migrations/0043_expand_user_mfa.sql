-- Optional TOTP second factor for password accounts.
-- Additive only: a binary that predates it ignores these columns and tables.

ALTER TABLE users ADD COLUMN mfa_secret BYTEA;
-- true when mfa_secret is sealed with the instance master key
ALTER TABLE users ADD COLUMN mfa_secret_sealed BOOLEAN NOT NULL DEFAULT false;
-- null while enrolment is pending confirmation or when the factor is off
ALTER TABLE users ADD COLUMN mfa_enabled_at TIMESTAMPTZ;
-- the last accepted 30-second step; a code is accepted at most once
ALTER TABLE users ADD COLUMN mfa_last_step BIGINT;
ALTER TABLE users ADD CONSTRAINT users_mfa_enabled_has_secret
    CHECK (mfa_enabled_at IS NULL OR mfa_secret IS NOT NULL);

CREATE TABLE user_recovery_codes (
    id         UUID PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash  BYTEA NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    used_at    TIMESTAMPTZ
);
CREATE INDEX user_recovery_codes_user_idx ON user_recovery_codes (user_id);

-- issued after a correct password for an account with a second factor
CREATE TABLE login_challenges (
    id_hash    BYTEA PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX login_challenges_user_idx ON login_challenges (user_id);
