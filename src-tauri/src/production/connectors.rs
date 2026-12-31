use super::*;
use crate::{addon_probe, agents, credit_budget};
use std::time::{Duration, Instant};

mod comfy;
mod dreamina;
mod newtake;
pub(super) fn account(p: &WorkspaceProfile) -> Option<String> {
    #[cfg(feature = "app-qa")]
    if !crate::qa::local_orders() {
        return None;
    }
    dreamina::account(p)
}

// The only place where authority for a subsequent, explicitly selected
// correction lives. Removing this item or dropping the session cancels it.
pub(super) struct Order {
    submit: String,
    rev: i64,
    version: String,
    remote: String,
    alternate: Option<String>,
}
impl Order {
    pub(super) fn matches(&self, submit: &str) -> bool {
        self.submit == submit
    }
    fn correction(self, proof: &Value) -> Res<Option<String>> {
        if proof["version"] != self.version {
            return Err(CHANGED.into());
        }
        match proof["scan"]["all_flat"].as_bool() {
            Some(true) => Ok(self.alternate),
            Some(false) => Ok(None),
            None => Err(CHANGED.into()),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Status {
        target: String,
    },
    LocalTest {
        approved: bool,
    },
    Retouch {
        rev: i64,
        asset: String,
        amount: f64,
        role: String,
        approved: bool,
    },
    Generate {
        rev: i64,
        version: String,
        checkpoint: String,
        epoch: Option<String>,
        role: String,
        approved: bool,
        #[serde(default)]
        exceptions: Vec<Exception>,
    },
    Target {
        remote: String,
    },
    Jobs,
    Ledger,
    VerifyReceipt {
        submit: String,
    },
    Candidates {
        submit: String,
        #[serde(default)]
        offset: usize,
    },
    Attach {
        submit: String,
        file: String,
        hash: String,
        selection: Option<String>,
        approved: bool,
    },
    Prepare {
        rev: i64,
        version: String,
        remote: String,
        login: Option<String>,
        existing: Option<String>,
        approved: bool,
        #[serde(default)]
        exceptions: Vec<Exception>,
    },
    Quote {
        rev: i64,
        version: String,
        remote: String,
        node: String,
    },
    Produce {
        epoch: String,
        rev: i64,
        version: String,
        remote: String,
        node: String,
        #[serde(default)]
        exceptions: Vec<Exception>,
        alternate: Option<String>,
    },
    Follow {
        epoch: String,
        submit: String,
    },
    Collect {
        submit: String,
        approved: bool,
    },
    Run {
        rev: i64,
        version: String,
        remote: String,
        node: String,
        quote: String,
        ceiling: u64,
        approved: bool,
        #[serde(default)]
        exceptions: Vec<Exception>,
    },
    StatusOf {
        submit: String,
    },
}
#[cfg(feature = "app-qa")]
impl Request {
    pub fn allowed_in_qa(&self) -> bool {
        if matches!(self, Self::Jobs | Self::Ledger | Self::VerifyReceipt { .. }) {
            return true;
        }
        if let Self::Prepare { remote, .. } | Self::Quote { remote, .. } = self {
            return crate::qa::live_canvas().as_ref() == Some(remote) || crate::qa::local_orders();
        }
        if crate::qa::local_orders() {
            return matches!(
                self,
                Self::Run { .. }
                    | Self::Candidates { .. }
                    | Self::Attach { .. }
                    | Self::Status { .. }
                    | Self::Produce { .. }
                    | Self::Collect { .. }
                    | Self::Follow { .. }
                    | Self::StatusOf { .. }
            );
        }
        matches!(
            self,
            Self::Status { .. } | Self::LocalTest { .. } | Self::Retouch { .. }
        )
    }
}

fn require_approval(approved: bool) -> Res<()> {
    if approved {
        Ok(())
    } else {
        Err("실행 전 이번 한 건을 직접 확인하세요.".into())
    }
}
pub(super) fn target_version(
    db: &Connection,
    w: &Workspace,
    project: &str,
    rev: i64,
    version: &str,
    platform: &str,
) -> Res<draft::Scene> {
    let scene = draft::Scene::open(db, w, project, rev)?;
    let s = &scene.shot;
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM prompt_versions WHERE scene_id=? AND id=? AND target_model=? AND target_platform=? AND raw_text=? AND ref_snapshot_json=? AND blocks_json=? AND json_extract(preflight_report_json,'$.stage')=?)",
        params![scene.id,version,string(&s["model"])?,platform,draft::raw(s)?,s["refs"].to_string(),s["fields"].to_string(),scene.stamp],|r|r.get(0)).map_err(msg)?;
    let report = takes::report(db, project, version)?;
    if !exists
        || s["platform"] != platform
        || report["branch"] != s["branch"]
        || report["web"].as_bool().unwrap_or_default() != draft::is_web(s)
    {
        return Err("현재 촬영값과 원문을 검사한 뒤 같은 대상으로 새 버전을 발행하세요.".into());
    }
    let published = versions::snapshot(db, w, project, version)?;
    if platform == "dreamina"
        && dreamina::source(version, &published)? != dreamina::source(version, s)?
    {
        return Err(CHANGED.into());
    }
    draft::approved(db, &w.profile, s)?;
    model::verify(&w.profile, w.project(project)?, s)?;
    Ok(scene)
}
pub(super) fn local_category(role: &str) -> Res<&'static str> {
    match role {
        "character" => Ok("캐릭터"),
        "costume" => Ok("의상"),
        "prop" => Ok("소품"),
        "space" | "anchor" => Ok("공간"),
        "reference" => Ok("참조"),
        _ => Err(INVALID.into()),
    }
}
impl Backend {
    // A retry cannot extend an exception to another submission. Rebuild the
    // exact check under the current revision, including current wiki and rules.
    fn recheck(
        &self,
        profile: &str,
        project: &str,
        rev: i64,
        version: &str,
        platform: &str,
    ) -> Res<()> {
        let check = self.production_scope(Some(profile), project, |db, w| {
            target_version(db, w, project, rev, version, platform)?.check(
                w,
                project,
                Operation::Inspect,
                vec![],
            )
        })?;
        self.inspect("production", Some(profile), check)?;
        Ok(())
    }
    pub(super) fn connect(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        request: Request,
    ) -> Res<Value> {
        let p = self.production_scope(Some(profile), project, |_, w| Ok(w.profile.clone()))?;
        use Request::*;
        match request {
            Prepare {
                rev,
                version,
                remote,
                login,
                existing,
                approved,
                exceptions,
            } => dreamina::prepare::create(
                self,
                &p,
                project,
                dreamina::prepare::Request {
                    rev,
                    version,
                    remote,
                    login,
                    existing,
                    approved,
                    exceptions,
                },
            ),
            Jobs | Ledger => self.production_scope(Some(profile), project, |db, _| {
                dreamina::ledger::list(db, project, matches!(request, Ledger))
            }),
            VerifyReceipt { submit } => self.production_scope(Some(profile), project, |db, w| {
                dreamina::ledger::verify_received(db, w, project, &submit)
            }),
            Candidates { submit, offset } => {
                dreamina::receipts::candidates(self, app, &p, project, &submit, offset)
            }
            Attach {
                submit,
                file,
                hash,
                selection,
                approved,
            } => {
                require_approval(approved)?;
                dreamina::receipts::attach(
                    self,
                    app,
                    &p,
                    project,
                    &submit,
                    &file,
                    &hash,
                    selection.as_deref(),
                )
            }
            Status { target } => match target.as_str() {
                "local" => comfy::status(),
                "newtake" => newtake::check(&p, None),
                "dreamina" => {
                    let mut v = dreamina::status(&p)?;
                    let jobs = self.production_scope(Some(profile), project, |db, _| {
                        dreamina::pending_jobs(db, project)
                    })?;
                    v["pending"] = Value::Array(jobs);
                    Ok(v)
                }
                _ => Err(DENIED.into()),
            },
            Target { remote } => newtake::check(&p, Some(&remote)),
            LocalTest { approved } => {
                require_approval(approved)?;
                comfy::test()
            }
            Retouch {
                rev,
                asset,
                amount,
                role,
                approved,
            } => {
                require_approval(approved)?;
                let category = local_category(&role)?;
                let (input, scene) = self.production_scope(Some(profile), project, |db, w| {
                    let scene = draft::Scene::open(db, w, project, rev)?;
                    let r = items(&scene.shot["refs"])?
                        .iter()
                        .find(|r| r["id"] == asset && r["approved"] == true)
                        .ok_or("승인한 시트를 먼저 선택하세요.")?;
                    let rel = string(&r["rel"])?;
                    let mut check = Check {
                        project: project.into(),
                        document: None,
                        op: Operation::Inspect,
                        exceptions: vec![],
                        focus: vec![],
                        input: gate::Input {
                            step: 2,
                            platform: "comfyui".into(),
                            model: "ComfyUI".into(),
                            adapter: "local_comfyui".into(),
                            genre: w.project(project)?.genre.clone(),
                            text: "시트 선명도 보정".into(),
                            assets: vec![rel.to_owned()],
                            options: json!({"amount":amount}),
                            ..Default::default()
                        },
                    };
                    check.input.submit = true;
                    let ctx = w.query(db, Some(project), check.context())?;
                    let report = w.evaluate(db, &check.input, &ctx.read, &[])?;
                    if report.hard > 0 || !report.rubrics.is_empty() {
                        return Err("시트 보정에 필요한 규칙 검사를 통과하지 못했습니다.".into());
                    }
                    let input = read_blob(&asset_watcher::asset_path(db, &p, rel)?, 32 << 20)?;
                    if ws::sha(&input) != r["hash"] {
                        return Err(STALE.into());
                    }
                    storage::audit(
                        db,
                        project,
                        "gate_checked",
                        &asset,
                        "보정 전 시트 확인",
                        &json!({"step":2,"soft":report.soft,"read":ctx.read}),
                        r["hash"].as_str(),
                    )?;
                    Ok((input, scene.id))
                })?;
                let received = comfy::retouch(input, amount)?;
                self.production_scope(Some(profile), project, |db, w| {
                    comfy::receive(db, w, project, &scene, None, category, received)
                })
            }
            Generate {
                rev,
                version,
                checkpoint,
                epoch,
                role,
                approved,
                exceptions,
            } => {
                let category = local_category(&role)?;
                let automatic = epoch.as_deref();
                // A flat output can be a failed decode/model result. Preserve every
                // attempt and change the sampling seed on an authorized retry.
                for attempt in 0..=2 {
                    if attempt > 0 {
                        if !exceptions.is_empty() {
                            return Err("예외가 있으면 새 작업마다 직접 확인하세요.".into());
                        }
                        self.recheck(profile, project, rev, &version, "local")?;
                    }
                    let scene = self.production_scope(Some(profile), project, |db, w| {
                        let scene = target_version(db, w, project, rev, &version, "local")?;
                        if matches!(
                            scene.shot["branch"]["kind"].as_str(),
                            Some("incremental_edit" | "upscale_promote")
                        ) {
                            return Err(
                                "결과 연결은 참조 입력을 지원하는 웹 경로를 선택하세요.".into()
                            );
                        }
                        let check =
                            scene.check(w, project, Operation::Inspect, exceptions.clone())?;
                        if let Some(key) = automatic {
                            if attempt == 0 {
                                w.policy.begin(db, project, key, &version)?
                            } else {
                                w.policy.resume(db, project, key, &version)?
                            }
                        } else {
                            require_approval(approved)?
                        }
                        w.submission(db, check, true, None)?;
                        Ok(scene)
                    })?;
                    let received = comfy::generate(&scene.shot, &checkpoint)?;
                    let mut result = self.production_scope(Some(profile), project, |db, w| {
                        comfy::receive(
                            db,
                            w,
                            project,
                            &scene.id,
                            Some(&version),
                            category,
                            received,
                        )
                    })?;
                    let Some(key) = automatic else {
                        return Ok(result);
                    };
                    let id = string(&result["id"])?;
                    let proof = self.extract_review(app, profile, project, id, false)?;
                    let retry = self.production_scope(Some(profile), project, |db, w| {
                        w.policy
                            .retry_flat(db, project, key, &version, &proof, attempt)
                    })?;
                    if !retry || !exceptions.is_empty() {
                        result["attempts"] = json!(attempt + 1);
                        result["scan"] = proof["scan"].clone();
                        return Ok(result);
                    }
                }
                Err(CHANGED.into())
            }
            Quote {
                rev,
                version,
                remote,
                node,
            } => {
                let scene = self.production_scope(Some(profile), project, |db, w| {
                    target_version(db, w, project, rev, &version, "dreamina")
                })?;
                let q = dreamina::quote(&p, &scene, &version, &remote, &node)?;
                self.production_scope(Some(profile), project, |db, _| {
                    dreamina::ledger::check_draft(db, project, &version, &remote, &node, &q.scope)
                })?;
                Ok(
                    json!({"quote":q.hash,"ceiling":q.credits,"unit":"크레딧","item":node,"count":1,"video":q.video,"model":scene.shot["model"],"authScope":dreamina::label(&q.scope),"draftVersion":q.draft}),
                )
            }
            Produce {
                epoch,
                rev,
                version,
                remote,
                node,
                exceptions,
                alternate,
            } => {
                let result = self.order(
                    &p,
                    project,
                    Produce {
                        epoch: epoch.clone(),
                        rev,
                        version,
                        remote,
                        node,
                        exceptions,
                        alternate,
                    },
                    false,
                );
                self.finish_step(profile, project, &epoch, result)
            }
            Follow { epoch, submit } => {
                let result = self.follow(app, &p, project, &epoch, &submit);
                self.finish_step(profile, project, &epoch, result)
            }
            Run { .. } => dreamina::run(self, &p, project, request, None),
            StatusOf { submit } => dreamina::recover(self, &p, project, &submit),
            Collect { submit, approved } => {
                require_approval(approved)?;
                let result = dreamina::recover(self, &p, project, &submit)?;
                dreamina::collect(self, app, &p, project, &result, None)
            }
        }
    }
    fn finish_step(
        &self,
        profile: &str,
        project: &str,
        epoch: &str,
        result: Res<Value>,
    ) -> Res<Value> {
        if result.is_err() {
            self.production_scope(Some(profile), project, |_, w| {
                w.policy.halt(
                    epoch,
                    "다음 제출을 중단했습니다. 결과와 정산 내역을 확인하세요.",
                );
                Ok(())
            })?;
        }
        result
    }
    fn order(
        &self,
        p: &WorkspaceProfile,
        project: &str,
        request: Request,
        continuation: bool,
    ) -> Res<Value> {
        let Request::Produce {
            epoch,
            rev,
            version,
            remote,
            node,
            exceptions,
            alternate,
        } = request
        else {
            return Err(INVALID.into());
        };
        if let Some(next) = &alternate {
            if continuation || next == &node || !exceptions.is_empty() {
                return Err("예외 없는 별도 수정 노드를 선택하세요.".into());
            }
            dreamina::valid(&remote, next)?;
        }
        let profile = Some(p.id.as_str());
        let fingerprint = account(p);
        let scene = self.production_scope(profile, project, |db, w| {
            w.policy.check(&epoch, project)?;
            w.policy.account(fingerprint.as_deref())?;
            let scene = target_version(db, w, project, rev, &version, "dreamina")?;
            w.receipt(
                db,
                &scene.check(w, project, Operation::Inspect, exceptions.clone())?,
            )?;
            if continuation {
                w.policy.resume(db, project, &epoch, &version)?
            } else {
                w.policy.begin(db, project, &epoch, &version)?
            }
            Ok(scene)
        })?;
        let q = dreamina::quote(p, &scene, &version, &remote, &node)?;
        if q.video && (alternate.is_some() || continuation) {
            return Err("단색 결과의 자동 수정은 이미지 노드에서만 가능합니다.".into());
        }
        let run = Request::Run {
            rev,
            version: version.clone(),
            remote: remote.clone(),
            node,
            quote: q.hash,
            ceiling: q.credits,
            approved: false,
            exceptions,
        };
        let result = dreamina::run(self, p, project, run, Some(&epoch))?;
        let submit = string(&result["submit"])?.to_owned();
        self.production_scope(profile, project, |_, w| {
            if w.policy.same(&epoch, project) {
                w.policy.order = Some(Order {
                    submit,
                    rev,
                    version,
                    remote,
                    alternate,
                });
            }
            Ok(result)
        })
    }
    fn follow(
        &self,
        app: &AppHandle,
        p: &WorkspaceProfile,
        project: &str,
        epoch: &str,
        submit: &str,
    ) -> Res<Value> {
        let profile = Some(p.id.as_str());
        self.production_scope(profile, project, |_, w| {
            w.policy.tracking(epoch, project, submit)
        })?;
        let identity = account(p);
        self.production_scope(profile, project, |_, w| {
            w.policy.tracking(epoch, project, submit)?;
            w.policy.account(identity.as_deref())
        })?;
        let mut result = dreamina::recover(self, p, project, submit)?;
        if result["settled"].is_null() {
            if !matches!(
                result["state"].as_str(),
                Some("queued" | "running" | "pending" | "processing" | "submitted" | "in_progress")
            ) {
                return Err(
                    "처리 상태가 불분명합니다. 재제출하지 말고 접수 번호로 결과를 확인하세요."
                        .into(),
                );
            }
            return Ok(result);
        }
        let order = self.production_scope(profile, project, |_, w| {
            w.policy.tracking(epoch, project, submit)?;
            w.policy.order.take().ok_or(CHANGED.into())
        })?;
        if result["image"] != true {
            return Ok(result);
        }
        let receipt = dreamina::collect(self, app, p, project, &result, Some(epoch))?;
        let id = string(&receipt["id"])?;
        let proof = self.extract_review(app, &p.id, project, id, false)?;
        result["take"] = json!(id);
        result["scan"] = proof["scan"].clone();
        let version = order.version.clone();
        let rev = order.rev;
        let remote = order.remote.clone();
        if let Some(node) = order.correction(&proof)? {
            let room = self.production_scope(profile, project, |db, w| {
                Ok(w.policy.resume(db, project, epoch, &version).is_ok())
            })?;
            if room {
                self.recheck(&p.id, project, rev, &version, "dreamina")?;
                let request = Request::Produce {
                    epoch: epoch.to_owned(),
                    rev,
                    version,
                    remote,
                    node,
                    exceptions: vec![],
                    alternate: None,
                };
                let mut next = self.order(p, project, request, true)?;
                next["previous"] = json!(id);
                return Ok(next);
            }
        }
        Ok(result)
    }
}
