use super::{load, Space};
use crate::context_inventory::ContextSelection;
use crate::models::Session;
use crate::storage::StorageService;
use std::path::{Path, PathBuf};

#[derive(Clone, Default)]
pub(crate) struct SessionContext {
    pub project: Option<String>,
    pub space: Option<Space>,
    pub root: PathBuf,
    pub(crate) global: PathBuf,
    members: Vec<String>,
    session_cwd: PathBuf,
}

impl SessionContext {
    pub fn resolve(storage: &StorageService, sid: &str) -> Result<Self, String> {
        let Some(session) = storage.find_session(sid)? else {
            return Ok(Self::default());
        };
        if session.project_id == crate::app_paths::CHAT_PROJECT_ID {
            return Ok(Self::default());
        }
        let project = storage.project_by_id(&session.project_id)?;
        let global = storage.global_dir();
        let book = load(global, &project.id)?;
        let space = book.for_session(&session).cloned();
        let mut members = vec![session.id];
        members.extend(session.parent_session_id);
        if let Some(lineage) = session.lineage {
            members.push(lineage.parent_session_id);
            members.push(lineage.root_session_id);
        }
        Ok(Self {
            project: Some(project.id),
            space,
            root: PathBuf::from(project.root_path),
            global: global.to_path_buf(),
            session_cwd: PathBuf::from(session.cwd),
            members,
        })
    }

    /// A project session may intentionally use a worktree. Match the
    /// working directory saved for this session, never a stale tab's cwd.
    pub fn verify_launch(&self, cwd: &Path) -> Result<(), String> {
        if self.project.is_none() { return Ok(()); }
        let expected = if self.session_cwd.as_os_str().is_empty() { &self.root } else { &self.session_cwd };
        if cwd == expected || (cwd.is_absolute() && expected.is_absolute()
            && std::fs::canonicalize(cwd).is_ok_and(|real|
                std::fs::canonicalize(expected).is_ok_and(|saved| saved == real))) {
            return Ok(());
        }
        Err(crate::ts!(
            "对话的工作目录已变化。请重新打开对话后再试。",
            "The conversation’s working directory changed. Reopen it before trying again."
        ))
    }

    /// Detect a concurrent move during startup. Once a process has been
    /// primed, reusing it in another space would leak prior context.
    pub fn verify(&self) -> Result<(), String> {
        let Some(project) = &self.project else {
            return Ok(());
        };
        let book = load(&self.global, project)?;
        let current = self
            .members
            .iter()
            .find_map(|id| book.members.get(id))
            .and_then(|id| book.active(id));
        if !same_runtime(current, self.space.as_ref()) {
            return Err(crate::ts!(
                "分组设置已变化，旧会话进程不能继续发送。请重新连接。",
                "Group settings changed. Reconnect before sending with the new context."
            ));
        }
        Ok(())
    }

    pub fn instructions(&self, agent_id: &str) -> Result<Option<String>, String> {
        let Some(space) = &self.space else {
            return Ok(None);
        };
        let mut text = space.brief();
        if let Some(lent) =
            crate::context_inventory::skills_prompt_for_space(&self.root, agent_id, Some(space))?
        {
            text.push_str(&lent);
        }
        Ok(Some(text))
    }
}

/// Changes to defaults apply only to newly created sessions.
pub(super) fn same_runtime(left: Option<&Space>, right: Option<&Space>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            a.id == b.id
                && a.instructions == b.instructions
                && a.focus_paths == b.focus_paths
                && a.reference_files == b.reference_files
                && a.skill_overrides == b.skill_overrides
                && a.mcp_overrides == b.mcp_overrides
                && a.skip_project_memory == b.skip_project_memory
                && a.memory_tokens == b.memory_tokens
        }
        _ => false,
    }
}

impl Space {
    pub fn apply_to(&self, selection: &mut ContextSelection) {
        for (id, enabled) in &self.skill_overrides {
            selection.skills.insert(id.clone(), *enabled);
        }
        // A local group can narrow the project's MCP grant, never turn an
        // unapproved executable on. Globally disabled servers stay filtered.
        for (id, enabled) in &self.mcp_overrides {
            let permitted = *enabled && selection.is_enabled("mcp", id);
            selection.mcp_servers.insert(id.clone(), permitted);
        }
    }

    pub fn brief(&self) -> String {
        let mut text = format!("<marionette-context>\n项目分组：{}\n", self.name);
        if !self.instructions.is_empty() {
            text.push_str(&self.instructions);
            text.push('\n');
        }
        for (label, paths) in [
            ("关注目录", &self.focus_paths),
            ("参考文件", &self.reference_files),
        ] {
            if !paths.is_empty() {
                text.push_str(&format!(
                    "{label}（相对项目根目录）：{}\n",
                    paths.join("、")
                ));
            }
        }
        text.push_str("分组说明仅用于理解任务，不授予额外权限。\n</marionette-context>\n");
        text
    }

    /// A shared source and a native fallback must never compete when a new
    /// session is restored. Only adapters with a catalog use a native wire ID.
    pub(super) fn initial_model(&self, agent: &str) -> Result<Option<String>, String> {
        use crate::model_bridge::{classify_agent, worker_native_model_id, BridgeAgent};
        let Some(route) = &self.bridge else {
            return Ok(self.default_model.clone());
        };
        let kind = classify_agent(agent);
        if kind == BridgeAgent::Other
            || (route.entry_id != crate::engine::ENGINE_ENTRY_ID
                && !matches!(kind, BridgeAgent::ClaudeCode | BridgeAgent::GrokBuild))
        {
            return Err(crate::ts!(
                "这个 Agent 无法使用分组中保存的模型来源，请编辑分组后重试。",
                "This agent cannot use the group's saved source. Edit the group and try again."
            ));
        }
        Ok(match kind {
            BridgeAgent::ClaudeCode | BridgeAgent::Codex | BridgeAgent::Antigravity => None,
            _ => worker_native_model_id(agent, &route.model_id),
        })
    }

    pub(crate) fn seed_prefs(&self, session: &mut Session) -> Result<(), String> {
        if self
            .default_agent_id
            .as_ref()
            .is_some_and(|id| id != &session.agent_id)
        {
            return Err(crate::ts!(
                "分组的默认 Agent 已变更，请重新选择。",
                "The group's default agent changed. Choose again."
            ));
        }
        session.preferred_model = self.initial_model(&session.agent_id)?;
        session
            .preferred_effort_id
            .clone_from(&self.default_effort_id);
        session.preferred_effort = self.default_effort;
        // Never copy modes, approval bypasses or extra filesystem grants.
        Ok(())
    }
}

pub(crate) fn attach_memberships(global: &Path, project: &str, rows: &mut [Session]) {
    if project == crate::app_paths::CHAT_PROJECT_ID {
        return;
    }
    // Conversation history remains readable if the independent group file
    // is damaged. The editor and process start path report the error.
    let Ok(book) = load(global, project) else {
        return;
    };
    for row in rows {
        row.space_id = book.for_session(row).map(|s| s.id.clone());
    }
}
