-- Transactional outbox: ingest never takes a project-wide sequencing lock.
-- Watchers publish only committed outbox rows under a separate project lock.
-- BIGSERIAL alone is NOT a safe cursor: allocation order is not commit order.
CREATE TABLE issue_feed_heads (
    project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    revision BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE issue_feed_pending (
    id BIGSERIAL PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    issue_id UUID NOT NULL,
    kind TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX issue_feed_pending_project_idx ON issue_feed_pending(project_id, id);
CREATE TABLE issue_feed (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    revision BIGINT NOT NULL,
    issue_id UUID NOT NULL,
    kind TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(project_id, revision)
);

CREATE FUNCTION queue_issue_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    pid UUID;
    iid UUID;
    change_kind TEXT;
BEGIN
    -- Full logical restore imports the feed from the same snapshot. Ordinary
    -- imports leave this unset and generate fresh invalidations instead.
    IF current_setting('sentori.restore_issue_feed', true) = 'on' THEN
        RETURN NULL;
    END IF;
    IF TG_TABLE_NAME = 'issues' THEN
        IF TG_OP = 'DELETE' THEN
            pid := OLD.project_id; iid := OLD.id; change_kind := 'deleted';
        ELSE
            pid := NEW.project_id; iid := NEW.id;
            change_kind := CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END;
        END IF;
    ELSIF TG_TABLE_NAME = 'events' THEN
        pid := NEW.project_id; iid := NEW.issue_id; change_kind := 'evidence';
    ELSIF TG_TABLE_NAME = 'event_attachments' THEN
        pid := NEW.project_id; change_kind := 'evidence';
        SELECT issue_id INTO iid FROM events WHERE id = NEW.event_id AND project_id = pid;
    ELSE
        iid := NEW.issue_id; change_kind := 'activity';
        SELECT project_id INTO pid FROM issues WHERE id = iid;
    END IF;
    -- A project cascade has no remaining consumer; don't resurrect its feed.
    IF iid IS NOT NULL AND EXISTS (SELECT 1 FROM projects WHERE id = pid) THEN
        INSERT INTO issue_feed_pending(project_id, issue_id, kind)
        VALUES (pid, iid, change_kind);
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER issues_feed AFTER INSERT OR UPDATE OR DELETE ON issues
    FOR EACH ROW EXECUTE FUNCTION queue_issue_change();
CREATE TRIGGER events_feed AFTER INSERT OR UPDATE OF payload ON events
    FOR EACH ROW EXECUTE FUNCTION queue_issue_change();
CREATE TRIGGER attachments_feed AFTER INSERT ON event_attachments
    FOR EACH ROW EXECUTE FUNCTION queue_issue_change();
CREATE TRIGGER activity_feed AFTER INSERT ON issue_activity
    FOR EACH ROW EXECUTE FUNCTION queue_issue_change();

-- Existing issues are discoverable without a racy list-then-watch handoff.
INSERT INTO issue_feed_pending(project_id, issue_id, kind)
SELECT project_id, id, 'snapshot' FROM issues;
