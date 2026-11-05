//! Durable, replayable invalidations. Clients fetch the current evidence bundle
//! after a change; this is not a queue claiming exclusive ownership of work.
use std::{sync::Arc, time::Duration};

use axum::{
    Extension, Json,
    extract::{Query, State},
    http::StatusCode,
};
use sentori_ingest_token::IngestContext;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

use crate::state::AppState;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatchQuery {
    cursor: Option<String>,
    limit: Option<i64>,
    wait_seconds: Option<u64>,
}

pub(super) fn cursor(project: Uuid, revision: i64) -> String {
    format!("v1:{project}:{revision}")
}

pub(super) fn parse_cursor(value: Option<&str>, project: Uuid) -> Option<i64> {
    let Some(value) = value else { return Some(0) };
    let prefix = format!("v1:{project}:");
    let number = value.strip_prefix(&prefix)?;
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    number.parse::<i64>().ok().filter(|v| *v >= 0)
}

pub async fn watch(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    query: Result<Query<WatchQuery>, axum::extract::rejection::QueryRejection>,
) -> (StatusCode, Json<Value>) {
    if let Err(e) = super::api::require_api_scope(&ctx) {
        return e;
    }
    let Ok(Query(q)) = query else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid_watch_query"})),
        );
    };
    let Some(after) = parse_cursor(q.cursor.as_deref(), ctx.project_id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid_cursor"})),
        );
    };
    let limit = q.limit.unwrap_or(50);
    let wait = q.wait_seconds.unwrap_or(0);
    if !(1..=200).contains(&limit) || wait > 25 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid_watch_query"})),
        );
    }
    let Ok(_permit) = state.issue_watch_slots.try_acquire() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "watch_capacity", "retryable": true, "retryAfterSeconds": 1})),
        );
    };
    let deadline = tokio::time::Instant::now() + Duration::from_secs(wait);
    loop {
        match page(&state.pool, ctx.project_id, after, limit).await {
            Ok(Some(body)) => {
                if body["changes"].as_array().is_some_and(|a| !a.is_empty())
                    || tokio::time::Instant::now() >= deadline
                {
                    return (StatusCode::OK, Json(body));
                }
            }
            Ok(None) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error": "cursor_ahead"})),
                );
            }
            Err(e) => {
                tracing::warn!(error = %e, "issue watch failed");
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(json!({"error": "watch_unavailable", "retryable": true})),
                );
            }
        }
        tokio::time::sleep_until(
            (tokio::time::Instant::now() + Duration::from_secs(1)).min(deadline),
        )
        .await;
    }
}

/// Only publishers lock the head. Ingest can commit new outbox rows while a
/// publisher works; even rows with an older allocated id are picked up next time.
pub(super) async fn page(
    pool: &sqlx::PgPool,
    project: Uuid,
    after: i64,
    limit: i64,
) -> Result<Option<Value>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL statement_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO issue_feed_heads(project_id) VALUES ($1) ON CONFLICT DO NOTHING")
        .bind(project)
        .execute(&mut *tx)
        .await?;
    let (mut head,): (i64,) =
        sqlx::query_as("SELECT revision FROM issue_feed_heads WHERE project_id = $1 FOR UPDATE")
            .bind(project)
            .fetch_one(&mut *tx)
            .await?;
    if after > head {
        return Ok(None);
    }
    let pending = sqlx::query(
        "DELETE FROM issue_feed_pending WHERE id IN \
         (SELECT id FROM issue_feed_pending WHERE project_id = $1 ORDER BY id LIMIT 1000) \
         RETURNING id, issue_id, kind, recorded_at",
    )
    .bind(project)
    .fetch_all(&mut *tx)
    .await?;
    let mut pending = pending;
    pending.sort_by_key(|r| r.get::<i64, _>("id"));
    // One SQL insert, with publication revisions independent of outbox ids.
    let ids: Vec<Uuid> = pending.iter().map(|r| r.get("issue_id")).collect();
    let kinds: Vec<String> = pending.iter().map(|r| r.get("kind")).collect();
    let times: Vec<time::OffsetDateTime> = pending.iter().map(|r| r.get("recorded_at")).collect();
    sqlx::query(
        "INSERT INTO issue_feed(project_id, revision, issue_id, kind, recorded_at) \
        SELECT $1, $2 + n, iid, k, t FROM unnest($3::uuid[], $4::text[], $5::timestamptz[]) \
        WITH ORDINALITY AS changes(iid, k, t, n)",
    )
    .bind(project)
    .bind(head)
    .bind(&ids)
    .bind(&kinds)
    .bind(&times)
    .execute(&mut *tx)
    .await?;
    head += i64::try_from(ids.len()).unwrap_or(1000);
    sqlx::query("UPDATE issue_feed_heads SET revision = $2 WHERE project_id = $1")
        .bind(project)
        .bind(head)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let rows = sqlx::query(
        "SELECT revision, issue_id, kind, recorded_at FROM issue_feed \
        WHERE project_id = $1 AND revision > $2 ORDER BY revision LIMIT $3",
    )
    .bind(project)
    .bind(after)
    .bind(limit + 1)
    .fetch_all(pool)
    .await?;
    let has_more = rows.len() > usize::try_from(limit).unwrap_or(200) || pending.len() == 1000;
    let mut next = after;
    let changes: Vec<Value> = rows
        .iter()
        .take(usize::try_from(limit).unwrap_or(200))
        .map(|r| {
            next = r.get("revision");
            let issue: Uuid = r.get("issue_id");
            json!({
                "cursor": cursor(project, next), "issueId": issue,
                "kind": r.get::<String, _>("kind"),
                "recordedAt": crate::wire_time::rfc3339(r.get("recorded_at")),
                "bundleUrl": format!("/api/issues/{issue}/bundle?format=json"),
            })
        })
        .collect();
    Ok(Some(
        json!({"schemaVersion": 1, "projectId": project, "changes": changes,
        "nextCursor": cursor(project, next), "hasMore": has_more}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursors_are_versioned_project_bound_and_lossless() {
        let project = Uuid::now_v7();
        assert_eq!(parse_cursor(None, project), Some(0));
        assert_eq!(
            parse_cursor(Some(&cursor(project, i64::MAX)), project),
            Some(i64::MAX)
        );
        assert_eq!(
            parse_cursor(Some(&cursor(Uuid::now_v7(), 1)), project),
            None
        );
        for suffix in ["-1", "+1", "", "9223372036854775808", "1:2"] {
            assert_eq!(
                parse_cursor(Some(&format!("v1:{project}:{suffix}")), project),
                None
            );
        }
    }
}
