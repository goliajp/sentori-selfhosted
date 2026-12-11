//! Four bounded probe workers. Leases survive crashes; configuration/generation fence late results.
use sqlx::{PgPool, Row};
use std::time::{Duration, Instant};
use uuid::Uuid;

fn health(ok: bool, failures: i32, threshold: i32) -> (&'static str, i32) {
    if ok {
        ("operational", 0)
    } else {
        let failures = (failures + 1).min(10);
        (
            if failures >= threshold {
                "down"
            } else {
                "degraded"
            },
            failures,
        )
    }
}

async fn cycle(pool: &PgPool) -> Result<bool, sqlx::Error> {
    let token = Uuid::now_v7();
    // A heartbeat monitor is due when its check-in deadline passed; it never
    // reaches next_check_at, which stays 'infinity' for older servers.
    let row = sqlx::query("WITH due AS (SELECT m.id FROM monitors m JOIN instance_settings s ON s.singleton WHERE m.enabled AND m.deleted_at IS NULL AND m.generation=s.generation AND ((m.kind='http' AND m.next_check_at<=now()) OR (m.kind='heartbeat' AND m.heartbeat_due_at<=now())) AND (m.lease_until IS NULL OR m.lease_until<now()) ORDER BY COALESCE(m.heartbeat_due_at,m.next_check_at),m.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED) UPDATE monitors m SET lease_owner=$1,lease_until=now()+interval '45 seconds' FROM due WHERE m.id=due.id RETURNING m.*")
        .bind(token).fetch_optional(pool).await?;
    let Some(row) = row else { return Ok(false) };
    let id: Uuid = row.get("id");
    let started = Instant::now();
    let result = if row.get::<String, _>("kind") == "heartbeat" {
        Err("missed_heartbeat")
    } else {
        let timeout: i32 = row.get("timeout_seconds");
        crate::public_http::probe_with(
            &row.get::<String, _>("url"),
            Duration::from_secs(u64::try_from(timeout).unwrap_or(30)),
            crate::monitor_targets::monitors(),
        )
        .await
    };
    let latency = i32::try_from(started.elapsed().as_millis()).unwrap_or(i32::MAX);
    finish(pool, &row, token, result, latency).await?;
    tracing::debug!(%id, "monitor check complete");
    Ok(true)
}

async fn finish(
    pool: &PgPool,
    claimed: &sqlx::postgres::PgRow,
    token: Uuid,
    result: Result<(u16, Vec<u8>), &'static str>,
    latency: i32,
) -> Result<(), sqlx::Error> {
    let id: Uuid = claimed.get("id");
    let version: i64 = claimed.get("version");
    let mut tx = pool.begin().await?;
    let current=sqlx::query("SELECT m.* FROM monitors m JOIN instance_settings s ON s.singleton WHERE m.id=$1 AND m.version=$2 AND m.lease_owner=$3 AND m.lease_until>now() AND m.generation=s.generation AND m.enabled AND m.deleted_at IS NULL FOR UPDATE OF m")
        .bind(id).bind(version).bind(token).fetch_optional(&mut *tx).await?;
    let Some(row) = current else { return Ok(()) };
    let ok = result
        .as_ref()
        .is_ok_and(|(code, _)| i32::from(*code) == row.get::<i32, _>("expected_status"));
    let failure = match &result {
        Ok(_) if ok => None,
        Ok((_, body)) => {
            Some(failed_dependencies(body).unwrap_or_else(|| "unexpected_status".into()))
        }
        Err(code) => Some((*code).to_owned()),
    };
    let code = result.ok().map(|(code, _)| code);
    let transition = record(&mut tx, &Current::of(&row), code, failure, latency).await?;
    tx.commit().await?;
    if let Some(t) = transition {
        crate::monitor_issues::follow(pool, t).await;
    }
    Ok(())
}

/// Accept a check-in for a live heartbeat monitor of `project`. Returns false
/// when there is no such monitor. Check-ins closer than 10 seconds apart are
/// acknowledged without being stored.
pub async fn checkin(pool: &PgPool, project: Uuid, id: Uuid) -> Result<bool, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let row=sqlx::query("SELECT m.* FROM monitors m JOIN instance_settings s ON s.singleton WHERE m.id=$1 AND m.project_id=$2 AND m.kind='heartbeat' AND m.generation=s.generation AND m.enabled AND m.deleted_at IS NULL FOR UPDATE OF m")
        .bind(id).bind(project).fetch_optional(&mut *tx).await?;
    let Some(row) = row else { return Ok(false) };
    let last: Option<time::OffsetDateTime> = row.get("last_checkin_at");
    let now = time::OffsetDateTime::now_utc();
    if last.is_some_and(|last| now - last < time::Duration::seconds(10)) {
        return Ok(true);
    }
    sqlx::query("INSERT INTO monitor_checkins(id,monitor_id,config_version) VALUES($1,$2,$3)")
        .bind(Uuid::now_v7())
        .bind(id)
        .bind(row.get::<i64, _>("version"))
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE monitors SET last_checkin_at=now(),heartbeat_due_at=now()+(interval_seconds+COALESCE(heartbeat_grace_seconds,0))*interval '1 second' WHERE id=$1")
        .bind(id).execute(&mut *tx).await?;
    // One passing sample per interval keeps availability comparable with probes.
    let sampled: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM monitor_samples WHERE monitor_id=$1 AND config_version=$2 AND ok AND checked_at>now()-$3*interval '1 second')")
        .bind(id).bind(row.get::<i64, _>("version")).bind(row.get::<i32, _>("interval_seconds")).fetch_one(&mut *tx).await?;
    let transition = if !sampled || row.get::<String, _>("status") != "operational" {
        record(&mut tx, &Current::of(&row), None, None, 0).await?
    } else {
        None
    };
    tx.commit().await?;
    if let Some(t) = transition {
        crate::monitor_issues::follow(pool, t).await;
    }
    Ok(true)
}

/// The monitor row an evaluation applies to, read from the caller's locked `SELECT m.*`.
struct Current {
    id: Uuid,
    project: Uuid,
    version: i64,
    name: String,
    url: String,
    heartbeat: bool,
    failures: i32,
    threshold: i32,
    incident: Option<Uuid>,
}

impl Current {
    fn of(row: &sqlx::postgres::PgRow) -> Self {
        Self {
            id: row.get("id"),
            project: row.get("project_id"),
            version: row.get("version"),
            name: row.get("name"),
            url: row.get("url"),
            heartbeat: row.get::<String, _>("kind") == "heartbeat",
            failures: row.get("consecutive_failures"),
            threshold: row.get("failure_threshold"),
            incident: row.get("incident_id"),
        }
    }
}

/// Store one evaluation of a locked monitor row and run the incident
/// transitions; returns the transition for the issue update after commit.
async fn record(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    row: &Current,
    code: Option<u16>,
    failure: Option<String>,
    latency: i32,
) -> Result<Option<crate::monitor_issues::Transition>, sqlx::Error> {
    let ok = failure.is_none();
    let (id, version, heartbeat) = (row.id, row.version, row.heartbeat);
    let (status, failures) = health(ok, row.failures, row.threshold);
    let previous = row.incident;
    let incident = if status == "down" {
        Some(previous.unwrap_or_else(Uuid::now_v7))
    } else if ok {
        None
    } else {
        previous
    };
    let code = if heartbeat { None } else { code.map(i32::from) };
    sqlx::query("INSERT INTO monitor_samples(id,monitor_id,config_version,ok,status_code,latency_ms,error_code) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(Uuid::now_v7()).bind(id).bind(version).bind(ok).bind(code).bind(latency).bind(&failure).execute(&mut **tx).await?;
    // A heartbeat's next deadline moves on a miss here and on a check-in in `checkin`.
    sqlx::query("UPDATE monitors SET status=$2,consecutive_failures=$3,incident_id=$4,lease_owner=NULL,lease_until=NULL,next_check_at=CASE WHEN kind='heartbeat' THEN 'infinity' ELSE now()+interval_seconds*interval '1 second' END,heartbeat_due_at=CASE WHEN kind='heartbeat' AND NOT $5 THEN now()+interval_seconds*interval '1 second' ELSE heartbeat_due_at END WHERE id=$1")
        .bind(id).bind(status).bind(failures).bind(incident).bind(ok).execute(&mut **tx).await?;
    let transition = if previous.is_none() {
        incident.map(|i| (i, "monitor.down"))
    } else if ok {
        previous.map(|i| (i, "monitor.recovered"))
    } else {
        None
    };
    if let Some((incident, kind)) = transition {
        let event = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO monitor_events(id,monitor_id,incident_id,kind) VALUES($1,$2,$3,$4)",
        )
        .bind(event)
        .bind(id)
        .bind(incident)
        .bind(kind)
        .execute(&mut **tx)
        .await?;
        let project = row.project;
        crate::notification_queue::enqueue(tx,crate::notification_queue::Event{
            project,key:format!("monitor:{event}"),kind:kind.into(),payload:serde_json::json!({"event":kind,"title":row.name,"body":status,"route":format!("/status?project={project}&id={id}")}),issue:None,actor:None,target:None,
        }).await?;
        // Both the event and each personal inbox item commit with the measured state.
        sqlx::query("INSERT INTO inbox_items(id,user_id,project_id,monitor_id,monitor_event_id,category,title,body) SELECT gen_random_uuid(),u.id,m.project_id,m.id,$2,'monitor',m.name,$3 FROM monitors m JOIN users u ON u.disabled_at IS NULL AND (u.role IN ('superadmin','support') OR EXISTS(SELECT 1 FROM project_assignments a WHERE a.user_id=u.id AND a.project_id=m.project_id)) LEFT JOIN inbox_preferences p ON p.user_id=u.id WHERE m.id=$1 AND COALESCE(p.monitors,true) ON CONFLICT(user_id,monitor_event_id) DO NOTHING")
            .bind(id).bind(event).bind(status).execute(&mut **tx).await?;
        return Ok(Some(crate::monitor_issues::Transition {
            project,
            monitor: id,
            event,
            name: row.name.clone(),
            url: row.url.clone(),
            failure,
            down: kind == "monitor.down",
        }));
    }
    Ok(None)
}

/// A failing readiness body `{"checks": {"<dependency>": <state>, ...}}` names
/// what failed: `dependency:<name>,...`. A state is healthy when it is `true`,
/// "ok", "pass" or "up", or an object whose `status` is one of those.
fn failed_dependencies(body: &[u8]) -> Option<String> {
    fn healthy(state: &serde_json::Value) -> bool {
        let word = |s: &str| matches!(s.to_ascii_lowercase().as_str(), "ok" | "pass" | "up");
        match state {
            serde_json::Value::Bool(b) => *b,
            serde_json::Value::String(s) => word(s),
            serde_json::Value::Object(o) => o
                .get("status")
                .and_then(serde_json::Value::as_str)
                .is_some_and(word),
            _ => false,
        }
    }
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    let mut code = String::from("dependency:");
    for (name, _) in value
        .get("checks")?
        .as_object()?
        .iter()
        .filter(|(_, s)| !healthy(s))
    {
        let name: String = name
            .chars()
            .filter(|c| c.is_ascii_graphic() && *c != ',')
            .take(40)
            .collect();
        if name.is_empty() || code.len() + name.len() + 1 > 200 {
            continue;
        }
        if !code.ends_with(':') {
            code.push(',');
        }
        code.push_str(&name);
    }
    (!code.ends_with(':')).then_some(code)
}

pub fn spawn(pool: PgPool) {
    for _ in 0..4 {
        let pool = pool.clone();
        tokio::spawn(async move {
            loop {
                match cycle(&pool).await {
                    Ok(true) => {}
                    Ok(false) => tokio::time::sleep(Duration::from_secs(1)).await,
                    Err(error) => {
                        tracing::warn!(%error,"monitor worker failed");
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                }
            }
        });
    }
    tokio::spawn(async move {
        loop {
            // Bounded cleanup, including deleted configurations. Incidents remain auditable.
            for query in [
                "DELETE FROM monitor_samples WHERE id IN (SELECT id FROM monitor_samples WHERE checked_at<now()-interval '30 days' ORDER BY checked_at LIMIT 10000)",
                "DELETE FROM monitor_checkins WHERE id IN (SELECT id FROM monitor_checkins WHERE received_at<now()-interval '30 days' ORDER BY received_at LIMIT 10000)",
            ] {
                if let Err(error) = sqlx::query(query).execute(&pool).await {
                    tracing::warn!(%error, "monitor retention failed");
                }
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{failed_dependencies, health};
    #[test]
    fn readiness_names_failed_dependencies() {
        let body = br#"{"status":"fail","checks":{"redis":"ok","postgres":false,"queue":{"status":"down"},"cache":{"status":"UP"}}}"#;
        assert_eq!(
            failed_dependencies(body).as_deref(),
            Some("dependency:postgres,queue")
        );
        assert_eq!(failed_dependencies(br#"{"checks":{"a":true}}"#), None);
        assert_eq!(failed_dependencies(b"<html>"), None);
        assert_eq!(failed_dependencies(br#"{"checks":["a"]}"#), None);
        let names: Vec<String> = (0..40)
            .map(|i| format!(r#""dep{i:02}-xxxxxxxxxxxx":false"#))
            .collect();
        let many = format!(r#"{{"checks":{{{}}}}}"#, names.join(","));
        let code = failed_dependencies(many.as_bytes()).unwrap_or_default();
        assert!(
            code.len() <= 200 && code.starts_with("dependency:dep00-"),
            "{code}"
        );
    }
    #[test]
    fn threshold_recovery_and_saturation() {
        assert_eq!(health(false, 0, 2), ("degraded", 1));
        assert_eq!(health(false, 1, 2), ("down", 2));
        assert_eq!(health(false, 10, 2), ("down", 10));
        assert_eq!(health(true, 10, 2), ("operational", 0));
        assert_eq!(health(false, 0, 1), ("down", 1));
    }
}
