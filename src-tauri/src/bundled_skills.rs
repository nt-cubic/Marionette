//! Bundled global skills seeded into `~/.marionette/plugins/skills/` once.
//!
//! Some capabilities only work when the agent knows they exist — e.g. the
//! ` ```spec ` generative-card renderer is invisible unless a skill documents
//! its syntax and limits. Every agent already receives global skills from the
//! plugin layer (`plugins/skills/` is default-on prompt lending, see
//! docs/agents/plugins.md), so seeding one SKILL.md there makes it available
//! to all agents without touching any agent's own config.
//!
//! Idempotency contract (2026-12-21):
//! - A skill is written only when this install has never seeded that id
//!   (`plugins/bundled-skills.json` records the handed-out ids).
//! - An existing directory with the same id — the user's own skill, or one
//!   they already installed — is never overwritten; it simply counts as seeded.
//! - Deleting or disabling (`.disabled`) the seeded skill later is respected:
//!   the state file survives, so the next start does not resurrect it.
//! - Disk failures are non-fatal at startup (callers log a warning); a failed
//!   write is not recorded as seeded, so the next start can retry.

use std::path::Path;

use serde::{Deserialize, Serialize};

pub struct BundledSkill {
    pub id: &'static str,
    pub body: &'static str,
}

pub const BUNDLED_SKILLS: &[BundledSkill] = &[BundledSkill {
    id: "marionette-spec-cards",
    body: include_str!("../bundled-skills/marionette-spec-cards/SKILL.md"),
}];

const STATE_FILE: &str = "bundled-skills.json";

#[derive(Default, Serialize, Deserialize)]
struct SeedState {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    seeded: Vec<String>,
}

fn load_state(path: &Path) -> SeedState {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return SeedState::default();
    };
    serde_json::from_str::<SeedState>(&raw).unwrap_or_default()
}

fn save_state(path: &Path, state: &SeedState) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create plugins dir failed: {e}"))?;
    }
    let body = serde_json::to_string_pretty(state)
        .map_err(|e| format!("serialize bundled skill state failed: {e}"))?;
    crate::storage::write_atomic(path, &format!("{body}\n"))
        .map_err(|e| format!("write bundled skill state failed: {e}"))
}

/// Seed missing bundled skills under `plugins_root` (the `~/.marionette/plugins`
/// folder). Returns how many were newly written this call.
pub fn seed_all_at(plugins_root: &Path) -> Result<usize, String> {
    let state_path = plugins_root.join(STATE_FILE);
    let mut state = load_state(&state_path);
    let skills_root = plugins_root.join("skills");
    let mut written = 0usize;
    let mut changed = false;

    for skill in BUNDLED_SKILLS {
        if state.seeded.iter().any(|id| id == skill.id) {
            continue;
        }
        let target = skills_root.join(skill.id);
        // A skill is a folder containing SKILL.md. If the user already owns one
        // under this id, never overwrite it (still remember the id was handed
        // out so deleting it later is not undone by the next start).
        if !target.join("SKILL.md").exists() {
            std::fs::create_dir_all(&target)
                .map_err(|e| format!("create skill dir failed: {e}"))?;
            std::fs::write(target.join("SKILL.md"), skill.body)
                .map_err(|e| format!("write skill {} failed: {e}", skill.id))?;
            written += 1;
        }
        // Existing user folder: never overwrite, but remember we've handed
        // this id out so deleting it later is not re-seeded.
        state.seeded.push(skill.id.to_string());
        changed = true;
    }

    if changed {
        state.version = 1;
        save_state(&state_path, &state)?;
    }
    Ok(written)
}

/// Startup entry: seed into the user's global plugin folder.
pub fn seed_all() -> Result<usize, String> {
    let root = crate::app_paths::global_dir()?.join("plugins");
    seed_all_at(&root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context_inventory::Collector;

    fn temp_plugins_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "Marionette-bundled-skills-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn visible_skills(plugins_root: &Path) -> Vec<crate::context_inventory::SkillSpec> {
        let mut collector = Collector::default();
        crate::context_inventory::scan_skills_dir_for_test(
            &plugins_root.join("skills"),
            "marionette",
            &mut collector,
        );
        collector.skills
    }

    #[test]
    fn seeds_skill_once_and_is_discoverable_by_inventory() {
        let root = temp_plugins_dir("seed");
        let written = seed_all_at(&root).unwrap();
        assert_eq!(written, BUNDLED_SKILLS.len());

        let skill = &BUNDLED_SKILLS[0];
        let file = root.join("skills").join(skill.id).join("SKILL.md");
        assert!(file.exists(), "SKILL.md should be written");
        let body = std::fs::read_to_string(&file).unwrap();
        assert!(body.contains("```spec"), "skill must document spec fences");
        assert!(body.contains("\"type\": \"card\""));
        assert!(body.contains("131072"), "limits must be documented");
        assert!(root.join(STATE_FILE).exists(), "seed state must be recorded");

        let skills = visible_skills(&root);
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].id, skill.id);
        assert_eq!(skills[0].name, "spec-cards");
        assert!(!skills[0].description.is_empty());
        assert_eq!(skills[0].sources, vec!["marionette".to_string()]);
        assert!(skills[0].agents.is_empty(), "global skills lend to every agent");

        // Second start: nothing new, the user's edits survive.
        std::fs::write(&file, "---\nname: edited\ndescription: mine\n---\n").unwrap();
        assert_eq!(seed_all_at(&root).unwrap(), 0);
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "---\nname: edited\ndescription: mine\n---\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn deletion_and_disable_are_not_undone_on_next_start() {
        let root = temp_plugins_dir("respect");
        let skill = &BUNDLED_SKILLS[0];
        let dir = root.join("skills").join(skill.id);
        seed_all_at(&root).unwrap();
        // User disables it: marker stays, and a restart must not remove it.
        std::fs::write(dir.join(".disabled"), b"").unwrap();
        seed_all_at(&root).unwrap();
        assert!(dir.join(".disabled").exists());
        assert!(visible_skills(&root).is_empty());

        // User deletes it: restart must not resurrect it.
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(seed_all_at(&root).unwrap(), 0);
        assert!(!dir.exists(), "deleted bundled skill must stay deleted");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn existing_user_skill_with_same_id_is_not_overwritten() {
        let root = temp_plugins_dir("user-skill");
        let skill = &BUNDLED_SKILLS[0];
        let dir = root.join("skills").join(skill.id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("SKILL.md"),
            "---\nname: custom\ndescription: user owned\n---\n",
        )
        .unwrap();
        assert_eq!(seed_all_at(&root).unwrap(), 0);
        assert_eq!(
            std::fs::read_to_string(dir.join("SKILL.md")).unwrap(),
            "---\nname: custom\ndescription: user owned\n---\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
