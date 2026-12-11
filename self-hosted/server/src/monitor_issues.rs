//! A monitor going down is also an issue of its project, so it appears in the
//! issue list and the issue feed next to errors; recovery resolves it and the
//! next outage reopens it as a regression.
use serde_json::json;
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::pipeline::{IncomingEvent, Kind};

/// All monitors report as one service, so they form one app of the project.
pub const SERVICE: &str = "sentori-monitors";

pub struct Transition {
    pub project: Uuid,
    pub monitor: Uuid,
    pub event: Uuid,
    pub name: String,
    pub url: String,
    pub failure: Option<String>,
    pub down: bool,
}

fn event(t: &Transition) -> IncomingEvent {
    let failure = t.failure.as_deref().unwrap_or("unexpected_status");
    IncomingEvent {
        id: t.event,
        project_id: t.project,
        kind: Kind::Error,
        platform: "server".into(),
        occurred_at: OffsetDateTime::now_utc(),
        release: String::new(),
        environment: "production".into(),
        name: None,
        surface: json!({}),
        user_key: None,
        payload: json!({
            "service": { "name": SERVICE },
            "app": { "identifier": SERVICE },
            "error": {
                "type": "MonitorDown",
                "message": format!("{} is down: {failure}", t.name),
                // the monitor id keeps each monitor its own issue; a message
                // would have its digits collapsed by grouping
                "stack": [{ "inApp": true, "file": "monitors", "function": t.monitor.to_string() }],
            },
            "monitor": { "id": t.monitor, "name": t.name, "url": t.url, "failure": failure },
        }),
    }
}

/// Run after the monitor transition committed. A failure here leaves the
/// monitor incident and its notifications intact.
pub async fn follow(pool: &PgPool, t: Transition) {
    let result = if t.down {
        crate::pipeline::ingest(pool, event(&t), false)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    } else {
        resolve(pool, t.project, t.monitor)
            .await
            .map_err(|e| e.to_string())
    };
    if let Err(error) = result {
        tracing::warn!(%error, monitor = %t.monitor, "monitor issue update failed");
    }
}

async fn resolve(pool: &PgPool, project: Uuid, monitor: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE issues SET status='resolved',resolved_at=now() WHERE status='open' AND id=(SELECT issue_id FROM events WHERE project_id=$1 AND platform='server' AND payload->'monitor'->>'id'=$2 ORDER BY received_at DESC LIMIT 1)")
        .bind(project)
        .bind(monitor.to_string())
        .execute(pool)
        .await?;
    Ok(())
}
