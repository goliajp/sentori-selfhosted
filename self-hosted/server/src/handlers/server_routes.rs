//! Per-route request summaries from server-side services.
//!
//! A service sends one `http.server` trace per route per minute with the
//! minute's count, 5xx count and latency percentiles. Percentiles of
//! different minutes cannot be combined into an exact percentile, so the
//! window reports the worst minute's p95 next to the exact totals.

use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use uuid::Uuid;

// A field the service sent as something other than a number is left out of
// the sums rather than failing the page.
const NUMBER: &str = "CASE WHEN jsonb_typeof(e.payload #> ARRAY['data', $f]) = 'number' \
                      THEN (e.payload #>> ARRAY['data', $f])::numeric END";

fn number(field: &str) -> String {
    NUMBER.replace("$f", &format!("'{field}'"))
}

pub async fn rows(
    pool: &PgPool,
    project_id: Uuid,
    release: Option<&str>,
    query: Option<&str>,
    hours: i32,
) -> Result<Vec<Value>, sqlx::Error> {
    // Audited: the interpolated expressions come from `number` with
    // compile-time field names; every caller value is a bind parameter.
    let sql = format!(
        "SELECT coalesce(a.identifier, '') AS service,
                coalesce(e.payload #>> '{{data,method}}', '') AS method,
                coalesce(e.payload #>> '{{data,route}}', '') AS route,
                coalesce(sum({count}), 0)::bigint AS requests,
                coalesce(sum({errors}), 0)::bigint AS errors,
                max({p95})::float8 AS worst_p95,
                max({max})::float8 AS max_ms,
                count(*) AS minutes,
                max(e.occurred_at) AS last_seen
         FROM events e
         JOIN issues i ON i.id = e.issue_id
         LEFT JOIN apps a ON a.id = e.app_id
         WHERE e.project_id = $1 AND e.kind = 'trace' AND e.platform = 'server'
           AND i.group_title = 'http.server'
           AND e.received_at > now() - make_interval(hours => $4)
           AND ($2::text IS NULL OR e.release = $2)
           AND ($3::text IS NULL OR strpos(lower(coalesce(a.identifier, '') || ' ' ||
                coalesce(e.payload #>> '{{data,route}}', '')), lower($3)) > 0)
         GROUP BY 1, 2, 3
         ORDER BY errors DESC, worst_p95 DESC NULLS LAST, requests DESC
         LIMIT 200",
        count = number("count"),
        errors = number("errors5xx"),
        p95 = number("p95Ms"),
        max = number("maxMs"),
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(project_id)
        .bind(release)
        .bind(query)
        .bind(hours)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "service": r.get::<String, _>("service"),
                "method": r.get::<String, _>("method"),
                "route": r.get::<String, _>("route"),
                "requests": r.get::<i64, _>("requests"),
                "errors5xx": r.get::<i64, _>("errors"),
                "worstP95Ms": r.get::<Option<f64>, _>("worst_p95"),
                "maxMs": r.get::<Option<f64>, _>("max_ms"),
                "minutes": r.get::<i64, _>("minutes"),
                "lastSeen": crate::wire_time::rfc3339(r.get("last_seen")),
            })
        })
        .collect())
}
