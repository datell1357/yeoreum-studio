//! Read-only comparison of two published timelines. Never accepts a file name from the client.
use super::*;
use editions::Edition;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    id: i64,
    hash: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RequestPair {
    pub(super) rev: i64,
    pub(super) current: Record,
    pub(super) prior: Record,
}

fn is_current(row: &Edition, receipt: &Value) -> bool {
    receipt["file"] == row.file
        && receipt["rev"] == row.rev
        && receipt["hash"] == row.hash
        && receipt["manifest"] == row.manifest
}

pub(super) fn candidates(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Value> {
    let plan = Plan::load(db, w, project, rev)?;
    let receipt = &latest(db, project)?["final"];
    if receipt.is_null() {
        return Err(OUTDATED.into());
    }
    let rows = editions::comparable(db, project, &plan)?;
    let current = rows
        .iter()
        .find(|e| is_current(e, receipt))
        .ok_or(OUTDATED)?;
    current.checked_path(&plan)?;
    let choices: Vec<_> = rows.iter().filter(|r| r.id < current.id).collect();
    Ok(json!({"current":current,"choices":choices}))
}

// The current timeline is evidence for a legacy export only when the stamp matches.
// For a different stamp, recover the exact saved JSON and revalidate all original ranges.
fn earlier_plan(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: i64,
    current: &Plan,
) -> Res<Option<Plan>> {
    let payload: String = db.query_row(
        "SELECT payload_json FROM audit_events WHERE project_id=? AND id=? AND event_type='timeline_exported' AND step_no=6",
        params![project,id], |row| row.get(0)
    ).optional().map_err(msg)?.ok_or(CHANGED)?;
    let data: Value = serde_json::from_str(&payload).map_err(msg)?;
    if data["stamp"] == current.stamp {
        return Ok(None);
    }
    let saved = data
        .get("timeline")
        .ok_or("이전 편집 내용을 확인할 수 없습니다.")?;
    let plan = Plan::build(db, w, project, saved, true)?;
    if data["stamp"] != plan.stamp
        || plan.root != current.root
        || plan.edit.frames() != current.edit.frames()
        || plan.edit.dimensions(false) != current.edit.dimensions(false)
    {
        return Err("길이와 화면 크기가 같은 출력본을 선택하세요.".into());
    }
    plan.gate(db, w, project, &[])?;
    Ok(Some(plan))
}

struct Pair {
    now: Plan,
    then: Option<Plan>,
    current: Edition,
    prior: Edition,
}
impl Pair {
    fn load(db: &Connection, w: &Workspace, project: &str, request: &RequestPair) -> Res<Self> {
        let RequestPair {
            rev,
            current,
            prior,
        } = request;
        if prior.id >= current.id {
            return Err(CHANGED.into());
        }
        let now = Plan::load(db, w, project, *rev)?;
        let current = Edition::select(db, project, &now, current.id, &current.hash)?;
        if !is_current(&current, &latest(db, project)?["final"]) {
            return Err(CHANGED.into());
        }
        now.gate(db, w, project, &[])?;
        let then = earlier_plan(db, w, project, prior.id, &now)?;
        let prior = Edition::select(
            db,
            project,
            then.as_ref().unwrap_or(&now),
            prior.id,
            &prior.hash,
        )?;
        Ok(Self {
            now,
            then,
            current,
            prior,
        })
    }
    fn earlier(&self) -> &Plan {
        self.then.as_ref().unwrap_or(&self.now)
    }

    fn unchanged(&self, other: &Self) -> bool {
        self.current == other.current
            && self.prior == other.prior
            && self.now.stamp == other.now.stamp
            && self.earlier().stamp == other.earlier().stamp
            && self.now.root == other.now.root
            && source_paths(&self.now) == source_paths(&other.now)
            && source_paths(self.earlier()) == source_paths(other.earlier())
    }

    fn scan(&self, ctx: &render::Job<'_>, check_edit: &dyn Fn() -> Res<()>) -> Res<Value> {
        let frames = self.now.edit.frames();
        let (a, a_srt) = self.current.checked_path(&self.now)?;
        let (b, b_srt) = self.prior.checked_path(self.earlier())?;
        ctx.check()?;
        let mut masks = scan::compare(
            ctx,
            &a,
            &b,
            frames,
            self.now.edit.dimensions(false),
            check_edit,
        )?;
        if masks.len() != frames as usize {
            return Err(TAMPER.into());
        }
        render::compare_captions(
            (&self.now.edit, &a, &a_srt),
            (&self.earlier().edit, &b, &b_srt),
            &mut masks,
        )?;
        ctx.check()?;
        self.current.checked_path(&self.now)?;
        self.prior.checked_path(self.earlier())?;
        Ok(json!({"frames":frames,"masks":masks}))
    }
}

impl RequestPair {
    pub(super) fn run(
        self,
        backend: &Backend,
        app: &AppHandle,
        owner: &str,
        profile: &str,
        project: &str,
        index: Option<u32>,
    ) -> Res<Value> {
        let load = || {
            backend.production_scope(Some(profile), project, |db, w| {
                Pair::load(db, w, project, &self)
            })
        };
        if let Some(i) = index {
            let pair = load()?;
            let current = pair.current.frame(&pair.now, i)?;
            let prior = pair.prior.frame(pair.earlier(), i)?;
            if !pair.unchanged(&load()?) {
                return Err(CHANGED.into());
            }
            return Ok(json!({"current":current,"prior":prior,"captions":{
                "current":render::captions_at(&pair.now.edit,i)?,
                "prior":render::captions_at(&pair.earlier().edit,i)?
            }}));
        }
        let _guard = backend
            .producer
            .try_lock()
            .map_err(|_| "이미 출력 또는 검수 작업을 진행하고 있습니다.")?;
        let turn = backend.turns.start(&format!("{owner}/edit"))?;
        let tmp = tempfile::Builder::new()
            .prefix("ys-check-")
            .tempdir()
            .map_err(msg)?;
        let ctx = render::Job {
            app,
            dir: tmp.path(),
            stop: &turn.cancelled,
        };
        let pair = load()?;
        ctx.check()?;
        // Stop long decodes on the next revision check. A full revalidation is
        // still needed at the end for source, lock, output and workspace changes.
        let check_edit =
            || {
                backend.production_scope(Some(profile), project, |db, _| {
                    let same: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM docs WHERE project_id=? AND k=? AND rev=?)",
                    params![project, DOC, self.rev], |row| row.get(0),
                ).map_err(msg)?;
                    if same {
                        Ok(())
                    } else {
                        Err(CHANGED.into())
                    }
                })
            };
        let report = pair.scan(&ctx, &check_edit)?;
        ctx.check()?;
        if !pair.unchanged(&load()?) {
            return Err(CHANGED.into());
        }
        ctx.check()?;
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compare_requests_keep_paths_and_injected_grants_out() {
        let item = json!({"id":21,"hash":"h"});
        let mut value = json!({"kind":"compare_outputs","rev":2,"current":item,"prior":item});
        assert!(serde_json::from_value::<Request>(value.clone()).is_ok());
        value["prior"]["file"] = json!("../x");
        assert!(serde_json::from_value::<Request>(value.clone()).is_err());
        value["prior"] = item;
        value["approved"] = json!(true);
        assert!(serde_json::from_value::<Request>(value).is_err());
    }
}
