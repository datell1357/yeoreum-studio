//! Official CLI only. A saved remote node must be an exact, single-output
//! match before quoting. No remote node is created or edited as a side effect.
use super::*;
use std::sync::atomic::AtomicBool;
use zeroize::Zeroizing;
const BAD: &str = "Dreamina의 공식 명령 응답을 확인할 수 없습니다.";
const CHANGED_NODE:&str="원격 노드의 원문, 모델, 화면비 또는 수량이 다릅니다. 같은 설정으로 저장한 단일 노드를 선택하세요.";
const OWNER: &str = "dreamina";
fn call(p: &WorkspaceProfile, args: &[&str]) -> Res<Value> {
    let exe = addon_probe::executable(p, OWNER)
        .ok_or("Dreamina Canvas CLI를 설치하거나 설정에서 경로를 선택하세요.")?;
    let flags = [args, &["--non-interactive", "--format", "json"]].concat();
    let raw = Zeroizing::new(
        agents::run(
            &exe,
            &flags,
            String::new(),
            Duration::from_secs(28),
            &AtomicBool::new(false),
        )
        .map_err(|_| BAD)?,
    );
    let mut v: Value = serde_json::from_str(&raw).map_err(|_| BAD)?;
    if v["schemaVersion"] != "2" || v["ok"] != true || !v["data"].is_object() {
        return Err(BAD.into());
    }
    Ok(v["data"].take())
}
fn profile(p: &WorkspaceProfile) -> Res<(String, bool)> {
    let version = call(p, &["version"])?;
    let schema = call(p, &["schema"])?;
    let required = ["auth", "model", "node", "operation"];
    if version["edition"] != "public"
        || !required.iter().all(|name| {
            schema["subcommands"]
                .as_array()
                .is_some_and(|arr| arr.iter().any(|v| v["name"] == *name))
        })
    {
        return Err(BAD.into());
    }
    let auth = call(p, &["auth", "status"])?;
    Ok((
        string(&version["version"])?.to_owned(),
        auth["loggedIn"] == true,
    ))
}
fn catalog(p: &WorkspaceProfile, kind: &str) -> Res<Vec<String>> {
    let v = call(p, &["model", "list", "--type", kind])?;
    Ok(items(&v["items"])?
        .iter()
        .filter(|m| m["type"] == kind)
        .filter_map(|m| m["model"].as_str())
        .filter(|s| knowledge::valid_part(s))
        .map(String::from)
        .collect())
}
pub fn status(p: &WorkspaceProfile) -> Res<Value> {
    let (version, auth) = profile(p)?;
    if !auth {
        return Ok(
            json!({"ready":false,"version":version,"reason":"공식 CLI에서 먼저 로그인하세요."}),
        );
    }
    let images = catalog(p, "image")?;
    let videos = catalog(p, "video")?;
    Ok(
        json!({"ready":true,"schema":2,"version":version,"images":images,"videos":videos,"models":(images.iter().chain(&videos).collect::<Vec<_>>())}),
    )
}
fn valid(remote: &str, node: &str) -> Res<()> {
    if uuid::Uuid::parse_str(remote).is_err()
        || node.len() < 3
        || node.len() > 128
        || node.starts_with('-')
        || !node
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err("Dreamina 프로젝트 UUID와 노드 ID를 확인하세요.".into());
    }
    Ok(())
}
fn show(p: &WorkspaceProfile, remote: &str, node: &str) -> Res<Value> {
    valid(remote, node)?;
    let result = call(
        p,
        &["node", "show", "--project-id", remote, "--node-id", node],
    )?;
    if items(&result["nodes"])?.len() != 1
        || result["nodes"][0]["node"]["nodeId"] != node
        || !result["draftVersion"].is_u64()
    {
        return Err(BAD.into());
    }
    Ok(result)
}
fn matches_shot(s: &Value, node: &Value) -> Res<()> {
    let g = &node["generation"];
    if !matches!(node["type"].as_str(), Some("image" | "video"))
        || g["model"] != s["model"]
        || g["prompt"] != draft::raw(s)?
        || g["ratio"] != s["aspect"]
        || g["outputCount"] != 1
        || !items(&s["refs"])?.is_empty()
        || !items(&g["references"])?.is_empty()
        || !items(&node["executionDependencyNodeIds"])?.is_empty()
        || !items(&node["upstreamNodeIds"])?.is_empty()
        || items(&g["promptParts"])?
            .iter()
            .any(|part| !part["referenceIndex"].is_null())
    {
        return Err(CHANGED_NODE.into());
    }
    if node["type"] == "video" {
        if !matches!(g["resolution"].as_str(), Some("480p" | "480P")) || g["mode"] != "t2v" {
            return Err("480p 드래프트가 확인된 텍스트 영상 노드만 실행할 수 있습니다.".into());
        }
        if g["durationSeconds"].as_f64() != Some(draft::frames(s)? as f64 / 24.) {
            return Err(CHANGED_NODE.into());
        }
    }
    Ok(())
}

// CLI v2 reports generationKind on the model specification, not node show.
fn sample_model(spec: &Value, g: &Value) -> Res<()> {
    let matches: Vec<_> = items(&spec["matches"])?
        .iter()
        .filter(|m| {
            m["kind"] == "generation"
                && m["resourceType"] == "video"
                && m["generation"]["model"] == g["model"]
                && m["generation"]["mode"] == g["mode"]
        })
        .collect();
    if spec["matchKind"] != "exact_key"
        || matches.is_empty()
        || matches
            .iter()
            .any(|m| m["generation"]["generationKind"] != "sample")
    {
        return Err("공개 모델 정보에서 드래프트 전용 모드를 확인할 수 없습니다.".into());
    }
    Ok(())
}
pub struct Quote {
    pub hash: String,
    pub credits: u64,
    subject: Value,
    pub video: bool,
}
fn exact_item(v: &Value, node: &str) -> Res<()> {
    let rows = items(&v["items"])?;
    if rows.len() != 1
        || rows[0]["nodeId"] != node
        || !rows[0]["error"].is_null()
        || rows[0]
            .get("generationDiff")
            .is_some_and(|d| d.as_array().is_none_or(|v| !v.is_empty()))
    {
        return Err("원격 노드나 실행 조건이 변경됐습니다. 다시 확인하세요.".into());
    }
    Ok(())
}
fn amount(v: &Value, node: &str, draft: &Value) -> Res<u64> {
    exact_item(v, node)?;
    let n = v["totalMaxCredits"].as_u64().ok_or(BAD)?;
    if v["items"][0]["maxCredits"] != n
        || v["confirmable"] == false
        || !draft.is_u64()
        || v["draftVersion"] != *draft
    {
        return Err("견적 또는 원격 초안이 변경됐습니다. 다시 확인하세요.".into());
    }
    Ok(n)
}
pub fn quote(
    p: &WorkspaceProfile,
    scene: &draft::Scene,
    version: &str,
    remote: &str,
    node: &str,
) -> Res<Quote> {
    let snapshot = show(p, remote, node)?;
    let target = &snapshot["nodes"][0]["node"];
    matches_shot(&scene.shot, target)?;
    let name = string(&scene.shot["model"])?;
    if name.starts_with('-')
        || !catalog(p, string(&target["type"])?)?
            .iter()
            .any(|v| v == name)
    {
        return Err("공개 모델 목록에서 찾을 수 없습니다.".into());
    }
    let video = target["type"] == "video";
    if video {
        let spec = call(p, &["model", name, "--type", "video"])?;
        sample_model(&spec, &target["generation"])?;
    }
    let q = call(
        p,
        &["node", "quote", "--project-id", remote, "--node-id", node],
    )?;
    let credits = amount(&q, node, &snapshot["draftVersion"])?;
    let subject = q["consumptionSubject"].clone();
    let hash = ws::sha(
        json!([
            version,
            scene.rev,
            remote,
            node,
            snapshot["draftVersion"],
            target["generation"],
            subject,
            credits,
            q["confirmationRequired"]
        ])
        .to_string()
        .as_bytes(),
    );
    Ok(Quote {
        hash,
        credits,
        subject,
        video,
    })
}
fn pending(id: &str) -> String {
    format!("접수 상태가 불분명합니다. 재실행하지 말고 이 번호로 결과를 확인하세요. {id}")
}
pub fn pending_jobs(db: &Connection, project: &str) -> Res<Vec<Value>> {
    let mut q = db
        .prepare(
            "SELECT v FROM docs WHERE project_id=? AND k LIKE 'dreamina/%' ORDER BY rowid DESC",
        )
        .map_err(msg)?;
    let mut jobs = vec![];
    let mut rows = q.query([project]).map_err(msg)?;
    while let Some(row) = rows.next().map_err(msg)? {
        let v: Value = serde_json::from_str(&row.get::<_, String>(0).map_err(msg)?).map_err(msg)?;
        if credit_budget::unresolved(db, project, OWNER, string(&v["request"])?)? {
            jobs.push(json!({"submit":v["submit"],"node":v["node"],"ceiling":v["ceiling"],"remote":v["remote"]}))
        }
    }
    Ok(jobs)
}
fn ensure_unique(db: &Connection, project: &str, remote: &str, node: &str) -> Res<()> {
    for old in pending_jobs(db, project)? {
        if old["node"] == node && old["remote"] == remote {
            return Err(pending(string(&old["submit"])?));
        }
    }
    Ok(())
}
fn confirmation(mut v: Value, q: &Quote) -> Res<Zeroizing<String>> {
    if v["creditCeiling"] != q.credits || v["consumptionSubject"] != q.subject {
        return Err(BAD.into());
    }
    match v["creditConfirmationToken"].take() {
        Value::String(s)
            if !s.is_empty() && !s.starts_with('-') && !s.contains(char::is_whitespace) =>
        {
            Ok(Zeroizing::new(s))
        }
        _ => Err(BAD.into()),
    }
}
pub fn run(b: &Backend, p: &WorkspaceProfile, project: &str, request: Request) -> Res<Value> {
    let Request::Run {
        rev,
        version,
        remote,
        node,
        quote: expected,
        ceiling,
        approved,
        exceptions,
    } = request
    else {
        return Err(INVALID.into());
    };
    require_approval(approved)?;
    let scene = b.production_scope(Some(&p.id), project, |db, w| {
        let scene = target_version(db, w, project, rev, &version, OWNER)?;
        w.receipt(
            db,
            &scene.check(w, project, Operation::Inspect, exceptions.clone())?,
        )?;
        let budget = credit_budget::view(db, project)?;
        if ceiling > 0 && budget["limit"].is_null() {
            return Err("설정에서 작품 크레딧 한도를 정하세요.".into());
        }
        ensure_unique(db, project, &remote, &node)?;
        Ok(scene)
    })?;
    let q = quote(p, &scene, &version, &remote, &node)?;
    if q.hash != expected || q.credits != ceiling {
        return Err("견적이 바뀌었습니다. 재확인 후 승인하세요.".into());
    }
    let submit = uid();
    let key = format!("dreamina/{submit}");
    let cap = ceiling.to_string();
    // Confirming obtains a scoped token only. Never dispatch even a free job
    // without an enforceable ceiling, or persist the token in the workspace.
    let token = confirmation(
        call(
            p,
            &[
                "node",
                "confirm",
                "--project-id",
                &remote,
                "--node-id",
                &node,
                "--credit-ceiling",
                &cap,
            ],
        )?,
        &q,
    )?;
    if quote(p, &scene, &version, &remote, &node)?.hash != expected {
        return Err(CHANGED_NODE.into());
    }
    b.production_scope(Some(&p.id),project,|db,w|{
        credit_budget::reserve_with(db,project,OWNER,&expected,&cap,|tx|{
            ensure_unique(tx,project,&remote,&node)?;
            let scene=target_version(tx,w,project,rev,&version,OWNER)?;
            let check=scene.check(w,project,Operation::Inspect,exceptions)?;
            w.submission(tx,check,approved,Some((OWNER,&expected,&cap)))?;
            storage::cas(tx,project,&key,&json!({"remote":remote,"node":node,"version":version,"scene":scene.id,"request":expected,"submit":submit,"ceiling":ceiling}),0)?;
            Ok(())
        })
    })?;
    let args = [
        "node",
        "run",
        "--project-id",
        &remote,
        "--node-id",
        &node,
        "--submit-id",
        &submit,
        "--credit-token",
        token.as_str(),
    ];
    let result = call(p, &args).map_err(|_| pending(&submit))?;
    let item = &result["items"][0];
    if exact_item(&result, &node).is_err()
        || item["submitId"] != submit
        || result["consumptionSubject"] != q.subject
        || !item["state"].is_string()
    {
        return Err(pending(&submit));
    }
    b.production_scope(Some(&p.id), project, |db, _| {
        credit_budget::accepted(db, project, OWNER, &expected, &submit)
    })
    .map_err(|_| pending(&submit))?;
    Ok(json!({"submit":submit,"state":item["state"],"ceiling":ceiling}))
}
fn settled_amount(status: &Value, rows: &[&Value], submit: &str) -> Res<Option<u64>> {
    if status["operationRef"] != submit {
        return Err(BAD.into());
    }
    let resources = items(&status["resources"])?;
    let success = |v: &Value| matches!(v.as_str(), Some("succeeded" | "success" | "completed"));
    if rows.len() != 1
        || resources.len() != 1
        || !success(&status["state"])
        || !success(&resources[0]["state"])
        || rows[0]["submitId"] != submit
        || !rows[0]["resourceId"].is_string()
        || rows[0]["resourceId"] != resources[0]["resourceId"]
    {
        return Ok(None);
    }
    Ok(rows[0]["creditsAmount"].as_u64())
}
pub fn recover(b: &Backend, p: &WorkspaceProfile, project: &str, submit: &str) -> Res<Value> {
    if uuid::Uuid::parse_str(submit).is_err() {
        return Err(INVALID.into());
    }
    let key = format!("dreamina/{submit}");
    let job = b.production_scope(Some(&p.id), project, |db, _| {
        storage::doc(db, project, &key)
    })?;
    let data = &job["value"];
    if data["submit"] != submit {
        return Err("현재 작품에 해당 접수 번호가 없습니다.".into());
    }
    let (remote, node, request) = (
        string(&data["remote"])?,
        string(&data["node"])?,
        string(&data["request"])?,
    );
    valid(remote, node)?;
    let status = call(p, &["operation", "status", submit, "--project-id", remote])?;
    let state = string(&status["state"])?;
    let snapshot = show(p, remote, node)?;
    let resources = &snapshot["nodes"][0]["node"]["resources"];
    let rows: Vec<_> = items(resources)?
        .iter()
        .filter(|v| v["submitId"] == submit)
        .collect();
    let settled = settled_amount(&status, &rows, submit)?;
    if let Some(n) = settled {
        b.production_scope(Some(&p.id), project, |db, _| {
            credit_budget::accepted(db, project, OWNER, request, submit)?;
            credit_budget::settle(db, project, OWNER, request, &n.to_string())
        })?;
    }
    Ok(json!({"submit":submit,"state":state,"results":rows.len(),"settled":settled}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_ambiguous_or_increased_quote() {
        let mut q = json!({"items":[{"nodeId":"node_1","maxCredits":3}],"draftVersion":4,"totalMaxCredits":3});
        assert_eq!(amount(&q, "node_1", &json!(4)), Ok(3));
        assert!(amount(&q, "node_2", &json!(4)).is_err());
        assert!(amount(&q, "node_1", &json!(5)).is_err());
        q["items"][0]["maxCredits"] = json!(6);
        assert!(amount(&q, "node_1", &json!(4)).is_err());
        assert!(require_approval(false).is_err());
    }
    #[test]
    fn verifies_match_and_sample() {
        let s = json!({"model":"test","platform":"dreamina","mode":"raw","originals":{"dreamina/test":"원문"},"aspect":"16:9","refs":[],"cuts":[{"frames":48}]});
        let mut node = json!({"type":"video","upstreamNodeIds":[],"executionDependencyNodeIds":[],"generation":{"model":"test","mode":"t2v","ratio":"16:9","prompt":"원문","outputCount":1,"resolution":"480p","durationSeconds":2,"references":[],"promptParts":[]}});
        matches_shot(&s, &node).unwrap();
        for (k, v) in [
            ("outputCount", json!(2)),
            ("resolution", json!("unknown")),
            ("durationSeconds", json!(3)),
            ("references", json!(["ref"])),
            ("mode", json!("m2v")),
        ] {
            let mut wrong = node.clone();
            wrong["generation"][k] = v;
            assert!(matches_shot(&s, &wrong).is_err());
        }
        let mut spec = json!({"matchKind":"exact_key","matches":[{"kind":"generation","resourceType":"video","generation":{"model":"test","mode":"t2v","generationKind":"sample"}}]});
        sample_model(&spec, &node["generation"]).unwrap();
        spec["matches"][0]["generation"]["generationKind"] = json!("other");
        assert!(sample_model(&spec, &node["generation"]).is_err());
        node["executionDependencyNodeIds"] = json!(["extra"]);
        assert!(matches_shot(&s, &node).is_err());
    }
    #[test]
    fn downstream_changes_are_not_silently_accepted() {
        let mut q = json!({"items":[{"nodeId":"node_1","maxCredits":3,"generationDiff":[{"fieldPath":"model"}]}],"draftVersion":4,"totalMaxCredits":3});
        assert!(amount(&q, "node_1", &json!(4)).is_err());
        q["items"][0]["generationDiff"] = json!([]);
        assert!(amount(&q, "node_1", &json!(4)).is_ok());
        let mut status = json!({"operationRef":"submit","state":"succeeded","resources":[{"resourceId":"res","state":"succeeded"}]});
        let row = json!({"resourceId":"res","submitId":"submit","creditsAmount":2});
        assert_eq!(settled_amount(&status, &[&row], "submit"), Ok(Some(2)));
        assert!(settled_amount(&status, &[&row], "another").is_err());
        for value in [
            json!([]),
            json!([{"resourceId":"res","state":"failed"}]),
            json!([{"resourceId":"other","state":"succeeded"}]),
        ] {
            status["resources"] = value;
            assert_eq!(settled_amount(&status, &[&row], "submit"), Ok(None));
        }
    }
    #[test]
    fn another_ui_revision_cannot_resubmit_a_pending_node() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE docs(project_id TEXT, k TEXT, v TEXT, rev INTEGER, PRIMARY KEY(project_id,k))").unwrap();
        credit_budget::set_limit(&mut db, "p", Some("5")).unwrap();
        credit_budget::reserve_with(&mut db,"p",OWNER,"request","4",|tx|{
            storage::cas(tx,"p","dreamina/submit",&json!({"remote":"project","node":"id","request":"request","submit":"submit","ceiling":4}),0)?;
            Ok(())
        }).unwrap();
        assert!(ensure_unique(&db, "p", "project", "id").is_err());
        assert!(ensure_unique(&db, "p", "project", "other").is_ok());
        credit_budget::settle(&mut db, "p", OWNER, "request", "3").unwrap();
        assert!(ensure_unique(&db, "p", "project", "id").is_ok());
    }
}
