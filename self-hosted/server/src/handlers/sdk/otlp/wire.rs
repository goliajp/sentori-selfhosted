//! Building `/v1/events:batch` events from translated records.

use serde_json::{Map, Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use super::attrs::Origin;

const MAX_MESSAGE: usize = 4096;
const MAX_NAME: usize = 200;

/// Namespace of the ids given to translated records. An exporter that retries
/// a request sends the same records, which then map to the same ids and are
/// stored once.
const NAMESPACE: Uuid = Uuid::from_u128(0x6f74_6c70_2d73_656e_746f_7269_2d69_6e74);

/// Scoped to the project: event ids are unique across the instance, and two
/// projects sending the same record must not collide.
pub fn id(project: Uuid, key: &[u8]) -> Uuid {
    Uuid::new_v5(&NAMESPACE, &[project.as_bytes().as_slice(), key].concat())
}

/// Nanoseconds since the epoch, or arrival when the exporter left it at zero.
pub fn time(nanos: u64) -> OffsetDateTime {
    if nanos == 0 {
        return OffsetDateTime::now_utc();
    }
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(nanos))
        .unwrap_or_else(|_| OffsetDateTime::now_utc())
}

pub fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

pub fn message(text: &str) -> String {
    clip(text, MAX_MESSAGE)
}

/// A stable name for a message that carries ids or counts.
pub fn name_of(message: &str) -> String {
    let mut out = String::new();
    let mut digits = false;
    for c in message.chars() {
        if c.is_ascii_digit() {
            if !digits {
                out.push('#');
            }
            digits = true;
        } else {
            out.push(c);
            digits = false;
        }
    }
    clip(out.trim(), MAX_NAME)
}

pub struct Draft<'a> {
    pub origin: &'a Origin,
    pub id: Uuid,
    pub kind: &'static str,
    pub occurred_at: OffsetDateTime,
    pub name: Option<String>,
    pub payload: Map<String, Value>,
}

impl Draft<'_> {
    pub fn into_json(self) -> Value {
        let mut payload = self.origin.payload();
        payload.extend(self.payload);
        let mut event = json!({
            "id": self.id,
            "kind": self.kind,
            "occurredAt": crate::wire_time::rfc3339(self.occurred_at),
            "platform": "server",
            "release": self.origin.release,
            "environment": self.origin.environment,
            "payload": payload,
        });
        if let Some(name) = self.name {
            event["name"] = json!(name);
        }
        event
    }
}

#[cfg(test)]
mod tests {
    use super::{name_of, time};

    #[test]
    fn names_collapse_digit_runs() {
        assert_eq!(
            name_of("order 1234 failed after 3 tries"),
            "order # failed after # tries"
        );
    }

    #[test]
    fn a_zero_timestamp_means_arrival() {
        let before = time::OffsetDateTime::now_utc();
        assert!(time(0) >= before);
        assert_eq!(
            time(1_700_000_000_000_000_000).unix_timestamp(),
            1_700_000_000
        );
    }
}
