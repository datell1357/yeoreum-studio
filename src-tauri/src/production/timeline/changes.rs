//! Read-only comparison of two published timelines. Never accepts a file name from the client.
use super::*;
use alignment::Span;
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
    #[serde(default)]
    pub(super) aligned: bool,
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
        || plan.edit.dimensions(false) != current.edit.dimensions(false)
    {
        return Err("기준 출력본의 편집 기록과 화면 크기를 확인하세요.".into());
    }
    plan.gate(db, w, project, &[])?;
    Ok(Some(plan))
}

// The map is derived solely from revalidated timelines. Gaps advance one file only.
struct Mapping {
    spans: Vec<Span>,
    repeated: bool,
}

impl Mapping {
    fn from_pair(pair: &Pair, aligned: bool) -> Res<Self> {
        let a = &pair.now.edit;
        let b = &pair.earlier().edit;
        let (spans, repeated) = if aligned {
            alignment::align(a, b)?
        } else {
            if a.frames() != b.frames() {
                return Err("길이가 다른 출력본은 원본 기준으로 비교하세요.".into());
            }
            (
                vec![Span {
                    current: Some(0),
                    prior: Some(0),
                    length: a.frames(),
                }],
                false,
            )
        };
        Self::checked(spans, repeated, a.frames(), b.frames())
    }

    fn checked(spans: Vec<Span>, repeated: bool, current: u32, prior: u32) -> Res<Self> {
        let (mut a, mut b) = (0, 0);
        for span in &spans {
            if span.length == 0 || (span.current.is_none() && span.prior.is_none()) {
                return Err(TAMPER.into());
            }
            for (offset, cursor, limit) in
                [(span.current, &mut a, current), (span.prior, &mut b, prior)]
            {
                if let Some(start) = offset {
                    if start != *cursor || span.length > limit - start {
                        return Err(TAMPER.into());
                    }
                    *cursor += span.length;
                }
            }
        }
        if a != current || b != prior {
            return Err(TAMPER.into());
        }
        Ok(Self { spans, repeated })
    }

    fn position(&self, mut index: u32) -> Res<(Option<u32>, Option<u32>)> {
        for s in &self.spans {
            if index < s.length {
                return Ok((s.current.map(|v| v + index), s.prior.map(|v| v + index)));
            }
            index -= s.length;
        }
        Err(DENIED.into())
    }

    fn masks(&self) -> Vec<u8> {
        self.spans
            .iter()
            .flat_map(|s| {
                let flag = if s.prior.is_none() {
                    scan::CURRENT_ONLY
                } else if s.current.is_none() {
                    scan::PRIOR_ONLY
                } else {
                    0
                };
                std::iter::repeat_n(flag, s.length as usize)
            })
            .collect()
    }
}

fn preview(edition: &Edition, plan: &Plan, index: Option<u32>) -> Res<(Value, Value)> {
    let Some(i) = index else {
        // Even a blank side must still be a valid, intact publication.
        edition.checked_path(plan)?;
        return Ok((Value::Null, Value::Null));
    };
    Ok((edition.frame(plan, i)?, render::captions_at(&plan.edit, i)?))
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
            ..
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

    fn scan(
        &self,
        aligned: bool,
        ctx: &render::Job<'_>,
        check_edit: &dyn Fn() -> Res<()>,
    ) -> Res<Value> {
        let mapping = Mapping::from_pair(self, aligned)?;
        let mut masks = mapping.masks();
        ctx.check()?;
        let (a, a_srt) = self.current.checked_path(&self.now)?;
        let (b, b_srt) = self.prior.checked_path(self.earlier())?;
        ctx.check()?;
        scan::compare(
            ctx,
            &a,
            &b,
            &mut masks,
            self.now.edit.dimensions(false),
            check_edit,
        )?;
        render::compare_captions(
            (&self.now.edit, &a, &a_srt),
            (&self.earlier().edit, &b, &b_srt),
            &mut masks,
        )?;
        ctx.check()?;
        self.current.checked_path(&self.now)?;
        self.prior.checked_path(self.earlier())?;
        let mut report = json!({"frames":masks.len(),"masks":masks});
        if aligned {
            report["spans"] = json!(mapping.spans);
            report["repeated"] = json!(mapping.repeated);
        }
        Ok(report)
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
            let (a, b) = Mapping::from_pair(&pair, self.aligned)?.position(i)?;
            let (current, now) = preview(&pair.current, &pair.now, a)?;
            let (prior, then) = preview(&pair.prior, pair.earlier(), b)?;
            if !pair.unchanged(&load()?) {
                return Err(CHANGED.into());
            }
            return Ok(json!({"current":current,"prior":prior,"captions":{
                "current":now, "prior":then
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
        let report = pair.scan(self.aligned, &ctx, &check_edit)?;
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
    fn one_sided_positions_never_borrow_a_frame_from_the_other_output() {
        let spans = vec![
            Span {
                current: None,
                prior: Some(0),
                length: 1,
            },
            Span {
                current: Some(0),
                prior: Some(1),
                length: 3,
            },
            Span {
                current: Some(3),
                prior: None,
                length: 2,
            },
        ];
        let map = Mapping::checked(spans.clone(), false, 5, 4).unwrap();
        assert_eq!(map.masks(), [64, 0, 0, 0, 32, 32]);
        assert_eq!(map.position(0).unwrap(), (None, Some(0)));
        assert_eq!(map.position(3).unwrap(), (Some(2), Some(3)));
        assert_eq!(map.position(5).unwrap(), (Some(4), None));
        assert!(map.position(6).is_err());
        assert!(Mapping::checked(spans.clone(), false, 6, 4).is_err());
        for broken in [
            Span {
                current: None,
                prior: None,
                length: 1,
            },
            Span {
                current: Some(3),
                prior: None,
                length: 0,
            },
            Span {
                current: Some(3),
                prior: None,
                length: u32::MAX,
            },
            Span {
                current: Some(2),
                prior: None,
                length: 3,
            },
        ] {
            let mut invalid = spans.clone();
            invalid[2] = broken;
            assert!(Mapping::checked(invalid, false, 5, 4).is_err());
        }
    }

    #[test]
    fn only_a_mode_can_be_requested_not_a_client_supplied_mapping() {
        let item = json!({"id":8,"hash":"hash"});
        for kind in ["compare_outputs", "compare_frame"] {
            let mut req = json!({"kind":kind,"rev":3,"current":item,"prior":item,"aligned":true});
            if kind == "compare_frame" {
                req["index"] = json!(2);
            }
            assert!(serde_json::from_value::<Request>(req.clone()).is_ok());
            for (key, value) in [
                ("aligned", json!("true")),
                ("spans", json!([])),
                ("priorIndex", json!(9)),
            ] {
                let mut dirty = req.clone();
                dirty[key] = value;
                assert!(serde_json::from_value::<Request>(dirty).is_err());
            }
        }
    }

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
