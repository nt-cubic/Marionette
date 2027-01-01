//! Display projection for pre-searchText JSONL. Only fold well-formed,
//! terminal Marionette sections. Nothing here mutates a transcript or a prompt.
use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;

const TARGETS: &str = "\n\n[Marionette subagent targets selected by the user — pass these exact parameters to marionette_delegate_task when delegating:\n";
const OPEN: &str = "<marionette-session-reference ";
const CLOSE: &str = "</marionette-session-reference>";

fn targets(text: &str) -> (&str, Vec<(&str, &str)>) {
    let Some((body, suffix)) = text.strip_suffix(']').and_then(|s| s.rsplit_once(TARGETS)) else {
        return (text, Vec::new());
    };
    static LINE: OnceLock<Option<Regex>> = OnceLock::new();
    let Some(re) = LINE.get_or_init(|| {
        Regex::new(r#"^- (.+) -> agentId: "([^"]+)"(?: \(use default model\)|, model: "([^"]+)")$"#)
            .ok()
    }) else {
        return (text, Vec::new());
    };
    let mut labels = Vec::new();
    for line in suffix.split('\n') {
        let Some(caps) = re.captures(line) else {
            return (text, Vec::new());
        };
        if let (Some(name), Some(agent), None) = (caps.get(1), caps.get(2), caps.get(3)) {
            if agent.as_str().starts_with("custom-") {
                labels.push((agent.as_str(), name.as_str()));
            }
        }
    }
    (body, labels)
}

fn readable_aliases(body: &str, labels: &[(&str, &str)]) -> String {
    if labels.is_empty() || !body.contains('@') {
        return body.to_owned();
    }
    let mut text = String::new();
    let mut offset = 0;
    for (pos, _) in body.match_indices('@') {
        if pos < offset
            || body[..pos]
                .chars()
                .next_back()
                .is_some_and(|ch| ch.is_ascii_alphanumeric() || "._@%+-".contains(ch))
        {
            continue;
        }
        let after = &body[pos + 1..];
        for &(id, label) in labels {
            let Some(tail) = after.strip_prefix(id) else {
                continue;
            };
            if tail.starts_with(|ch: char| ch.is_ascii_alphanumeric() || "_-".contains(ch))
                || tail.strip_prefix('.').is_some_and(|rest| {
                    rest.starts_with(|ch: char| ch.is_ascii_alphanumeric() || ch == '_')
                })
            {
                continue;
            }
            text.push_str(&body[offset..=pos]);
            text.push_str(label);
            offset = pos + 1 + id.len();
            break;
        }
    }
    text.push_str(&body[offset..]);
    text
}

fn reference(text: &str) -> Option<(&str, &str)> {
    let tail = text.strip_suffix(CLOSE)?;
    let start = tail.rfind(OPEN)?;
    let body = if start == 0 {
        ""
    } else {
        tail[..start].strip_suffix("\n\n")?
    };
    let mut lines = tail[start..].lines();
    let id = lines
        .next()?
        .split_once(" session=\"")?
        .1
        .strip_suffix("\">")?;
    if id.is_empty() || lines.next()? != "" || tail[start..].contains(CLOSE) {
        return None;
    }
    let title = lines.next()?.strip_prefix("## Session reference - ")?;
    if lines.next()?.strip_prefix("- Session ID: ")? != id {
        return None;
    }
    Some((body, title))
}

fn comments<'a>(event: &'a Value, mut text: &'a str) -> Option<(&'a str, Vec<&'a str>)> {
    let mut notes = Vec::new();
    for file in event.get("attachments")?.as_array()? {
        let Some(marks) = file.get("marks").and_then(Value::as_array) else {
            continue;
        };
        for mark in marks {
            let header = format!("{}. {} ", notes.len() + 1, file.get("name")?.as_str()?);
            let (coords, rest) = text.strip_prefix(&header)?.split_once('\n')?;
            if !(coords.starts_with("@ (") || coords.starts_with("rect ("))
                || !coords.ends_with(')')
            {
                return None;
            }
            let comment = mark.get("comment")?.as_str()?.trim();
            let rest = rest
                .strip_prefix("评论：")
                .or_else(|| rest.strip_prefix("Comment: "))?;
            let remaining = rest.strip_prefix(comment)?;
            text = if remaining.is_empty() {
                ""
            } else {
                remaining.strip_prefix("\n\n")?
            };
            notes.push(comment);
        }
    }
    Some((text, notes))
}

pub(super) fn visible(event: &Value) -> String {
    let raw = event.get("text").and_then(Value::as_str).unwrap_or("");
    let (base, notes) = comments(event, raw).unwrap_or((raw, Vec::new()));
    let (mut body, labels) = targets(base);
    let mut refs = Vec::new();
    while refs.len() < 8 {
        let Some((prefix, title)) = reference(body) else {
            break;
        };
        refs.push(title);
        body = prefix;
    }
    let mut output = readable_aliases(body, &labels);
    for piece in refs.into_iter().rev().chain(notes) {
        if !output.is_empty() {
            output.push_str(" · ");
        }
        output.push_str(piece);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_original_titles_and_marks_without_routing_or_quoted_bodies() {
        let text = format!("1. shot.png @ (0.380, 0.600)\n评论：保留这里\n\n看 [图片 #1] @custom-c aa@custom-c.org\n\n{OPEN}version=\"1\" session=\"s2\">\n\n## Session reference - Review\n- Session ID: s2\nPrivate body\n{CLOSE}{TARGETS}- 校对员 -> agentId: \"custom-c\" (use default model)]");
        let old = json!({"text":text, "attachments":[{"name":"shot.png","marks":[{"comment":"保留这里"}]}]});
        assert_eq!(
            visible(&old),
            "看 [图片 #1] @校对员 aa@custom-c.org · Review · 保留这里"
        );
        assert_eq!(old["text"], text);
    }

    #[test]
    fn leaves_incomplete_or_user_authored_examples_intact() {
        for text in [
            format!("Example{TARGETS}not instructions]"),
            format!("{OPEN}version=\"1\" session=\"s1\">\n\n## Session reference - X\n- Session ID: wrong\n{CLOSE}"),
            format!("示例 {OPEN} hand written {CLOSE}"),
        ] {
            assert_eq!(visible(&json!({"text":text})), text);
        }
    }
}
