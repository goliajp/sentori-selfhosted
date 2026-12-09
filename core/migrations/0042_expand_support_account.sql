-- Support account: one configured account that sees every project like the
-- owner but cannot manage users. It starts without a password; the account
-- holder sets one through a one-time setup link.
-- Expand-only: the previous binary rejects the unknown role (session lookup
-- fails closed) and cannot verify the '!unset' password sentinel.
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('superadmin', 'admin', 'support'));
CREATE UNIQUE INDEX users_single_support_idx ON users ((role)) WHERE role = 'support';

-- Non-null means the owner disabled the account. Startup never clears it.
ALTER TABLE users ADD COLUMN disabled_at TIMESTAMPTZ;

ALTER TABLE password_resets ADD COLUMN purpose TEXT NOT NULL DEFAULT 'reset'
    CHECK (purpose IN ('reset', 'setup'));
