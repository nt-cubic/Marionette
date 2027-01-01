use super::{EngineQuotaEntry, QUOTA_CACHE_TTL};
use serde::Serialize;
use std::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum QuotaIssue {
    Offline,
    Failed,
    RateLimited,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineQuotaResponse {
    pub entries: Vec<EngineQuotaEntry>,
    pub stale: bool,
    pub fetched_at: Option<i64>,
    pub issue: Option<QuotaIssue>,
}

#[derive(Default)]
pub(super) struct QuotaHistory {
    sampled: Option<Instant>,
    last_result: u64,
    snapshot: EngineQuotaResponse,
}

impl QuotaHistory {
    pub(super) fn recent(&self) -> Option<EngineQuotaResponse> {
        (self.sampled?.elapsed() < QUOTA_CACHE_TTL).then(|| self.snapshot.clone())
    }

    pub(super) fn for_delegation(&self) -> Option<(u64, Vec<EngineQuotaEntry>)> {
        Some((
            self.sampled?.elapsed().as_secs(),
            self.snapshot.entries.clone(),
        ))
    }

    /// Slow replies may arrive after a manual refresh. Neither a cache hit
    /// nor a failed refresh is a new measurement.
    pub(super) fn finish(
        &mut self,
        order: u64,
        result: Result<Vec<EngineQuotaEntry>, QuotaIssue>,
        now: i64,
    ) -> EngineQuotaResponse {
        if order > self.last_result {
            self.last_result = order;
            match result {
                Ok(entries) => {
                    self.sampled = Some(Instant::now());
                    self.snapshot = EngineQuotaResponse {
                        entries,
                        fetched_at: Some(now),
                        ..Default::default()
                    };
                }
                Err(issue) => {
                    self.snapshot.issue = Some(issue);
                    self.snapshot.stale = true;
                }
            }
        }
        self.snapshot.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_keeps_timestamp_and_rejects_older_replies() {
        let mut state = QuotaHistory::default();
        let row = EngineQuotaEntry {
            provider: "demo".into(),
            name: "Example".into(),
            user: None,
            plan: None,
            windows: vec![],
            balance: Some("¥0.00".into()),
            aliases: vec![],
        };
        let blank = state.finish(1, Err(QuotaIssue::Failed), 10);
        assert!(blank.stale && blank.fetched_at.is_none());
        let live = state.finish(2, Ok(vec![row]), 20);
        assert!(!live.stale);
        assert_eq!(state.recent().unwrap().fetched_at, Some(20));
        let blocked = state.finish(4, Err(QuotaIssue::RateLimited), 40);
        assert!(blocked.stale);
        assert_eq!(blocked.fetched_at, Some(20));
        assert_eq!(state.recent().unwrap().issue, Some(QuotaIssue::RateLimited));
        let late = state.finish(3, Ok(vec![]), 50);
        assert_eq!(late.entries.len(), 1);
        assert_eq!(late.fetched_at, Some(20));
        let blank = state.finish(5, Ok(vec![]), 60);
        assert!(!blank.stale && blank.entries.is_empty() && blank.issue.is_none());
    }
}
