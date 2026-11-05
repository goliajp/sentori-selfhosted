//! `/api/*` — the AI closed loop.
//!
//! Bearer api-scope token; every route is bound to the token's
//! project. The loop an agent runs without any human or Jira:
//!
//! ```text
//! GET  /api/issues?status=open      → pick work
//! GET  /api/issues/{id}/bundle     → full evidence (markdown)
//! POST /api/issues/{id}/notes      → "fixed in abc123, probe planted"
//! POST /api/issues/{id}/resolve    → anchor on the fixing release
//! ```

use std::sync::Arc;

use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::IntoResponse,
};
use sentori_ingest_token::{IngestContext, Scope};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use tracing::warn;
use uuid::Uuid;

use crate::state::AppState;

/// Machine diagnostics and empty watch heartbeats must never be cached.
pub async fn no_store(mut response: axum::response::Response) -> axum::response::Response {
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("private, no-store"),
    );
    response
}

pub(super) fn require_api_scope(ctx: &IngestContext) -> Result<(), (StatusCode, Json<Value>)> {
    if ctx.scope == Scope::Api {
        Ok(())
    } else {
        Err((
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": "api_token_required",
                "hint": "this endpoint needs an `api`-scope token; the one used is `ingest` and ships inside the app",
            })),
        ))
    }
}

pub async fn project(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_api_scope(&ctx)?;
    let project: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'name',name,'createdAt',created_at) FROM projects WHERE id=$1",
    ).bind(ctx.project_id).fetch_optional(&state.pool).await.map_err(|error| api_internal(&error))?;
    project
        .map(|project| Json(json!({"project":project})))
        .ok_or((
            StatusCode::NOT_FOUND,
            Json(json!({"error":"project_not_found"})),
        ))
}

pub async fn apps(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_api_scope(&ctx)?;
    let apps = super::admin::apps::summaries(&state.pool, ctx.project_id)
        .await
        .map_err(|error| api_internal(&error))?;
    Ok(Json(json!({"projectId":ctx.project_id,"apps":apps})))
}

fn api_internal(error: &sqlx::Error) -> (StatusCode, Json<Value>) {
    warn!(%error, "project API query failed");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({"error":"internal"})),
    )
}

/// Load an issue and require it to belong to the token's project.
async fn load_scoped(
    state: &Arc<AppState>,
    ctx: &IngestContext,
    issue_id: Uuid,
) -> Result<(), (StatusCode, Json<Value>)> {
    let row: Option<(Uuid,)> = sqlx::query_as("SELECT project_id FROM issues WHERE id = $1")
        .bind(issue_id)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| {
            warn!(error = %e, "issue lookup failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error": "database_unavailable"})),
            )
        })?;
    match row {
        Some((pid,)) if pid == ctx.project_id => Ok(()),
        Some(_) | None => Err((
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "issue_not_found" })),
        )),
    }
}

#[derive(Deserialize)]
pub struct ListQuery {
    pub status: Option<String>,
    pub kind: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    #[serde(flatten)]
    pub filters: crate::event_filter::EventFilter,
}

pub async fn list(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    Query(q): Query<ListQuery>,
) -> (StatusCode, Json<Value>) {
    if let Err(e) = require_api_scope(&ctx) {
        return e;
    }
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0);
    if offset < 0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"invalid_issue_filter"})),
        );
    }
    let status = q.status.as_deref().unwrap_or("open");
    if !["open", "resolved", "ignored", "all"].contains(&status)
        || q.kind
            .as_deref()
            .is_some_and(|kind| !["error", "warn", "trace", "assert", "probe"].contains(&kind))
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"invalid_issue_filter"})),
        );
    }
    let filters = match q.filters.validated() {
        Ok(value) => value,
        Err(error) => return error,
    };
    if let Some(app_id) = q.filters.app_id {
        let exists: Result<bool, _> =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM apps WHERE id=$1 AND project_id=$2)")
                .bind(app_id)
                .bind(ctx.project_id)
                .fetch_one(&state.pool)
                .await;
        match exists {
            Ok(true) => (),
            Ok(false) => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error":"app_not_found"})),
                );
            }
            Err(error) => return api_internal(&error),
        }
    }
    let filtered = filters["appId"] != Value::Null
        || filters["platform"] != Value::Null
        || filters["environment"] != Value::Null
        || filters["release"] != Value::Null
        || filters["tags"] != json!([]);
    let sql = super::issues::ISSUE_LIST_SQL
        .replace("{event_predicate}", &crate::event_filter::predicate(6));
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(status)
        .bind(ctx.project_id)
        .bind(q.kind.as_deref())
        .bind(vec![ctx.project_id])
        .bind(limit)
        .bind(filters)
        .bind(None::<String>)
        .bind("impact")
        .bind("all")
        .bind(offset)
        .bind(filtered)
        .fetch_all(&state.pool)
        .await;
    let rows = match rows {
        Ok(rows) => rows,
        Err(error) => return api_internal(&error),
    };
    let total = rows.first().map_or(0, |row| row.get::<i64, _>("total"));
    let out: Vec<Value> = rows
        .iter()
        .filter(|row| row.get::<Option<Uuid>, _>("id").is_some())
        .map(|row| {
            let mut value = super::issues::issue_row_json(row);
            value["regressed"] = json!(
                row.get::<Option<time::OffsetDateTime>, _>("regressed_at")
                    .is_some()
            );
            value
        })
        .collect();
    let next = offset.saturating_add(i64::try_from(out.len()).unwrap_or(i64::MAX));
    let next_offset = (next < total).then_some(next);
    (
        StatusCode::OK,
        Json(
            json!({"issues":out,"total":total,"limit":limit,"offset":offset,"nextOffset":next_offset}),
        ),
    )
}

pub async fn bundle(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    Path(issue_id): Path<Uuid>,
    Query(q): Query<BundleQuery>,
) -> axum::response::Response {
    if let Err(e) = require_api_scope(&ctx) {
        return e.into_response();
    }
    if !matches!(q.format.as_deref(), None | Some("json" | "markdown")) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid_bundle_format"})),
        )
            .into_response();
    }
    if let Err(e) = load_scoped(&state, &ctx, issue_id).await {
        return e.into_response();
    }
    match crate::bundle::assemble(&state.pool, issue_id).await {
        Ok(b) => {
            if q.format.as_deref() == Some("json") {
                (StatusCode::OK, Json(b.json)).into_response()
            } else {
                (
                    StatusCode::OK,
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/markdown; charset=utf-8",
                    )],
                    b.markdown,
                )
                    .into_response()
            }
        }
        Err(crate::bundle::BundleError::NotFound) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "issue_not_found" })),
        )
            .into_response(),
        Err(e) => {
            tracing::warn!(error = %e, "bundle assembly failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "internal" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
pub struct BundleQuery {
    #[serde(default)]
    pub format: Option<String>,
}

/// Diagnostic bytes use the same machine credential as the evidence bundle.
/// Both the uploader's project and the event's issue must match.
pub async fn attachment(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    Path((issue_id, att_ref)): Path<(Uuid, Uuid)>,
) -> axum::response::Response {
    if let Err(e) = require_api_scope(&ctx) {
        return e.into_response();
    }
    let row = sqlx::query(
        "SELECT a.media_type, a.blob_hash FROM event_attachments a \
         JOIN events e ON e.id = a.event_id AND e.project_id = a.project_id \
         WHERE a.project_id = $1 AND e.issue_id = $2 AND a.ref = $3",
    )
    .bind(ctx.project_id)
    .bind(issue_id)
    .bind(att_ref)
    .fetch_optional(&state.pool)
    .await;
    match row {
        Ok(Some(row)) => {
            let hash: String = row.get("blob_hash");
            let Ok(hash) = hash.parse() else {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            };
            match state.attachments.get(&hash).await {
                Ok(bytes) => (
                    StatusCode::OK,
                    [
                        (
                            axum::http::header::CONTENT_TYPE,
                            row.get::<String, _>("media_type"),
                        ),
                        (
                            axum::http::header::CACHE_CONTROL,
                            "private, no-store".to_string(),
                        ),
                        (
                            axum::http::header::CONTENT_DISPOSITION,
                            "attachment".to_string(),
                        ),
                    ],
                    bytes,
                )
                    .into_response(),
                Err(_) => (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error": "attachment_not_found"})),
                )
                    .into_response(),
            }
        }
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "attachment_not_found"})),
        )
            .into_response(),
        Err(e) => {
            warn!(error = %e, "api attachment lookup failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error": "database_unavailable"})),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
pub struct NoteBody {
    pub body: String,
}

pub async fn add_note(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    Path(issue_id): Path<Uuid>,
    Json(body): Json<NoteBody>,
) -> (StatusCode, Json<Value>) {
    if let Err(e) = require_api_scope(&ctx) {
        return e;
    }
    if let Err(e) = load_scoped(&state, &ctx, issue_id).await {
        return e;
    }
    // NULL actor + agent marker: the activity stream distinguishes
    // automation from humans by the body, not a user row.
    super::issues::record_activity(
        &state,
        issue_id,
        None,
        "note",
        json!({ "text": body.body, "via": "api" }),
    )
    .await;
    (StatusCode::CREATED, Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveBody {
    #[serde(default)]
    pub release: Option<String>,
}

pub async fn resolve(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    Path(issue_id): Path<Uuid>,
    Json(body): Json<ResolveBody>,
) -> (StatusCode, Json<Value>) {
    if let Err(e) = require_api_scope(&ctx) {
        return e;
    }
    if let Err(e) = load_scoped(&state, &ctx, issue_id).await {
        return e;
    }
    let r = sqlx::query(
        "UPDATE issues SET status = 'resolved', resolved_at = now(), \
         resolved_in_release = $2, regressed_at = NULL, regressed_in_release = NULL \
         WHERE id = $1",
    )
    .bind(issue_id)
    .bind(body.release.as_deref())
    .execute(&state.pool)
    .await;
    if let Err(e) = r {
        tracing::warn!(error = %e, "api resolve failed");
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "internal" })),
        );
    }
    super::issues::record_activity(
        &state,
        issue_id,
        None,
        "status",
        json!({ "to": "resolved", "inRelease": body.release, "via": "api" }),
    )
    .await;
    (StatusCode::OK, Json(json!({ "ok": true })))
}

/// Matches `/v1/events:batch`'s ceiling in spirit: a scan of a large
/// codebase is still a bounded thing, and an unbounded one is a way to
/// hold a connection open indefinitely.
const MAX_PROBE_REFS: usize = 1000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeSyncBody {
    pub release: String,
    pub refs: Vec<String>,
}

/// POST /api/probes:sync — the CLI's static-scan registration: every
/// `sentori.probe(ref)` found in the source at release-upload time
/// lands here, so a silent probe is visibly
/// alive — distinguishable from deleted code.
pub async fn probes_sync(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    Json(body): Json<ProbeSyncBody>,
) -> (StatusCode, Json<Value>) {
    if let Err(e) = require_api_scope(&ctx) {
        return e;
    }
    // A CLI scanning a large codebase sends what it finds, and there
    // was no ceiling at all — one request could carry a million refs
    // and a million round trips with it. `/v1/events:batch` caps at
    // 200 for the same reason; this is the same shape of endpoint.
    if body.refs.len() > MAX_PROBE_REFS {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({
                "error": "too_many_refs",
                "detail": format!("at most {MAX_PROBE_REFS} refs per call"),
                "sent": body.refs.len(),
            })),
        );
    }

    // Deduplicate before the insert. Postgres refuses to let one
    // statement's ON CONFLICT DO UPDATE touch the same row twice, and
    // a static scan that finds the same `sentori.probe(ref)` in two
    // files sends it twice — which the old row-at-a-time loop
    // tolerated by accident and a single statement does not.
    let mut seen = std::collections::HashSet::new();
    let refs: Vec<String> = body
        .refs
        .iter()
        .filter(|r| seen.insert(r.as_str()))
        .cloned()
        .collect();
    let ids: Vec<Uuid> = refs.iter().map(|_| Uuid::now_v7()).collect();

    // One statement. The loop counted only successes and reported the
    // number, so a database error left the caller with
    // `registered: 3` for five refs and nothing to act on — not even
    // a log line.
    let inserted = sqlx::query(
        "INSERT INTO probes (id, project_id, ref, first_registered_release, last_seen_release) \
         SELECT i, $2, r, $3, $3 FROM unnest($1::uuid[], $4::text[]) AS t(i, r) \
         ON CONFLICT (project_id, ref) \
         DO UPDATE SET last_seen_release = EXCLUDED.last_seen_release",
    )
    .bind(&ids)
    .bind(ctx.project_id)
    .bind(&body.release)
    .bind(&refs)
    .execute(&state.pool)
    .await;

    if let Err(e) = inserted {
        warn!(project_id = %ctx.project_id, error = %e, "probes.sync failed");
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "internal" })),
        );
    }

    (
        StatusCode::OK,
        Json(json!({
            "registered": refs.len(),
            "duplicatesIgnored": body.refs.len() - refs.len(),
            "release": body.release,
        })),
    )
}
