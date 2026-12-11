-- Heartbeat monitors: the watched service or job posts a check-in, and a missed
-- window counts as a failed check. A heartbeat monitor keeps url '' and
-- next_check_at 'infinity', so an older server's probe worker never claims it;
-- this server schedules it by heartbeat_due_at instead.
ALTER TABLE monitors ADD COLUMN kind TEXT NOT NULL DEFAULT 'http'
    CHECK (kind IN ('http', 'heartbeat'));
ALTER TABLE monitors ADD COLUMN heartbeat_grace_seconds INTEGER
    CHECK (heartbeat_grace_seconds BETWEEN 0 AND 86400);
ALTER TABLE monitors ADD COLUMN heartbeat_due_at TIMESTAMPTZ;
ALTER TABLE monitors ADD COLUMN last_checkin_at TIMESTAMPTZ;
CREATE INDEX monitors_heartbeat_due_idx ON monitors(heartbeat_due_at)
    WHERE kind = 'heartbeat' AND enabled AND deleted_at IS NULL;

-- Each accepted check-in, kept 30 days like monitor_samples.
CREATE TABLE monitor_checkins (
    id UUID PRIMARY KEY,
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    config_version BIGINT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX monitor_checkins_page_idx ON monitor_checkins(monitor_id, received_at DESC);
CREATE INDEX monitor_checkins_retention_idx ON monitor_checkins(received_at);
