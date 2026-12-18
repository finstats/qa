//! `qa-check json <path>…`: what the shell stages used `python3 -c "…print(d.get('x'))"` for.
//!
//! Reads one JSON document from stdin and prints each path's value on one line, separated by spaces,
//! spelled the way Python's `print` spelled it, because the stages compare against those spellings:
//! `True`, `False`, `None` (also for a missing key), strings bare, numbers as they are. A path is
//! dotted (`tasks.0.state`); an array index is a number.
use crate::Outcome;
use serde_json::Value;
use std::io::Read;

pub fn read(paths: &[&str]) -> Outcome {
    let doc = stdin()?;
    Ok(paths.iter().map(|p| python_str(get(&doc, p))).collect::<Vec<_>>().join(" "))
}

/// The one JSON document on stdin.
pub fn stdin() -> Result<Value, String> {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).map_err(|e| format!("stdin is not text: {e}"))?;
    serde_json::from_str(&input).map_err(|e| format!("not JSON: {e}"))
}

pub fn get<'a>(doc: &'a Value, path: &str) -> Option<&'a Value> {
    if path.is_empty() {
        return Some(doc);
    }
    path.split('.').try_fold(doc, |v, key| match v {
        Value::Object(m) => m.get(key),
        Value::Array(a) => key.parse::<usize>().ok().and_then(|i| a.get(i)),
        _ => None,
    })
}

/// What `print(x)` shows for a value that came from `json.load`.
pub fn python_str(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => "None".into(),
        Some(Value::Bool(true)) => "True".into(),
        Some(Value::Bool(false)) => "False".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(other) => python_repr(other),
    }
}

fn python_repr(v: &Value) -> String {
    match v {
        Value::Null => "None".into(),
        Value::Bool(b) => if *b { "True" } else { "False" }.into(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'")),
        Value::Array(a) => format!("[{}]", a.iter().map(python_repr).collect::<Vec<_>>().join(", ")),
        Value::Object(m) => format!("{{{}}}", m.iter().map(|(k, x)| format!("'{k}': {}", python_repr(x))).collect::<Vec<_>>().join(", ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn prints_what_python_printed() {
        let d = json!({"a": true, "b": false, "c": null, "s": "idle_socket", "n": 1, "t": [{"state": "ok"}]});
        assert_eq!(python_str(get(&d, "a")), "True");
        assert_eq!(python_str(get(&d, "b")), "False");
        assert_eq!(python_str(get(&d, "c")), "None");
        assert_eq!(python_str(get(&d, "missing")), "None");
        assert_eq!(python_str(get(&d, "s")), "idle_socket");
        assert_eq!(python_str(get(&d, "n")), "1");
        assert_eq!(python_str(get(&d, "t.0.state")), "ok");
    }
}
