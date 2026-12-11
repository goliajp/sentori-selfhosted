//! Read-only checks that run inside the server image.
//!
//! `healthcheck` reports everything an operator should look at, including
//! backup age and recovery drills, so it rarely exits 0. `check` answers a
//! narrower question for upgrade tooling: can the program in this image serve
//! the database it is pointed at? It exits 0 or 1 and never writes.

use std::path::{Path, PathBuf};
use std::time::Duration;

use sentori_snapshot::healthcheck::{self, Check, Status};
use serde::Serialize;

use crate::{db, secret_env};

fn database_url(flag: Option<&str>) -> Option<String> {
    if let Some(url) = flag.filter(|v| !v.trim().is_empty()) {
        return Some(url.to_owned());
    }
    secret_env::read("SENTORI_DATABASE_URL")
        .ok()
        .flatten()
        .or_else(|| secret_env::read("DATABASE_URL").ok().flatten())
}

async fn connect(flag: Option<&str>) -> Option<sqlx::PgPool> {
    let url = database_url(flag)?;
    tokio::time::timeout(Duration::from_secs(3), db::connect(&url))
        .await
        .ok()
        .and_then(Result::ok)
}

fn blob_dir(flag: Option<&Path>) -> Option<PathBuf> {
    flag.map(Path::to_path_buf).or_else(|| {
        std::env::var("SENTORI_ATTACHMENT_STORE")
            .ok()
            .and_then(|v| v.strip_prefix("fs:").map(PathBuf::from))
    })
}

pub async fn healthcheck(
    flag_db: Option<&str>,
    flag_blob_dir: Option<&Path>,
) -> anyhow::Result<()> {
    let pool = connect(flag_db).await;
    let path = blob_dir(flag_blob_dir);
    let report = healthcheck::inspect(pool.as_ref(), path.as_deref()).await;
    println!("{}", serde_json::to_string_pretty(&report)?);
    std::process::exit(report.exit_code());
}

#[derive(Serialize)]
struct Verdict {
    status: Status,
    checks: Vec<Check>,
}

pub async fn check(flag_db: Option<&str>, flag_blob_dir: Option<&Path>) -> anyhow::Result<()> {
    let mut checks = Vec::new();
    match connect(flag_db).await {
        None => checks.push(fail("database", "database_unavailable")),
        Some(pool) => {
            checks.push(pass("database", "database_reachable"));
            let schema =
                tokio::time::timeout(Duration::from_secs(10), healthcheck::serving_schema(&pool))
                    .await;
            checks.push(match schema {
                Ok(Ok(())) => pass("schema", "schema_compatible"),
                Ok(Err(code)) => fail("schema", code),
                Err(_) => fail("schema", "schema_metadata_unavailable"),
            });
        }
    }
    // Only a filesystem store has something local to look at.
    if let Some(path) = blob_dir(flag_blob_dir) {
        let readable =
            tokio::time::timeout(Duration::from_secs(3), tokio::fs::read_dir(&path)).await;
        checks.push(if matches!(readable, Ok(Ok(_))) {
            pass("storage", "storage_directory_readable")
        } else {
            fail("storage", "storage_directory_unreadable")
        });
    }
    let status = checks
        .iter()
        .map(|c| c.status)
        .max()
        .unwrap_or(Status::Pass);
    let verdict = Verdict { status, checks };
    println!("{}", serde_json::to_string(&verdict)?);
    std::process::exit(i32::from(status != Status::Pass));
}

fn pass(id: &'static str, code: &'static str) -> Check {
    Check {
        id,
        status: Status::Pass,
        code,
    }
}

fn fail(id: &'static str, code: &'static str) -> Check {
    Check {
        id,
        status: Status::Fail,
        code,
    }
}
