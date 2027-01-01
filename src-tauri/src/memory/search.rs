//! A bounded, disposable FTS index for the eligible, non-pinned notes only.
//! Build it on overflow, never for the ordinary all-fit case. No prompt,
//! derived index or embeddings are persisted to disk.
use super::{now_ms, packing, scopes, MemoryCard, MemoryEntry};
use crate::spaces::Space;
use rusqlite::{params, Connection};
use std::cmp::Reverse;
use std::collections::BTreeSet;

fn cjk(ch: char) -> bool {
    matches!(ch as u32, 0x3040..=0x30ff | 0x3400..=0x9fff | 0xac00..=0xd7af | 0x20000..=0x323af)
}

// unicode61 treats a Chinese sentence as one token. Index overlapping
// two-character words instead, keeping an isolated character searchable.
fn words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut prev = None;
    let mut pair = false;
    for ch in text.chars().chain(std::iter::once(' ')) {
        if cjk(ch) {
            if !word.is_empty() {
                out.push(std::mem::take(&mut word));
            }
            if let Some(left) = prev {
                out.push(format!("{left}{ch}"));
                pair = true;
            }
            prev = Some(ch);
        } else {
            if let Some(last) = prev.take() {
                if !pair {
                    out.push(last.to_string());
                }
                pair = false;
            }
            if ch.is_alphanumeric() {
                word.push(ch.to_ascii_lowercase());
            } else if !word.is_empty() {
                out.push(std::mem::take(&mut word));
            }
        }
    }
    out
}

fn scores(
    entries: &[(u8, &MemoryEntry)],
    query: &str,
    budget: usize,
) -> rusqlite::Result<Vec<f64>> {
    let mut result = vec![0.0; entries.len()];
    let tail: String = query
        .chars()
        .rev()
        .take(1536)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let mut distinct = BTreeSet::new();
    let terms = words(&tail)
        .into_iter()
        .rev()
        .filter(|word| word.len() >= 2 && word.len() <= 128 && distinct.insert(word.clone()))
        .take(48)
        .map(|word| format!("\"{word}\""))
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Ok(result);
    }
    let mut conn = Connection::open_in_memory()?;
    conn.execute_batch(
        "PRAGMA temp_store=MEMORY; CREATE VIRTUAL TABLE notes USING fts5(title,body,content='');",
    )?;
    let tx = conn.transaction()?;
    {
        let mut insert = tx.prepare("INSERT INTO notes(rowid,title,body) VALUES(?1,?2,?3)")?;
        let mut bytes = 0;
        for (i, (_, entry)) in entries.iter().enumerate() {
            if entry.pinned || entry.text.len() + entry.title.len() > budget.saturating_mul(4) {
                continue;
            }
            bytes += entry.text.len() + entry.title.len();
            if bytes > 2 * 1024 * 1024 {
                break;
            }
            insert.execute(params![
                i as i64 + 1,
                words(&entry.title).join(" "),
                words(&entry.text).join(" ")
            ])?;
        }
    }
    tx.commit()?;
    let mut select =
        conn.prepare("SELECT rowid, bm25(notes, 2.5, 1.0) FROM notes WHERE notes MATCH ?1")?;
    let mut hits = select.query([terms.join(" OR ")])?;
    while let Some(row) = hits.next()? {
        let id: i64 = row.get(0)?;
        let score: f64 = row.get(1)?;
        if let Some(slot) = result.get_mut((id - 1) as usize) {
            *slot = -score;
        }
    }
    Ok(result)
}

pub(super) fn select(
    entries: &[MemoryEntry],
    project: Option<&str>,
    space: Option<&Space>,
    query: &str,
) -> MemoryCard {
    let budget = space.map_or(packing::DEFAULT_BUDGET, |s| s.memory_tokens as usize);
    let mut ranked = entries
        .iter()
        .filter(|e| e.enabled && !e.text.trim().is_empty())
        .filter_map(|e| scopes::tier(e, project, space).map(|tier| (tier, e)))
        .collect::<Vec<_>>();
    ranked.sort_by_key(|(tier, e)| (*tier, !e.pinned, Reverse(e.updated_at_ms)));
    let all = packing::pack(ranked.iter().map(|(_, e)| *e), budget);
    if all.eligible == all.included || all.included == 0 || query.trim().is_empty() {
        return all;
    }
    let Ok(weights) = scores(&ranked, query, budget) else {
        return all;
    };
    let now = now_ms();
    let mut order: Vec<_> = ranked
        .into_iter()
        .zip(weights)
        .map(|((tier, e), weight)| {
            let days = now.saturating_sub(e.updated_at_ms) as f64 / 86_400_000.0;
            let relevance = weight * (0.6 + 0.4 / (1.0 + days / 30.0));
            (tier, e, relevance)
        })
        .collect();
    order.sort_by(|(ta, a, sa), (tb, b, sb)| {
        ta.cmp(tb)
            .then_with(|| b.pinned.cmp(&a.pinned))
            .then_with(|| sb.total_cmp(sa))
            .then_with(|| b.updated_at_ms.cmp(&a.updated_at_ms))
    });
    packing::pack(order.iter().map(|(_, e, _)| *e), budget)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::new_entry;
    fn note(project: Option<&str>, group: Option<&str>, text: &str) -> MemoryEntry {
        let mut e = new_entry("manual", "", text, None, None);
        e.set_scope(project.map(str::to_owned), group.map(str::to_owned));
        e
    }
    #[test]
    fn no_cross_scope_leak_even_without_a_project() {
        let entries = vec![
            note(None, None, "GLOBAL"),
            note(Some("p"), None, "PROJECT"),
            note(Some("q"), None, "FOREIGN"),
            note(Some("p"), Some("a"), "ALPHA"),
            note(Some("p"), Some("b"), "BETA"),
            note(Some("q"), Some("a"), "OTHER"),
            new_entry("claude-auto", "", "AMBIGUOUS", None, None),
        ];
        assert_eq!(select(&entries, None, None, "").eligible, 1);
        assert_eq!(select(&entries, Some("p"), None, "").eligible, 2);
        let mut group = Space {
            project_id: "p".into(),
            id: "a".into(),
            memory_tokens: 2000,
            ..Default::default()
        };
        let card = select(&entries, Some("p"), Some(&group), "");
        let body = card.text.unwrap();
        assert_eq!(card.included, 3);
        assert!(body.find("ALPHA").unwrap() < body.find("PROJECT").unwrap());
        assert!(body.find("PROJECT").unwrap() < body.find("GLOBAL").unwrap());
        group.skip_project_memory = true;
        let card = select(
            &entries,
            Some("p"),
            Some(&group),
            "FOREIGN BETA OTHER AMBIGUOUS",
        );
        assert_eq!(card.eligible, 2);
        assert!(!card.text.unwrap().contains("PROJECT"));
    }

    #[test]
    fn chinese_relevance_wins_under_pressure_but_never_beats_a_pin() {
        let group = Space {
            project_id: "p".into(),
            id: "a".into(),
            memory_tokens: 256,
            ..Default::default()
        };
        let mut a = note(
            Some("p"),
            Some("a"),
            &format!("遮罩尺寸{}", "甲".repeat(119)),
        );
        let mut b = note(
            Some("p"),
            Some("a"),
            &format!("颜色搭配{}", "乙".repeat(119)),
        );
        b.updated_at_ms = 1;
        a.updated_at_ms = now_ms();
        let hits = scores(&[(0, &a), (0, &b)], "处理颜色搭配 AND (\")*", 256).unwrap();
        assert!(hits[1] > hits[0]);
        let select_one =
            |entries: &[MemoryEntry]| select(entries, Some("p"), Some(&group), "颜色搭配");
        let card = select_one(&[a.clone(), b.clone()]);
        assert_eq!((card.included, card.eligible), (1, 2));
        assert!(card.text.unwrap().contains("颜色搭配"));
        a.pinned = true;
        assert!(select_one(&[a, b]).text.unwrap().contains("遮罩尺寸"));
    }
}
