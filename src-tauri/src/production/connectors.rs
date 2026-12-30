use super::*;
use crate::{addon_probe, agents, credit_budget};
use std::time::{Duration, Instant};

mod comfy;
mod dreamina;
mod newtake;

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
        role: String,
        approved: bool,
        #[serde(default)]
        exceptions: Vec<Exception>,
    },
    Target {
        remote: String,
    },
    Quote {
        rev: i64,
        version: String,
        remote: String,
        node: String,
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
fn target_version(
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
    if !exists || s["platform"] != platform {
        return Err("현재 촬영값과 원문을 검사한 뒤 같은 대상으로 새 버전을 발행하세요.".into());
    }
    draft::approved(db, &w.profile, s)?;
    model::verify(&w.profile, w.project(project)?, s)?;
    Ok(scene)
}
fn local_category(role: &str) -> Res<&'static str> {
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
    pub(super) fn connect(&self, profile: &str, project: &str, request: Request) -> Res<Value> {
        let p = self.production_scope(Some(profile), project, |_, w| Ok(w.profile.clone()))?;
        use Request::*;
        match request {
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
                role,
                approved,
                exceptions,
            } => {
                require_approval(approved)?;
                let category = local_category(&role)?;
                let scene = self.production_scope(Some(profile), project, |db, w| {
                    let scene = target_version(db, w, project, rev, &version, "local")?;
                    let check = scene.check(w, project, Operation::Inspect, exceptions)?;
                    w.submission(db, check, approved, None)?;
                    Ok(scene)
                })?;
                let received = comfy::generate(&scene.shot, &checkpoint)?;
                self.production_scope(Some(profile), project, |db, w| {
                    comfy::receive(
                        db,
                        w,
                        project,
                        &scene.id,
                        Some(&version),
                        category,
                        received,
                    )
                })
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
                Ok(
                    json!({"quote":q.hash,"ceiling":q.credits,"unit":"크레딧","item":node,"count":1,"video":q.video,"model":scene.shot["model"]}),
                )
            }
            Run { .. } => dreamina::run(self, &p, project, request),
            StatusOf { submit } => dreamina::recover(self, &p, project, &submit),
        }
    }
}
