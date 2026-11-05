#![allow(clippy::too_many_lines)]
//! Database contract tests. Run explicitly with DATABASE_URL pointing to a
//! disposable PostgreSQL admin database (sqlx creates a database per test).
use super::issue_watch::{cursor, page, parse_cursor};
use crate::{blob_store::AttachmentStore, state::AppState};
use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use sentori_ingest_token::{Scope, TokenStore};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

type TestResult = Result<(), Box<dyn std::error::Error + Send + Sync>>;

#[sqlx::test(migrations = false)]
async fn upgrade_seeds_existing_issues_and_restore_does_not_duplicate_notifications(
    pool: PgPool,
) -> TestResult {
    static MIGRATIONS: sqlx::migrate::Migrator = sqlx::migrate!("../../core/migrations");
    for migration in MIGRATIONS.iter().filter(|m| m.version < 41) {
        sqlx::raw_sql(migration.sql.as_ref()).execute(&pool).await?;
    }
    let pid = project(&pool).await?;
    let iid = issue(&pool, pid).await?;
    let upgrade = MIGRATIONS
        .iter()
        .find(|m| m.version == 41)
        .ok_or("feed migration")?;
    sqlx::raw_sql(upgrade.sql.as_ref()).execute(&pool).await?;
    let initial = page(&pool, pid, 0, 50).await?.ok_or("page")?;
    assert_eq!(initial["changes"][0]["issueId"], json!(iid));
    assert_eq!(initial["changes"][0]["kind"], "snapshot");
    // A full restore brings its own feed; trigger suppression is local to that
    // transaction and cannot suppress ordinary mutations on later connections.
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL sentori.restore_issue_feed = 'on'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE issues SET group_title = 'restored' WHERE id = $1")
        .bind(iid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let empty = page(&pool, pid, revision(&initial, pid)?, 50)
        .await?
        .ok_or("page")?;
    assert_eq!(empty["changes"], json!([]));
    sqlx::query("UPDATE issues SET group_title = 'live again' WHERE id = $1")
        .bind(iid)
        .execute(&pool)
        .await?;
    let live = page(&pool, pid, revision(&initial, pid)?, 50)
        .await?
        .ok_or("page")?;
    assert_eq!(live["changes"][0]["kind"], "updated");
    Ok(())
}

#[sqlx::test(migrations = "../../core/migrations")]
async fn watch_heartbeat_wakeup_capacity_and_database_failure(pool: PgPool) -> TestResult {
    let pid = project(&pool).await?;
    let state = Arc::new(AppState::new(
        pool.clone(),
        AttachmentStore::Memory(Arc::new(sentori_attachment_store::MemoryBlobStore::new())),
    ));
    let router = super::router(state.clone());
    let (token_id, token) = TokenStore::new(pool.clone())
        .create(pid, Scope::Api, "watcher")
        .await?;
    let (status, body) = get(&router, "/api/issues/watch?waitSeconds=1", &token).await?;
    assert_eq!(status, StatusCode::OK);
    let empty: Value = serde_json::from_slice(&body)?;
    assert_eq!(empty["changes"], json!([]));
    let path = format!(
        "/api/issues/watch?waitSeconds=2&cursor={}",
        empty["nextCursor"].as_str().ok_or("cursor")?
    );
    let (response, created) = tokio::join!(get(&router, &path, &token), async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        issue(&pool, pid).await
    });
    let (status, body) = response?;
    assert_eq!(status, StatusCode::OK);
    let changed: Value = serde_json::from_slice(&body)?;
    assert_eq!(changed["changes"][0]["issueId"], json!(created?));
    for query in ["limit=not-a-number", "waitSeconds=26", "unknown=true"] {
        let (status, body) = get(&router, &format!("/api/issues/watch?{query}"), &token).await?;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(
            serde_json::from_slice::<Value>(&body)?["error"],
            "invalid_watch_query"
        );
    }
    let all_slots = state.issue_watch_slots.acquire_many(64).await?;
    assert_eq!(
        get(&router, "/api/issues/watch", &token).await?.0,
        StatusCode::TOO_MANY_REQUESTS
    );
    drop(all_slots);
    pool.close().await;
    let ctx = sentori_ingest_token::IngestContext {
        token_id,
        project_id: pid,
        scope: Scope::Api,
    };
    let (status, body) = super::api::list(
        axum::Extension(ctx),
        axum::extract::State(state.clone()),
        axum::extract::Query(serde_json::from_value::<super::api::ListQuery>(json!({}))?),
    )
    .await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body.0["error"], "internal");
    let (status, body) = super::issue_watch::watch(
        axum::Extension(ctx),
        axum::extract::State(state),
        Ok(axum::extract::Query(
            super::issue_watch::WatchQuery::default(),
        )),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body.0["error"], "watch_unavailable");
    Ok(())
}

async fn project(pool: &PgPool) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO projects(id, name) VALUES ($1, 'watch test')")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(id)
}

async fn issue(pool: &PgPool, project: Uuid) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO issues(id, project_id, fingerprint, kind, group_title, first_seen, last_seen) \
        VALUES ($1, $2, $3, 'error', 'Checkout failed', now(), now())",
    )
    .bind(id)
    .bind(project)
    .bind(id.to_string())
    .execute(pool)
    .await?;
    Ok(id)
}

fn revision(body: &Value, project: Uuid) -> Result<i64, &'static str> {
    parse_cursor(body["nextCursor"].as_str(), project).ok_or("missing cursor")
}

#[sqlx::test(migrations = "../../core/migrations")]
async fn late_commit_is_not_skipped_and_rollback_is_invisible(pool: PgPool) -> TestResult {
    let pid = project(&pool).await?;
    let early = Uuid::now_v7();
    let late = Uuid::now_v7();
    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO issue_feed_pending(project_id, issue_id, kind) VALUES ($1, $2, 'updated')",
    )
    .bind(pid)
    .bind(early)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO issue_feed_pending(project_id, issue_id, kind) VALUES ($1, $2, 'updated')",
    )
    .bind(pid)
    .bind(late)
    .execute(&pool)
    .await?;
    let first = page(&pool, pid, 0, 1).await?.ok_or("missing page")?;
    assert_eq!(first["changes"][0]["issueId"], json!(late));
    tx.commit().await?;
    let second = page(&pool, pid, revision(&first, pid)?, 1)
        .await?
        .ok_or("missing page")?;
    assert_eq!(second["changes"][0]["issueId"], json!(early));
    assert_ne!(first["nextCursor"], second["nextCursor"]);
    let mut rollback = pool.begin().await?;
    sqlx::query(
        "INSERT INTO issue_feed_pending(project_id, issue_id, kind) VALUES ($1, $2, 'updated')",
    )
    .bind(pid)
    .bind(early)
    .execute(&mut *rollback)
    .await?;
    rollback.rollback().await?;
    let empty = page(&pool, pid, revision(&second, pid)?, 1)
        .await?
        .ok_or("missing page")?;
    assert_eq!(empty["changes"], json!([]));
    assert_eq!(empty["nextCursor"], second["nextCursor"]);
    Ok(())
}

#[sqlx::test(migrations = "../../core/migrations")]
async fn concurrent_publishers_pagination_replay_and_project_isolation(pool: PgPool) -> TestResult {
    let pid = project(&pool).await?;
    let other = project(&pool).await?;
    for _ in 0..3 {
        issue(&pool, pid).await?;
    }
    issue(&pool, other).await?;
    let (a, b) = tokio::join!(page(&pool, pid, 0, 2), page(&pool, pid, 0, 2));
    let a = a?.ok_or("missing page")?;
    assert_eq!(a, b?.ok_or("missing page")?);
    assert_eq!(a["changes"].as_array().ok_or("missing changes")?.len(), 2);
    assert_eq!(a["hasMore"], true);
    let tail = page(&pool, pid, revision(&a, pid)?, 2)
        .await?
        .ok_or("missing page")?;
    assert_eq!(
        tail["changes"].as_array().ok_or("missing changes")?.len(),
        1
    );
    assert_eq!(tail["hasMore"], false);
    assert_eq!(page(&pool, pid, 0, 2).await?, Some(a));
    assert!(page(&pool, pid, 100, 2).await?.is_none());
    assert_eq!(
        page(&pool, other, 0, 2).await?.ok_or("missing page")?["changes"]
            .as_array()
            .ok_or("missing changes")?
            .len(),
        1
    );
    Ok(())
}

async fn get(
    router: &axum::Router,
    path: &str,
    token: &str,
) -> Result<(StatusCode, Vec<u8>), Box<dyn std::error::Error + Send + Sync>> {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(path)
                .header("Authorization", format!("Bearer {token}"))
                .body(Body::empty())?,
        )
        .await?;
    let status = response.status();
    let body = to_bytes(response.into_body(), 1024 * 1024).await?.to_vec();
    Ok((status, body))
}

#[sqlx::test(migrations = "../../core/migrations")]
async fn machine_reads_evidence_and_late_attachments_without_cross_project_access(
    pool: PgPool,
) -> TestResult {
    let pid = project(&pool).await?;
    let other = project(&pool).await?;
    let iid = issue(&pool, pid).await?;
    let eid = Uuid::now_v7();
    let state = Arc::new(AppState::new(
        pool.clone(),
        AttachmentStore::Memory(Arc::new(sentori_attachment_store::MemoryBlobStore::new())),
    ));
    let hash = state.attachments.put(b"diagnostic log").await?;
    let router = super::router(state.clone());
    let tokens = TokenStore::new(pool.clone());
    let (token_id, token) = tokens.create(pid, Scope::Api, "harness").await?;
    let (_, ingest) = tokens.create(pid, Scope::Ingest, "sdk").await?;
    let (_, foreign) = tokens.create(other, Scope::Api, "foreign").await?;
    assert_eq!(
        get(&router, "/api/issues/watch", &ingest).await?.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        get(&router, "/api/issues/watch?limit=0", &token).await?.0,
        StatusCode::BAD_REQUEST
    );
    let initial = page(&pool, pid, 0, 200).await?.ok_or("missing page")?;
    sqlx::query("INSERT INTO events(id, project_id, issue_id, kind, platform, occurred_at, payload) \
        VALUES ($1, $2, $3, 'error', 'javascript', now(), $4)")
        .bind(eid).bind(pid).bind(iid).bind(json!({"error": {"stack": [{"file": "checkout.ts", "line": 12, "contextLine": "submit(order)"}]}, "signals": [{"kind": "click"}]})).execute(&pool).await?;
    sqlx::query("INSERT INTO issue_activity(id, issue_id, kind, body) VALUES ($1, $2, 'note', $3)")
        .bind(Uuid::now_v7())
        .bind(iid)
        .bind(json!({"text": "investigation"}))
        .execute(&pool)
        .await?;
    let good_ref = Uuid::now_v7();
    let bad_ref = Uuid::now_v7();
    for (reference, owner) in [(good_ref, pid), (bad_ref, other)] {
        sqlx::query("INSERT INTO event_attachments(ref, project_id, event_id, kind, media_type, size_bytes, blob_hash, source, captured_at) \
            VALUES ($1, $2, $3, 'logTail', 'text/plain', 14, $4, 'javascript', now())")
            .bind(reference).bind(owner).bind(eid).bind(hash.to_string()).execute(&pool).await?;
    }
    let path = format!("/api/issues/{iid}/bundle?format=json");
    let (status, body) = get(&router, &path, &token).await?;
    assert_eq!(status, StatusCode::OK);
    let bundle: Value = serde_json::from_slice(&body)?;
    assert_eq!(bundle["schemaVersion"], 1);
    assert_eq!(bundle["evidence"]["missing"], json!([]));
    assert!(bundle["latestEvent"]["occurredAt"].is_string());
    assert_eq!(bundle["activity"][0]["body"]["text"], "investigation");
    assert_eq!(
        bundle["attachments"].as_array().ok_or("attachments")?.len(),
        1
    );
    let attachment = format!("/api/issues/{iid}/attachments/{good_ref}");
    assert_eq!(
        get(&router, &attachment, &token).await?,
        (StatusCode::OK, b"diagnostic log".to_vec())
    );
    assert_eq!(
        get(&router, &attachment, &foreign).await?.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get(
            &router,
            &format!("/api/issues/{iid}/attachments/{bad_ref}"),
            &token
        )
        .await?
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get(&router, &path, &foreign).await?.0,
        StatusCode::NOT_FOUND
    );
    let changes = page(&pool, pid, revision(&initial, pid)?, 200)
        .await?
        .ok_or("missing page")?;
    assert_eq!(changes["changes"].as_array().ok_or("changes")?.len(), 3);
    sqlx::query("UPDATE events SET payload = '{}' WHERE id = $1")
        .bind(eid)
        .execute(&pool)
        .await?;
    let changed = page(&pool, pid, revision(&changes, pid)?, 200)
        .await?
        .ok_or("missing page")?;
    assert_eq!(changed["changes"][0]["kind"], "evidence");
    sqlx::query("DELETE FROM issues WHERE id = $1")
        .bind(iid)
        .execute(&pool)
        .await?;
    let deleted = page(&pool, pid, revision(&changed, pid)?, 200)
        .await?
        .ok_or("missing page")?;
    assert_eq!(deleted["changes"][0]["kind"], "deleted");
    assert_eq!(get(&router, &path, &token).await?.0, StatusCode::NOT_FOUND);
    assert_eq!(
        get(
            &router,
            &format!("/api/issues/watch?cursor={}", cursor(other, 0)),
            &token
        )
        .await?
        .0,
        StatusCode::BAD_REQUEST
    );
    tokens.revoke(token_id).await?;
    assert_eq!(
        get(&router, "/api/issues/watch", &token).await?.0,
        StatusCode::UNAUTHORIZED
    );
    sqlx::query("DELETE FROM projects WHERE id = $1")
        .bind(other)
        .execute(&pool)
        .await?;
    Ok(())
}
