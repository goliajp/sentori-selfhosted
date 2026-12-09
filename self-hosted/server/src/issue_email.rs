//! Presentation for new and regressed issue emails.
use serde_json::Value;
use std::fmt::Write as _;
use uuid::Uuid;

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn shorten(value: &str, limit: usize) -> String {
    let clean = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= limit {
        return clean;
    }
    format!("{}…", clean.chars().take(limit - 1).collect::<String>())
}

pub fn render(
    kind: &str,
    description: &str,
    data: &Value,
    link: &str,
    delivery: Uuid,
) -> (String, String, String) {
    let field = |key: &str| data[key].as_str().map(str::trim).filter(|v| !v.is_empty());
    let project = field("project").unwrap_or("Sentori");
    let group = field("group").unwrap_or("Issue");
    let status = if kind == "issue.regressed" {
        "Regressed"
    } else {
        "New"
    };
    let environment = field("environment");
    let context = environment.map_or_else(
        || shorten(project, 30),
        |v| format!("{} · {}", shorten(project, 30), shorten(v, 20)),
    );
    let signal = if group.eq_ignore_ascii_case("NativeCrash") {
        "native crash"
    } else {
        "issue"
    };
    let summary = if description.trim().is_empty() {
        group
    } else {
        description
    };
    let subject = format!("[{context}] {status} {signal} · {}", shorten(summary, 80));
    let mut text = format!("{status} {signal} in {project}\n\n{summary}\n\n");
    let mut rows = String::new();
    for (label, value) in [
        ("Project", Some(project)),
        ("Environment", environment),
        ("Platform", field("platform")),
        ("Release", field("release")),
        ("Device", field("device")),
        ("OS version", field("os")),
        ("Occurred", field("occurred")),
    ] {
        if let Some(value) = value {
            let _ = writeln!(text, "{label}: {value}");
            let _ = write!(
                rows,
                r#"<tr><th align="left" style="padding:7px 18px 7px 0;color:#475467;font-weight:normal">{label}</th><td style="padding:7px 0;overflow-wrap:anywhere">{}</td></tr>"#,
                escape(value)
            );
        }
    }
    let _ = write!(text, "\nOpen issue: {link}\n\nDelivery ID: {delivery}");
    let html = format!(
        r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#f3f5f8;color:#182230;font:15px/1.5 Arial,sans-serif"><div style="max-width:600px;margin:24px auto;background:white;border:1px solid #d9dee7;border-radius:10px;padding:24px"><strong style="color:#205ad3">Sentori</strong><p style="margin:22px 0 4px;color:#963821">{status} {signal}</p><h1 style="margin:0 0 18px;font-size:21px;line-height:1.35;overflow-wrap:anywhere">{}</h1><table style="width:100%;border-top:1px solid #e1e5eb;border-collapse:collapse;font-size:14px">{rows}</table><p style="margin:20px 0"><a href="{}" style="display:inline-block;padding:9px 16px;background:#205ad3;color:white;text-decoration:none;border-radius:5px">Open issue</a></p><div style="border-top:1px solid #e1e5eb;padding-top:12px;color:#667085;font-size:12px">Delivery ID: {delivery}</div></div></body></html>"#,
        escape(summary),
        escape(link)
    );
    (subject, text, html)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mail_identifies_the_occurrence_and_preserves_the_link() -> std::io::Result<()> {
        let data = json!({"project":"Insight","group":"NativeCrash","platform":"Android","environment":"staging","release":"6.0.26120301 (486)","device":"Google Pixel 9 Pro XL","os":"16","occurred":"2026-12-07 07:53:59 UTC"});
        let summary = "SIGABRT in libjingle_peerconnection_so.so!0x35f9fc";
        let (subject, text, html) = render(
            "issue.new",
            summary,
            &data,
            "https://insight.sentori.golia.jp/issues/example?focus=issue&occurrence=example",
            Uuid::nil(),
        );
        assert_eq!(
            subject,
            format!("[Insight · staging] New native crash · {summary}")
        );
        assert!(html.contains("focus=issue&amp;occurrence=example"));
        assert!(text.contains("Device: Google Pixel 9 Pro XL"));
        for key in [
            "Android",
            "staging",
            "6.0.26120301 (486)",
            "2026-12-07 07:53:59 UTC",
        ] {
            assert!(text.contains(key) && html.contains(key));
        }
        if let Ok(path) = std::env::var("SENTORI_TEST_EMAIL_PREVIEW") {
            std::fs::write(path, html)?;
        }
        Ok(())
    }

    #[test]
    fn escapes_event_data_and_handles_missing_context() {
        let (subject, _, html) = render(
            "issue.regressed",
            "bad <img onerror=1>\r\nline",
            &json!({"project":"P"}),
            "https://example.test/issues/1",
            Uuid::nil(),
        );
        assert!(!subject.contains(['\r', '\n']));
        assert!(subject.contains("Regressed"));
        assert!(html.contains("&lt;img onerror=1&gt;") && !html.contains("<img"));
        assert!(!html.contains(">Device<"));
    }
}
