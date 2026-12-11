//! Panic hook: reports a panic as an error of type `panic` with a symbolized
//! stack, flushes for up to two seconds, then calls the previous hook.
//! Whether the process unwinds or aborts is unchanged.

use std::panic::PanicHookInfo;
use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::Client;
use crate::client::Shared;
use crate::event::{self, Kind};

const FLUSH: Duration = Duration::from_secs(2);
// frames of the panic machinery and of this crate, above the code that panicked
const MACHINERY: [&str; 7] = [
    "std::",
    "core::",
    "alloc::",
    "backtrace::",
    "sentori::",
    "rust_begin_unwind",
    "__rust",
];

pub(crate) fn install() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        report(info);
        previous(info);
    }));
}

fn report(info: &PanicHookInfo<'_>) {
    let client = Client::global();
    let Some(s) = &client.0 else { return };
    let message = info
        .payload()
        .downcast_ref::<&str>()
        .map(|m| (*m).to_owned())
        .or_else(|| info.payload().downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "Box<dyn Any>".to_owned());
    let mut data = Map::new();
    if let Some(loc) = info.location() {
        data.insert(
            "location".into(),
            json!(format!("{}:{}", loc.file(), loc.line())),
        );
    }
    if let Some(name) = std::thread::current().name() {
        data.insert("thread".into(), json!(name));
    }
    let error =
        json!({ "type": "panic", "message": event::clip(&message), "stack": stack(s, info) });
    s.push(event::build(s, Kind::Error, None, error, Some(data)));
    client.flush(FLUSH);
}

fn in_app(s: &Shared, function: &str) -> bool {
    // trait impls demangle as `<crate::Type as Trait>::method`
    let function = function.strip_prefix('<').unwrap_or(function);
    s.opts
        .in_app_prefixes
        .iter()
        .any(|p| function.starts_with(p.as_str()))
}

// in-app files are grouped on, so the build machine's checkout path must not
// be part of them
fn display_path(path: &str, in_app: bool) -> String {
    let root = ["/src/", "/tests/", "/examples/", "/benches/"]
        .iter()
        .filter_map(|m| path.rfind(m))
        .max();
    match root {
        Some(i) if in_app => path[i + 1..].to_owned(),
        _ => path.to_owned(),
    }
}

fn stack(s: &Shared, info: &PanicHookInfo<'_>) -> Value {
    let bt = backtrace::Backtrace::new();
    let mut frames = Vec::new();
    for frame in bt.frames() {
        for sym in frame.symbols() {
            let function = sym.name().map(|n| format!("{n:#}")).unwrap_or_default();
            if frames.is_empty()
                && (function.is_empty() || MACHINERY.iter().any(|m| function.starts_with(m)))
            {
                continue;
            }
            let app = in_app(s, &function);
            let mut f = json!({ "function": function, "inApp": app });
            if let Some(file) = sym.filename() {
                f["file"] = json!(display_path(&file.display().to_string(), app));
            }
            if let Some(line) = sym.lineno() {
                f["line"] = json!(line);
            }
            frames.push(f);
        }
    }
    // The panic location (made to point at the caller by `#[track_caller]`) is
    // in the topmost in-app frame. Release builds without debug info have
    // function names but no files, so the location fills them in; with no
    // in-app frame at all it stands in as one.
    if let Some(loc) = info.location() {
        let here = json!({ "file": loc.file(), "line": loc.line() });
        match frames.iter_mut().find(|f| f["inApp"] == json!(true)) {
            Some(top) if top.get("file").is_none() => {
                top["file"] = here["file"].clone();
                top["line"] = here["line"].clone();
            }
            Some(_) => {}
            None => frames.insert(0, json!({ "file": loc.file(), "line": loc.line(), "function": "<panic>", "inApp": true })),
        }
    }
    Value::Array(frames)
}
