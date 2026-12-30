use super::*;

const REVIEW: &str = "인계할 편집판이나 발행 상태가 바뀌었습니다. 다시 점검하세요.";

pub(super) fn inspect(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Value> {
    let plan = Plan::load(db, w, project, rev)?;
    plan.gate(db, w, project, &[])?;
    inspect_plan(db, project, rev, &plan)
}

pub(super) fn inspect_plan(db: &Connection, project: &str, rev: i64, plan: &Plan) -> Res<Value> {
    let receipt = &latest(db, project)?["final"];
    let mut screen = None;
    if !receipt.is_null() {
        if let Some(row) = editions::comparable(db, project, plan)?
            .into_iter()
            .find(|e| e.stamp == plan.stamp && changes::is_current(e, receipt))
        {
            // The original edit is still useful if only a publication is damaged.
            if row
                .checked_path(plan)
                .and_then(|(path, names)| render::check_subtitles((&plan.edit, &path, &names)))
                .is_ok()
            {
                screen = Some(row.origin());
            }
        }
    }
    let unavailable = if receipt.is_null() {
        Some("missing")
    } else if screen.is_none() {
        Some("damaged")
    } else {
        None
    };
    let report = handoff_map::report(plan);
    let state = ws::sha(
        json!([
            project,
            rev,
            plan.stamp,
            plan.title,
            source_paths(plan),
            plan.provenance(),
            plan.sounds,
            report,
            storage::doc(db, project, OUTPUT)?["rev"],
            receipt,
            screen
        ])
        .to_string()
        .as_bytes(),
    );
    let token = |mode: &str| ws::sha(format!("handoff/v1/{mode}/{state}").as_bytes());
    Ok(json!({"rev":rev,"report":report,"token":token("original"),
        "screenToken":screen.as_ref().map(|_|token("screen")),"final":screen,"unavailable":unavailable}))
}

pub(super) fn confirm(
    db: &Connection,
    project: &str,
    rev: i64,
    plan: &Plan,
    hash: Option<&str>,
) -> Res<Value> {
    let hash = hash.filter(|s| digest(s)).ok_or(REVIEW)?;
    let check = inspect_plan(db, project, rev, plan)?;
    let screen = if check["token"] == hash {
        Value::Null
    } else if check["screenToken"] == hash && check["final"].is_object() {
        check["final"].clone()
    } else {
        return Err(REVIEW.into());
    };
    Ok(json!({"version":1,"rev":rev,"report":check["report"],"screen":screen}))
}
