//! Session-only authority. No serialization, DB column or preferences for run permissions.
use super::*;
use crate::credit_budget;
use std::collections::HashSet;
const CAP: &str = "한도에 도달했습니다. 한도를 높이거나 현재 최선본으로 중단하세요.";
const SCOPE: &str = "실행 범위가 변경됐습니다. 모드를 확인하고 새 제작 지시를 보내세요.";
#[derive(Default, Copy, Clone, PartialEq, Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Manual,
    Auto,
    Unattended,
}
#[derive(Default)]
pub struct Policy {
    mode: Mode,
    epoch: String,
    project: String,
    intent: String,
    cap: Option<String>,
    account: Option<String>,
    subject: Option<String>,
    pub(super) order: Option<connectors::Order>,
    requested: HashSet<String>,
    blocked: Option<&'static str>,
}
impl Policy {
    pub fn reset(&mut self) {
        *self = Self::default();
    }
    pub(super) fn prepare(&mut self) -> String {
        self.intent = uid();
        self.intent.clone()
    }
    pub(super) fn current(&self, intent: &str) -> bool {
        !intent.is_empty() && intent == self.intent
    }
    pub(super) fn halt(&mut self, epoch: &str, reason: &'static str) {
        if !epoch.is_empty() && self.epoch == epoch {
            self.blocked.get_or_insert(reason);
            self.order = None;
        }
    }
    pub(super) fn set(
        &mut self,
        db: &mut Connection,
        project: &str,
        mode: Mode,
        limit: Option<&str>,
        confirmed: bool,
        account: Option<String>,
    ) -> Res<Value> {
        if !confirmed {
            return Err("실행 방식과 한도를 직접 확인하세요.".into());
        }
        if mode == Mode::Auto {
            let cap = limit.ok_or("자동 모드는 시작 전에 한도가 필요합니다.")?;
            credit_budget::validate_cap(db, project, cap)?;
        }
        let budget = credit_budget::set_limit(db, project, limit)?;
        *self = Self {
            mode,
            project: project.to_owned(),
            epoch: uid(),
            account,
            cap: budget["limit"].as_str().map(str::to_owned),
            ..Default::default()
        };
        self.view(db, project)
    }
    pub fn view(&mut self, db: &mut Connection, project: &str) -> Res<Value> {
        let mut v = credit_budget::view(db, project)?;
        if self.mode != Mode::Manual {
            if self.project != project || self.cap.as_deref() != v["limit"].as_str() {
                self.reset()
            } else if v["remaining"] == "0" {
                self.blocked = Some(CAP)
            }
        }
        v["mode"] = json!(self.mode);
        if self.mode != Mode::Manual {
            v["epoch"] = json!(self.epoch);
            v["stopped"] = json!(self.blocked);
        }
        Ok(v)
    }
    pub(super) fn same(&self, epoch: &str, project: &str) -> bool {
        self.mode != Mode::Manual
            && !epoch.is_empty()
            && self.epoch == epoch
            && self.project == project
    }
    pub(super) fn tracking(&self, epoch: &str, project: &str, submit: &str) -> Res<()> {
        if !self.same(epoch, project) || !self.order.as_ref().is_some_and(|o| o.matches(submit)) {
            return Err(SCOPE.into());
        }
        Ok(())
    }
    pub(super) fn check(&self, epoch: &str, project: &str) -> Res<()> {
        if !self.same(epoch, project) {
            return Err(SCOPE.into());
        }
        if let Some(reason) = self.blocked {
            return Err(reason.into());
        }
        Ok(())
    }
    pub(super) fn begin(
        &mut self,
        db: &mut Connection,
        project: &str,
        epoch: &str,
        identity: &str,
    ) -> Res<()> {
        let budget = self.view(db, project)?;
        self.check(epoch, project)?;
        if budget["pending"].as_u64().unwrap_or(0) > 0 {
            return Err("정산을 기다리는 생성이 있습니다. 결과를 먼저 확인하세요.".into());
        }
        if !self.requested.insert(identity.to_owned()) {
            return Err("이미 지시한 작업입니다. 결과 검수 후 새 판을 발행하세요.".into());
        }
        Ok(())
    }
    pub(super) fn account(&mut self, current: Option<&str>) -> Res<()> {
        if self.mode == Mode::Manual {
            return Ok(());
        }
        if current.is_none() || current != self.account.as_deref() {
            self.reset();
            return Err("공식 연결의 로그인 상태가 바뀌었습니다. 수동으로 전환했습니다.".into());
        }
        Ok(())
    }
    pub(super) fn quote(
        &mut self,
        db: &mut Connection,
        project: &str,
        epoch: &str,
        subject: &Value,
        ceiling: u64,
    ) -> Res<()> {
        self.check(epoch, project)?;
        if subject.is_null() || subject == "" {
            return Err("견적의 결제 주체를 확인할 수 없습니다.".into());
        }
        let current = ws::sha(subject.to_string().as_bytes());
        if self.subject.as_ref().is_some_and(|s| s != &current) {
            self.reset();
            return Err(SCOPE.into());
        }
        self.subject = Some(current);
        let b = self.view(db, project)?;
        self.check(epoch, project)?;
        if b["remaining"].as_str().is_some_and(|v| {
            v.split('.')
                .next()
                .and_then(|n| n.parse::<u64>().ok())
                .is_none_or(|available| ceiling > available)
        }) {
            self.blocked = Some(CAP);
            return Err(CAP.into());
        }
        Ok(())
    }

    pub(super) fn resume(
        &mut self,
        db: &mut Connection,
        project: &str,
        epoch: &str,
        version: &str,
    ) -> Res<()> {
        let budget = self.view(db, project)?;
        self.check(epoch, project)?;
        if !self.requested.contains(version) || budget["pending"] != 0 {
            return Err(SCOPE.into());
        }
        Ok(())
    }
    pub(super) fn retry_flat(
        &mut self,
        db: &mut Connection,
        project: &str,
        epoch: &str,
        version: &str,
        proof: &Value,
        attempt: u32,
    ) -> Res<bool> {
        if proof["version"] != version || !proof["scan"]["all_flat"].is_boolean() {
            return Err(CHANGED.into());
        }
        if proof["scan"]["all_flat"] != true {
            return Ok(false);
        }
        self.resume(db, project, epoch, version)?;
        if attempt >= 2 {
            self.blocked = Some(
                "두 번 다시 시도했지만 단색 화면이 이어져 중단했습니다. 모델과 원문을 확인하세요.",
            );
            return Ok(false);
        }
        Ok(true)
    }

    pub(super) fn observe(&mut self, db: &Connection, scene: &str) -> Res<()> {
        if self.mode == Mode::Manual {
            return Ok(());
        }
        let mut q=db.prepare("SELECT qa_status,json_extract(qa_scores_json,'$.consistency')+json_extract(qa_scores_json,'$.reality_coherence')+json_extract(qa_scores_json,'$.controllability') FROM takes WHERE scene_id=? AND qa_scores_json IS NOT NULL ORDER BY rowid DESC LIMIT 3").map_err(msg)?;
        let rows = q
            .query_map([scene], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?))
            })
            .map_err(msg)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(msg)?;
        if rows.len() == 3
            && rows.iter().all(|x| x.0 != "passed")
            && rows[0].1 <= rows[1].1
            && rows[1].1 <= rows[2].1
        {
            self.blocked =
                Some("두 번 연속 점수가 개선되지 않아 중단했습니다. 연출안을 다시 확인하세요.")
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn auto_requires_room_and_stops_at_the_atomic_boundary() {
        let mut db = storage::open(Path::new(":memory:")).unwrap();
        let mut p = Policy::default();
        for cap in [None, Some("0"), Some("-1"), Some("1.0000009")] {
            assert!(p.set(&mut db, "work", Mode::Auto, cap, true, None).is_err());
        }
        let a = p
            .set(&mut db, "work", Mode::Auto, Some("4"), true, None)
            .unwrap();
        let key = a["epoch"].as_str().unwrap();
        p.begin(&mut db, "work", key, "v1").unwrap();
        p.quote(&mut db, "work", key, &json!("a"), 4).unwrap();
        credit_budget::reserve_with(&mut db, "work", "official", "one", "4", |_| Ok(())).unwrap();
        assert!(p.view(&mut db, "work").unwrap()["stopped"].is_string());
        assert!(p.begin(&mut db, "work", key, "v2").is_err());
        assert!(p
            .set(&mut db, "work", Mode::Auto, Some("4"), true, None)
            .is_err());
        credit_budget::settle(&mut db, "work", "official", "one", "4").unwrap();
        let b = p
            .set(&mut db, "work", Mode::Auto, Some("5"), true, None)
            .unwrap();
        assert_eq!(b["remaining"], "1");
        assert!(p.check(key, "work").is_err());
        assert!(p
            .quote(
                &mut db,
                "work",
                b["epoch"].as_str().unwrap(),
                &json!("a"),
                2
            )
            .is_err());
    }
    #[test]
    fn only_an_authorized_flat_local_result_can_retry_twice() {
        let mut db = storage::open(Path::new(":memory:")).unwrap();
        let mut p = Policy::default();
        let a = p
            .set(&mut db, "work", Mode::Auto, Some("6"), true, None)
            .unwrap();
        let key = a["epoch"].as_str().unwrap();
        let flat = json!({"version":"v","scan":{"all_flat":true}});
        let ok = json!({"version":"v","scan":{"all_flat":false}});
        assert!(p.retry_flat(&mut db, "work", key, "v", &flat, 0).is_err());
        p.begin(&mut db, "work", key, "v").unwrap();
        assert!(!p.retry_flat(&mut db, "work", key, "v", &ok, 0).unwrap());
        assert!(p.retry_flat(&mut db, "work", key, "v2", &flat, 0).is_err());
        assert!(p.retry_flat(&mut db, "work", key, "v", &flat, 0).unwrap());
        assert!(p.retry_flat(&mut db, "work", key, "v", &flat, 1).unwrap());
        assert!(!p.retry_flat(&mut db, "work", key, "v", &flat, 2).unwrap());
        assert!(p.check(key, "work").is_err());
        p.reset();
        assert!(p.retry_flat(&mut db, "work", key, "v", &flat, 1).is_err());
    }
    #[test]
    fn new_instructions_only_and_authority_is_never_restored() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("local.sqlite");
        let mut db = storage::open(&file).unwrap();
        let mut p = Policy::default();
        assert!(p
            .set(&mut db, "work", Mode::Unattended, None, false, None)
            .is_err());
        let a = p
            .set(
                &mut db,
                "work",
                Mode::Unattended,
                None,
                true,
                Some("profile".into()),
            )
            .unwrap();
        let key = a["epoch"].as_str().unwrap();
        assert!(p.begin(&mut db, "work", "old", "v1").is_err());
        p.begin(&mut db, "work", key, "v1").unwrap();
        assert!(p.begin(&mut db, "work", key, "v1").is_err());
        p.account(Some("profile")).unwrap();
        assert!(p.account(Some("other")).is_err());
        assert!(p.check(key, "work").is_err());
        let b = p
            .set(&mut db, "work", Mode::Unattended, None, true, None)
            .unwrap();
        assert_eq!(p.view(&mut db, "project2").unwrap()["mode"], "manual");
        assert!(p.check(b["epoch"].as_str().unwrap(), "work").is_err());
        p.set(&mut db, "work", Mode::Unattended, None, true, None)
            .unwrap();
        drop(db);
        let mut db = storage::open(&file).unwrap();
        assert_eq!(
            Policy::default().view(&mut db, "work").unwrap()["mode"],
            "manual"
        );
        let bytes = fs::read(&file).unwrap();
        for v in ["unattended", key] {
            assert!(!bytes.windows(v.len()).any(|b| b == v.as_bytes()))
        }
    }
}
