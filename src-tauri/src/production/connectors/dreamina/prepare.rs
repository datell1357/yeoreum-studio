//! Save one published text-to-video draft. Only the first claimant may write.
use super::*;

const MODEL: &str = "seedance_2.5_draft";
const WEB: &str = "이 판은 참조를 포함해 웹 브리지로 전달하세요.";

pub(in crate::production::connectors) struct Request {
    pub rev: i64,
    pub version: String,
    pub remote: String,
    pub login: Option<String>,
    pub existing: Option<String>,
    pub approved: bool,
    pub exceptions: Vec<Exception>,
}

fn text_only(s: &Value, prompt: &str) -> Res<()> {
    if draft::is_web(s)
        || !items(&s["refs"])?.is_empty()
        || !s["branch"].is_null()
        || prompt.contains("{{")
        || ["@image", "@video", "@audio"]
            .iter()
            .any(|tag| prompt.contains(tag))
    {
        return Err(WEB.into());
    }
    if s["model"] != MODEL {
        return Err("Seedance 2.5 드래프트로 발행한 480p 텍스트 영상만 준비할 수 있습니다.".into());
    }
    let frames = draft::frames(s)?;
    if !(4 * 24..=30 * 24).contains(&frames) || frames % 24 != 0 {
        return Err("초안은 4초에서 30초까지 1초 단위로 저장하세요.".into());
    }
    if prompt.trim().is_empty() || prompt.starts_with("--") || prompt.contains('\0') {
        return Err("발행한 원문을 확인하세요.".into());
    }
    knowledge::ensure_safe(prompt)
}

fn check_plan(data: &Value, record: &Value, s: &Value) -> Res<()> {
    let plan = &data["plan"];
    let g = &plan["generation"];
    if data["dryRun"] != true
        || !items(&data["sideEffects"])?.is_empty()
        || !string(&plan["action"])?.eq_ignore_ascii_case("create")
        || plan["nodeType"] != "video"
        || plan["project"]["value"] != record["remote"]
        || plan["node"]["value"] != record["node"]
        || plan["update"]["value"] != record["update"]
        || plan["position"]["x"].as_f64() != record["x"].as_f64()
        || plan["position"]["y"].as_f64() != record["y"].as_f64()
        || !plan["submission"].is_null()
        || !plan["importKind"].is_null()
        || plan
            .get("references")
            .is_some_and(|r| r.as_array().is_none_or(|a| !a.is_empty()))
        || g["model"] != MODEL
        || g["mode"] != "t2v"
        || g["prompt"] != draft::raw(s)?
        || g["outputCount"] != 1
        || g["ratio"] != s["aspect"]
        || !matches!(g["resolution"].as_str(), Some("480p" | "480P"))
        || g["durationSeconds"].as_f64() != Some(draft::frames(s)? as f64 / 24.)
    {
        return Err("Dreamina의 저장 계획이 단일 영상 초안과 다릅니다.".into());
    }
    Ok(())
}

fn check_saved(s: &Value, record: &Value, node: &Value) -> Res<()> {
    if node["nodeId"] != record["node"]
        || node["type"] != "video"
        || !items(&node["resources"])?.is_empty()
        || !node["parentNodeId"].is_null()
        || node.get("layout").is_some_and(|layout| {
            layout["x"].as_f64() != record["x"].as_f64()
                || layout["y"].as_f64() != record["y"].as_f64()
        })
    {
        return Err(CHANGED_NODE.into());
    }
    matches_shot(s, node)
}

fn saved_version(reply: &Value, record: &Value, s: &Value) -> Res<u64> {
    let mutation = &reply["mutation"];
    if !reply["submission"].is_null()
        || !reply["approval"].is_null()
        || !reply["quote"].is_null()
        || mutation
            .get("generationDiff")
            .is_some_and(|v| v.as_array().is_none_or(|a| !a.is_empty()))
    {
        return Err(CHANGED_NODE.into());
    }
    if !reply["node"].is_null() {
        check_saved(s, record, &reply["node"])?;
    }
    mutation["savedDraftVersion"]
        .as_u64()
        .filter(|v| *v > 0)
        .ok_or_else(|| BAD.into())
}

// A remote portrait draft can be much taller than its tile in the editor.
// Keep the 04 column and leave space below the lowest occupied row.
fn below(nodes: &[Value], minimum: f64) -> Res<f64> {
    let mut y = minimum;
    for row in nodes {
        let node = &row["node"];
        let pos = &node["layout"];
        if !node["parentNodeId"].is_null() || !pos["height"].as_f64().is_some_and(|n| n > 0.) {
            return Err(UNCLEAR.into());
        }
        let bottom = pos["y"].as_f64().ok_or(UNCLEAR)? + pos["height"].as_f64().ok_or(UNCLEAR)?;
        y = y.max(bottom.ceil() + 80.);
    }
    if !y.is_finite() {
        return Err(UNCLEAR.into());
    }
    Ok(y)
}

const UNCLEAR: &str = "기존 노드의 위치를 확인할 수 없습니다. 캔버스를 확인한 뒤 다시 시도하세요.";

fn free_row(p: &WorkspaceProfile, remote: &str, minimum: f64) -> Res<f64> {
    let mut offset = 0usize;
    let mut version = None;
    let mut y = minimum;
    loop {
        let list = call(
            p,
            &[
                "node",
                "find",
                "--project-id",
                remote,
                "--limit",
                "20",
                "--offset",
                &offset.to_string(),
            ],
        )?;
        let entries = items(&list["items"])?;
        let rev = list["draftVersion"].as_u64().ok_or(UNCLEAR)?;
        if list["projectId"] != remote
            || list["offset"] != offset
            || version.is_some_and(|v| v != rev)
        {
            return Err(UNCLEAR.into());
        }
        version = Some(rev);
        if !entries.is_empty() {
            let mut args = vec!["node", "show", "--project-id", remote];
            for entry in entries {
                let id = string(&entry["nodeId"])?;
                valid(remote, id)?;
                args.extend(["--node-id", id]);
            }
            let page = call(p, &args)?;
            let nodes = items(&page["nodes"])?;
            if page["draftVersion"] != rev
                || nodes.len() != entries.len()
                || entries
                    .iter()
                    .any(|e| !nodes.iter().any(|n| n["node"]["nodeId"] == e["nodeId"]))
            {
                return Err(UNCLEAR.into());
            }
            y = below(nodes, y)?;
        }
        offset += entries.len();
        if list["hasMore"] == false && list["total"] == offset {
            return Ok(y);
        }
        if list["hasMore"] != true || entries.is_empty() || offset > 1000 {
            return Err(UNCLEAR.into());
        }
    }
}

pub(in crate::production::connectors) fn create(
    b: &Backend,
    p: &WorkspaceProfile,
    project: &str,
    request: Request,
) -> Res<Value> {
    let Request {
        rev,
        version,
        remote,
        login,
        existing,
        approved,
        exceptions,
    } = request;
    require_approval(approved)?;
    let remote = uuid::Uuid::parse_str(&remote)
        .ok()
        .filter(|id| !id.is_nil() && remote.len() == 36)
        .ok_or("기존 Dreamina 캔버스의 프로젝트 UUID를 확인하세요.")?
        .to_string();
    let profile_id = Some(p.id.as_str());
    let checked = |db: &Connection, w: &Workspace| -> Res<draft::Scene> {
        if w.profile.prefs.bins.get(OWNER) != p.prefs.bins.get(OWNER) {
            return Err(CHANGED.into());
        }
        let scene = target_version(db, w, project, rev, &version, OWNER)?;
        text_only(&scene.shot, &draft::raw(&scene.shot)?)?;
        w.receipt(
            db,
            &scene.check(w, project, Operation::Inspect, exceptions.clone())?,
        )?;
        Ok(scene)
    };
    // Keep drafts outside the paid dreamina/ job namespace. A UI revision
    // change or a renewed login must never mint another node for this order.
    let key = format!("dreamina-draft/{remote}/{version}");
    let (scene, old) = b.production_scope(profile_id, project, |db, w| {
        Ok((checked(db, w)?, storage::doc(db, project, &key)?))
    })?;
    if existing
        .as_ref()
        .is_some_and(|node| old["value"]["node"] != *node)
    {
        return Err("저장한 초안 번호가 다릅니다. 수령 목록을 다시 확인하세요.".into());
    }
    let s = &scene.shot;
    let (session, _, scope) = scoped_wallet(p)?;
    if old["rev"] == 0 && login.as_deref() != Some(login_tag(&session).as_str()) {
        return Err("로그인 상태가 바뀌었습니다. 연결 확인 후 초안 저장을 다시 승인하세요.".into());
    }
    let spec = call(p, &["model", MODEL, "--type", "video"])?;
    sample_model(&spec, &json!({"model":MODEL,"mode":"t2v"}))?;
    let mut record = old["value"].clone();
    let mut saved = None;
    if old["rev"] == 0 {
        if !catalog(p, "video")?.iter().any(|m| m == MODEL) {
            return Err("공개 영상 모델 목록에서 드래프트를 찾을 수 없습니다.".into());
        }
        let tile = format!("{}:4", scene.id);
        let pos = scene
            .board
            .nodes
            .iter()
            .find(|n| n.id == tile && n.step == 4)
            .ok_or(INVALID)?;
        let node = format!("node_{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
        let update = uid();
        let prompt = draft::raw(s)?;
        let duration = (draft::frames(s)? / 24).to_string();
        let x = pos.x.to_string();
        let row = free_row(p, &remote, pos.y)?;
        let y = row.to_string();
        record = json!({"scope":scope,"scene":scene.id,"version":version,"remote":remote,
                        "created":now(),"model":MODEL,"frames":draft::frames(s)?,"aspect":s["aspect"],
                        "node":node,"update":update,"x":pos.x,"y":row});
        let args = [
            "node",
            "create",
            "video",
            "--project-id",
            &remote,
            "--model",
            MODEL,
            "--mode",
            "t2v",
            "--duration",
            &duration,
            "--ratio",
            string(&s["aspect"])?,
            "--resolution",
            "480p",
            "--count",
            "1",
            "--node-id",
            &node,
            "--update-id",
            &update,
            "--x",
            &x,
            "--y",
            &y,
            "--prompt",
            &prompt,
        ];
        let plan = call(p, &[args.as_slice(), &["--dry-run"]].concat())?;
        check_plan(&plan, &record, s)?;
        if scoped_wallet(p)?.0 != session {
            return Err(ACCOUNT_CHANGED.into());
        }
        b.production_scope(profile_id, project, |db, w| {
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(msg)?;
            if checked(&tx, w)?.shot != *s {
                return Err(CHANGED.into());
            }
            storage::cas(&tx, project, &key, &record, 0)?;
            tx.commit().map_err(msg)
        })?;
        // A transport failure is inconclusive. Continue only to read back
        // the recorded identity, never to replay the write.
        if let Ok(reply) = call(p, &args) {
            saved = Some(saved_version(&reply, &record, s)?);
        }
    } else if record["scope"] != scope
        || record["remote"] != remote
        || record["scene"] != scene.id
        || record["version"] != version
    {
        return Err("기존 초안을 저장한 계정과 발행판을 확인하세요.".into());
    }
    let node = string(&record["node"])?;
    let snapshot = show(p, &remote, node).map_err(|_| {
        format!("초안 저장 여부가 불분명합니다. 같은 요청으로 이 노드만 다시 확인하세요. {node}")
    })?;
    let row = &snapshot["nodes"][0];
    if snapshot["draftVersion"] == 0
        || saved.is_some_and(|v| snapshot["draftVersion"] != v)
        || row.get("nodeId").is_some_and(|id| id != node)
        || row
            .get("result")
            .is_some_and(|v| !v.as_str().is_some_and(|r| r.eq_ignore_ascii_case("found")))
        || !row["errorCode"].is_null()
    {
        return Err(CHANGED_NODE.into());
    }
    check_saved(s, &record, &row["node"])?;
    receipts::check_account(p, &record)?;
    b.production_scope(profile_id, project, |db, w| {
        if checked(db, w)?.shot != *s {
            return Err(CHANGED.into());
        }
        if record["verified"] != true {
            let tx = db.transaction().map_err(msg)?;
            record["verified"] = json!(true);
            record["draftVersion"] = snapshot["draftVersion"].clone();
            storage::cas(&tx, project, &key, &record, 1)?;
            storage::audit(&tx, project, "gate_checked", &version, "Dreamina 영상 초안 저장 확인",
                &json!({"step":4,"remote":remote,"node":record["node"],"draftVersion":record["draftVersion"]}), None)?;
            tx.commit().map_err(msg)?;
        }
        Ok(json!({"node":record["node"],"remote":remote}))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_portrait_height_preserves_spacing() {
        let portrait = json!({"node":{"layout":{"x":464,"y":84,"width":320,"height":568.889}}});
        assert_eq!(below(&[], 84.).unwrap(), 84.);
        assert_eq!(
            below(
                &[
                    portrait.clone(),
                    json!({"node":{"layout":{"y":1,"height":64}}})
                ],
                460.
            )
            .unwrap(),
            733.
        );
        assert_eq!(below(&[portrait], 900.).unwrap(), 900.);
        assert!(below(&[json!({"node":{}})], 84.).is_err());
    }

    fn shot() -> Value {
        json!({"platform":"dreamina","mode":"raw","model":MODEL,
            "originals":{"dreamina/seedance_2.5_draft":"원문"},"aspect":"16:9",
            "refs":[],"cuts":[{"frames":120}]})
    }
    #[test]
    fn only_plain_published_video_conditions() {
        let mut s = shot();
        for frames in [95, 96, 97, 120, 720, 721] {
            s["cuts"][0]["frames"] = json!(frames);
            assert_eq!(
                text_only(&s, "원문").is_ok(),
                matches!(frames, 96 | 120 | 720)
            );
        }
        for (field, value) in [
            ("web", json!(true)),
            ("branch", json!({"kind":"fresh_root"})),
            ("model", json!("other")),
            ("refs", json!([{}])),
        ] {
            let mut changed = shot();
            changed[field] = value;
            assert!(text_only(&changed, "원문").is_err());
        }
        for prompt in ["", "{{node:node_0000000001}}", "@image1", "--help"] {
            assert!(text_only(&shot(), prompt).is_err());
        }
    }
    #[test]
    fn plan_binds_one_target_and_cannot_submit() {
        let record = json!({"remote":"r","node":"n","update":"u","x":464,"y":84});
        let mut data = json!({"dryRun":true,"sideEffects":[],"plan":{
            "action":"create","nodeType":"video","project":{"value":"r"},
            "node":{"value":"n"},"update":{"value":"u"},"position":{"x":464,"y":84},
            "generation":{"model":MODEL,"mode":"t2v","prompt":"원문","ratio":"16:9",
            "resolution":"480p","durationSeconds":5,"outputCount":1}}});
        check_plan(&data, &record, &shot()).unwrap();
        for (path, value) in [
            ("/plan/project/value", json!("other")),
            ("/plan/node/value", json!("other")),
            ("/plan/generation/outputCount", json!(2)),
            ("/plan/generation/prompt", json!("변경")),
            ("/plan/generation/resolution", json!("unknown")),
            ("/sideEffects", json!(["write"])),
        ] {
            let mut changed = data.clone();
            *changed.pointer_mut(path).unwrap() = value;
            assert!(check_plan(&changed, &record, &shot()).is_err());
        }
        data["plan"]["submission"] = json!({});
        assert!(check_plan(&data, &record, &shot()).is_err());
    }
    #[test]
    fn changed_node_or_execution_is_not_a_saved_draft() {
        let record = json!({"node":"n"});
        let mut reply = json!({"mutation":{"savedDraftVersion":2},"node":{
            "nodeId":"n","type":"video","resources":[],"upstreamNodeIds":[],"executionDependencyNodeIds":[],
            "generation":{"model":MODEL,"mode":"t2v","prompt":"원문","ratio":"16:9","resolution":"480p",
            "durationSeconds":5,"outputCount":1,"references":[],"promptParts":[]}}});
        assert_eq!(saved_version(&reply, &record, &shot()), Ok(2));
        reply["node"]["nodeId"] = json!("other");
        assert!(saved_version(&reply, &record, &shot()).is_err());
        reply["node"]["nodeId"] = json!("n");
        reply["submission"] = json!({});
        assert!(saved_version(&reply, &record, &shot()).is_err());
    }
}
