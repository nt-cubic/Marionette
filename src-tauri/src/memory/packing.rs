//! Bound the entire block, including framing and headings. Integer quarter
//! tokens keep mixed Chinese/ASCII text independent of UTF-8 byte length.
use super::{source_label, MemoryEntry};

pub(super) const DEFAULT_BUDGET: usize = 2_000;
const HEADER: &str = "<marionette-memory>\n\
    以下是用户的长期偏好与事实（Marionette 跨 agent 共享记忆）。\
    在相关时利用它们；无需主动提及或复述本段。\n";
const FOOTER: &str = "</marionette-memory>";

#[derive(Debug, Default)]
pub(crate) struct MemoryCard {
    pub text: Option<String>,
    pub eligible: usize,
    pub included: usize,
    pub tokens: usize,
    pub unreadable: bool,
}

fn units(text: &str) -> usize {
    text.chars().map(|ch| if ch.is_ascii() { 1 } else { 4 }).sum()
}

pub(super) fn pack<'a>(
    entries: impl IntoIterator<Item = &'a MemoryEntry>,
    budget: usize,
) -> MemoryCard {
    let mut card = MemoryCard::default();
    let mut used = units(HEADER) + units(FOOTER);
    let mut body = String::from(HEADER);
    for entry in entries {
        let text = entry.text.trim();
        if !entry.enabled || text.is_empty() {
            continue;
        }
        card.eligible += 1;
        let title = if entry.title.is_empty() { "（无标题）" } else { &entry.title };
        let scope = if entry.space_id.is_some() { "本分组 · " }
            else if entry.project_id.is_some() { "本项目 · " } else { "" };
        let heading = format!("\n## {}（来源：{}{}）\n", title, scope, source_label(&entry.source));
        let available = budget.saturating_mul(4).saturating_sub(used);
        // Even all ASCII consumes at least one quarter unit per character.
        if text.len() > available {
            continue;
        }
        let cost = units(&heading) + units(text) + 1;
        if cost > available {
            continue;
        }
        used += cost;
        card.included += 1;
        body.push_str(&heading);
        body.push_str(text);
        body.push('\n');
    }
    if card.included != 0 {
        body.push_str(FOOTER);
        card.tokens = used.div_ceil(4);
        card.text = Some(body);
    }
    card
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::new_entry;

    #[test]
    fn budget_counts_mixed_text_and_never_sends_an_empty_wrapper() {
        let a = new_entry("manual", "偏好", &"中".repeat(1000), None, None);
        let b = new_entry("manual", "runtime", &"x".repeat(3200), None, None);
        let tiny = pack([&a], 30);
        assert_eq!((tiny.included, tiny.eligible, tiny.tokens), (0, 1, 0));
        assert!(tiny.text.is_none());
        let card = pack([&a, &b], DEFAULT_BUDGET);
        assert_eq!((card.included, card.eligible), (2, 2));
        assert!(card.tokens <= DEFAULT_BUDGET);
        assert_eq!(units(card.text.as_ref().unwrap()).div_ceil(4), card.tokens);
        let full = pack([&a, &b], card.tokens);
        assert_eq!(full.included, 2);
        let less = pack([&a, &b], card.tokens - 1);
        assert_eq!(less.included, 1);
    }
}
