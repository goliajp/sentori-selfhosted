//! Frames from the text of `exception.stacktrace`.
//!
//! OpenTelemetry carries a stack as the runtime printed it. The formats of
//! Java, Python, V8 (Node) and Go are read into `{file, function, line}`
//! frames, innermost first, so grouping sees a stack rather than a message.
//! `inApp` is left out: the intake cannot tell the service's code from its
//! libraries. A trace in any other format yields no frames.

use serde_json::{Value, json};

const MAX_FRAMES: usize = 100;

pub fn frames(text: &str) -> Vec<Value> {
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    let mut out = if lines.iter().any(|l| l.starts_with("File \"")) {
        let mut python: Vec<Value> = lines.iter().filter_map(|l| python(l)).collect();
        // python prints the innermost call last
        python.reverse();
        python
    } else if lines.iter().any(|l| l.starts_with("goroutine ")) {
        go(&lines)
    } else {
        lines.iter().filter_map(|l| java_or_v8(l)).collect()
    };
    out.truncate(MAX_FRAMES);
    out
}

fn frame(file: &str, function: Option<&str>, line: Option<u64>) -> Value {
    let mut frame = json!({ "file": file });
    if let Some(function) = function.filter(|f| !f.is_empty()) {
        frame["function"] = json!(function);
    }
    if let Some(line) = line {
        frame["line"] = json!(line);
    }
    frame
}

/// `File "app/orders.py", line 12, in total`
fn python(line: &str) -> Option<Value> {
    let rest = line.strip_prefix("File \"")?;
    let (file, rest) = rest.split_once('"')?;
    let rest = rest.strip_prefix(", line ")?;
    let (number, function) = match rest.split_once(", in ") {
        Some((number, function)) => (number, Some(function)),
        None => (rest, None),
    };
    Some(frame(file, function, number.trim().parse().ok()))
}

/// Java `at com.x.Orders.total(Orders.java:12)` and
/// V8 `at total (/srv/orders.js:12:5)` or `at /srv/orders.js:12:5`.
fn java_or_v8(line: &str) -> Option<Value> {
    let rest = line.strip_prefix("at ")?;
    if let Some(open) = rest.rfind('(')
        && let Some(inner) = rest[open + 1..].strip_suffix(')')
    {
        let function = rest[..open].trim();
        return Some(location(inner, Some(function)));
    }
    Some(location(rest, None))
}

/// `Orders.java:12`, `/srv/orders.js:12:5`, `Native Method`.
fn location(text: &str, function: Option<&str>) -> Value {
    let mut parts = text.rsplitn(3, ':');
    let last = parts.next().unwrap_or(text);
    let middle = parts.next();
    let first = parts.next();
    match (first, middle, last.parse::<u64>().ok()) {
        // file:line:column
        (Some(file), Some(line), Some(_)) if line.parse::<u64>().is_ok() => {
            frame(file, function, line.parse().ok())
        }
        // file:line, where the file may itself hold a colon
        (_, Some(_), Some(line)) => {
            let file = text.rsplit_once(':').map_or(text, |(file, _)| file);
            frame(file, function, Some(line))
        }
        _ => frame(text, function, None),
    }
}

/// `main.total(...)` followed by `\t/srv/orders.go:12 +0x1d`.
fn go(lines: &[&str]) -> Vec<Value> {
    lines
        .windows(2)
        .filter_map(|pair| {
            let function = pair[0].strip_suffix(')')?.rsplit_once('(')?.0;
            let place = pair[1].split(" +").next()?;
            let (file, line) = place.rsplit_once(':')?;
            Some(frame(file, Some(function), Some(line.parse().ok()?)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::frames;
    use serde_json::json;

    #[test]
    fn java_frames_keep_class_method_file_and_line() {
        let text = "java.lang.IllegalStateException: closed\n\tat com.shop.Orders.total(Orders.java:88)\n\tat java.base/java.lang.Thread.run(Native Method)\n\t... 3 more";
        assert_eq!(
            frames(text),
            vec![
                json!({"file": "Orders.java", "function": "com.shop.Orders.total", "line": 88}),
                json!({"file": "Native Method", "function": "java.base/java.lang.Thread.run"}),
            ]
        );
    }

    #[test]
    fn python_frames_are_reversed_to_innermost_first() {
        let text = "Traceback (most recent call last):\n  File \"/srv/app.py\", line 3, in handle\n    total()\n  File \"/srv/orders.py\", line 12, in total\n    raise KeyError\nKeyError: 'sku'";
        assert_eq!(
            frames(text),
            vec![
                json!({"file": "/srv/orders.py", "function": "total", "line": 12}),
                json!({"file": "/srv/app.py", "function": "handle", "line": 3}),
            ]
        );
    }

    #[test]
    fn v8_frames_with_and_without_a_function() {
        let text = "TypeError: x is undefined\n    at total (/srv/orders.js:12:5)\n    at /srv/server.js:40:9\n    at async Promise.all (index 0)";
        assert_eq!(
            frames(text)[..2],
            [
                json!({"file": "/srv/orders.js", "function": "total", "line": 12}),
                json!({"file": "/srv/server.js", "line": 40}),
            ]
        );
    }

    #[test]
    fn go_frames_pair_the_function_with_the_next_line() {
        let text = "panic: boom\n\ngoroutine 1 [running]:\nmain.total(...)\n\t/srv/orders.go:12 +0x1d\nmain.main()\n\t/srv/main.go:7 +0x25";
        assert_eq!(
            frames(text),
            vec![
                json!({"file": "/srv/orders.go", "function": "main.total", "line": 12}),
                json!({"file": "/srv/main.go", "function": "main.main", "line": 7}),
            ]
        );
    }

    #[test]
    fn unknown_text_gives_no_frames() {
        assert_eq!(
            frames("something went wrong"),
            Vec::<serde_json::Value>::new()
        );
    }
}
