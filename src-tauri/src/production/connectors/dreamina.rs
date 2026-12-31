//! Official CLI only. A saved remote node must be an exact, single-output
//! match before quoting. Draft creation is a separate, confirmed action.
pub(super) mod ledger;
pub(super) mod prepare;
pub(super) mod receipts;
#[cfg(test)]
mod stage19;
use super::*;
use std::sync::atomic::AtomicBool;
use zeroize::Zeroizing;
const BAD: &str = "Dreamina의 공식 명령 응답을 확인할 수 없습니다.";
const CHANGED_NODE:&str="원격 노드의 원문, 모델, 화면비 또는 수량이 다릅니다. 같은 설정으로 저장한 단일 노드를 선택하세요.";
const OWNER: &str = "dreamina";
const ACCOUNT_CHANGED: &str = "로그인 상태가 바뀌었습니다. 연결과 견적을 다시 확인하세요.";
// Local approval tags expire on restart. Recovery uses only the durable owner scope.
static SESSION: std::sync::LazyLock<String> = std::sync::LazyLock::new(uid);
fn login_tag(session: &str) -> String {
    ws::sha(format!("{}:{session}", *SESSION).as_bytes())
}
pub(super) fn label(scope: &str) -> String {
    ws::sha(scope.as_bytes())[..10].to_string()
}
pub(super) fn source(version: &str, shot: &Value) -> Res<String> {
    Ok(ws::sha(
        json!([
            version,
            shot["id"],
            shot["platform"],
            shot["model"],
            draft::raw(shot)?,
            shot["refs"],
            shot["aspect"],
            draft::frames(shot)?,
            shot["branch"]
        ])
        .to_string()
        .as_bytes(),
    ))
}
fn call(p: &WorkspaceProfile, args: &[&str]) -> Res<Value> {
    #[cfg(feature = "app-qa")]
    if crate::qa::local_orders() {
        return crate::qa::orders::official(args);
    }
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
// Keep an opaque fingerprint for the current process only. A named CLI
// profile can be signed back in as a different account without changing its name.
fn identity(auth: &Value, details: &Value) -> Res<String> {
    let user = details["userId"].as_u64().filter(|v| *v != 0).ok_or(BAD)?;
    if auth["loggedIn"] != true
        || auth["profile"].as_str().is_none_or(str::is_empty)
        || auth["expiresAt"].is_null()
    {
        return Err(BAD.into());
    }
    Ok(ws::sha(
        json!([
            auth["profile"],
            auth["region"],
            auth["environment"],
            auth["expiresAt"],
            user
        ])
        .to_string()
        .as_bytes(),
    ))
}
fn balance(details: &Value, ceiling: u64) -> Res<()> {
    if ceiling == 0 {
        return Ok(());
    }
    let mut known = false;
    for available in [
        &details["credits"]["available"],
        &details["availableCredits"],
    ] {
        if available.is_null() {
            continue;
        }
        if !credit_budget::covers(string(available)?, ceiling)? {
            return Err("사용 가능한 크레딧이 견적보다 적습니다. 계정 잔액을 확인하세요.".into());
        }
        known = true;
    }
    if !known {
        return Err("잔액을 확인할 수 없어 제출을 중단했습니다.".into());
    }
    Ok(())
}
fn wallet(p: &WorkspaceProfile) -> Res<(String, Value)> {
    let (session, details, _) = scoped_wallet(p)?;
    Ok((session, details))
}
fn scoped_wallet(p: &WorkspaceProfile) -> Res<(String, Value, String)> {
    let auth = call(p, &["auth", "status"])?;
    if auth["loggedIn"] != true {
        return Err(BAD.into());
    }
    let details = call(p, &["auth", "account"])?;
    let session = identity(&auth, &details)?;
    // Recovery must survive token renewal, but never a change of account.
    let scope = ws::sha(
        json!([
            p.id,
            auth["profile"],
            auth["region"],
            auth["environment"],
            details["userId"]
        ])
        .to_string()
        .as_bytes(),
    );
    Ok((session, details, scope))
}
pub(super) fn account(p: &WorkspaceProfile) -> Option<String> {
    wallet(p).ok().map(|x| x.0)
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
    let (session, _, scope) = scoped_wallet(p)?;
    let images = catalog(p, "image")?;
    let videos = catalog(p, "video")?;
    Ok(
        json!({"ready":true,"schema":2,"version":version,"authScope":label(&scope),"login":login_tag(&session),"images":images,"videos":videos,"models":(images.iter().chain(&videos).collect::<Vec<_>>())}),
    )
}
pub(super) fn valid(remote: &str, node: &str) -> Res<()> {
    if uuid::Uuid::parse_str(remote).is_err()
        || remote.len() != 36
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
    if result.get("projectId").is_some_and(|id| id != remote)
        || items(&result["nodes"])?.len() != 1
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
    pub(super) scope: String,
    pub(super) draft: u64,
    session: String,
    input: String,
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
    if draft::is_web(&scene.shot) || scene.shot["branch"]["kind"] == "incremental_edit" {
        return Err("이 판은 참조를 포함해 웹 브리지로 전달하세요.".into());
    }
    let (session, _, scope) = scoped_wallet(p)?;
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
    if subject.is_null() || subject == "" {
        return Err("견적의 결제 주체를 확인할 수 없습니다.".into());
    }
    let input = source(version, &scene.shot)?;
    let hash = ws::sha(
        json!([
            scope,
            login_tag(&session),
            input,
            version,
            scene.rev,
            remote,
            node,
            snapshot["draftVersion"],
            target["type"],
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
        scope,
        session,
        input,
        draft: snapshot["draftVersion"].as_u64().ok_or(BAD)?,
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
        if old["node"] == node && string(&old["remote"])?.eq_ignore_ascii_case(remote) {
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
pub fn run(
    b: &Backend,
    p: &WorkspaceProfile,
    project: &str,
    request: Request,
    epoch: Option<&str>,
) -> Res<Value> {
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
    if epoch.is_none() {
        require_approval(approved)?
    }
    let scene = b.production_scope(Some(&p.id), project, |db, w| {
        let scene = target_version(db, w, project, rev, &version, OWNER)?;
        w.receipt(
            db,
            &scene.check(w, project, Operation::Inspect, exceptions.clone())?,
        )?;
        let budget = credit_budget::view(db, project)?;
        if epoch.is_none() && ceiling > 0 && budget["limit"].is_null() {
            return Err("설정에서 작품 크레딧 한도를 정하세요.".into());
        }
        ensure_unique(db, project, &remote, &node)?;
        Ok(scene)
    })?;
    let q = quote(p, &scene, &version, &remote, &node)?;
    if q.hash != expected || q.credits != ceiling {
        return Err("견적이 바뀌었습니다. 재확인 후 승인하세요.".into());
    }
    b.production_scope(Some(&p.id), project, |db, _| {
        ledger::check_draft(db, project, &version, &remote, &node, &q.scope)?;
        receipts::unused(db, project, &version, &remote, &node)
    })?;
    if let Some(key) = epoch {
        b.production_scope(Some(&p.id), project, |db, w| {
            w.policy.quote(db, project, key, &q.subject, ceiling)
        })?;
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
    let current = scoped_wallet(p).ok();
    b.production_scope(Some(&p.id),project,|db,w|{
        if let Some(key)=epoch{
            w.policy.account(current.as_ref().map(|c|c.0.as_str()))?;
            w.policy.quote(db,project,key,&q.subject,ceiling)?;
        }
        let details=&current.as_ref().ok_or("잔액을 확인하지 못해 중지했습니다.")?.1;
        if current.as_ref().is_none_or(|v|v.2!=q.scope){return Err(receipts::ACCOUNT.into())}
        if current.as_ref().is_none_or(|v|v.0!=q.session){return Err(ACCOUNT_CHANGED.into())}
        if w.profile.prefs.bins.get(OWNER) != p.prefs.bins.get(OWNER) {return Err(CHANGED.into())}
        if let Err(e)=balance(details,ceiling){
            if let Some(key)=epoch{w.policy.halt(key,"크레딧 잔액을 확인한 뒤 실행 방식을 다시 정하세요.")}
            return Err(e)
        }
        credit_budget::reserve_with(db,project,OWNER,&expected,&cap,|tx|{
            ensure_unique(tx,project,&remote,&node)?;
            ledger::check_draft(tx,project,&version,&remote,&node,&q.scope)?;
            receipts::unused(tx,project,&version,&remote,&node)?;
            let scene=target_version(tx,w,project,rev,&version,OWNER)?;
            if source(&version,&scene.shot)? != q.input { return Err(CHANGED.into()) }
            let check=scene.check(w,project,Operation::Inspect,exceptions)?;
            w.submission(tx,check,approved||epoch.is_some(),Some((OWNER,&expected,&cap)))?;
            storage::cas(tx,project,&key,&json!({"scope":q.scope,"state":"unknown","model":scene.shot["model"],"aspect":scene.shot["aspect"],"frames":draft::frames(&scene.shot)?,"created":now(),"remote":remote,"node":node,"version":version,"scene":scene.id,"image":!q.video,"request":expected,"submit":submit,"ceiling":ceiling,"input":q.input,"draftVersion":q.draft}),0)?;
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
        credit_budget::accepted(db, project, OWNER, &expected, &submit)?;
        receipts::accepted(db, project, &submit)
    })
    .map_err(|_| pending(&submit))?;
    Ok(json!({"submit":submit,"state":item["state"],"ceiling":ceiling}))
}
fn settled_amount(status: &Value, rows: &[&Value], submit: &str) -> Res<Option<u64>> {
    if status["operationRef"] != submit {
        return Err(BAD.into());
    }
    let success = |v: &Value| {
        v.as_str()
            .is_some_and(|s| receipts::state(&s.to_ascii_lowercase()) == "succeeded")
    };
    if !success(&status["state"]) || status["resources"].is_null() {
        return Ok(None);
    }
    let resources = items(&status["resources"])?;
    if rows.len() != 1
        || resources.len() != 1
        || !success(&resources[0]["state"])
        || rows[0]["submitId"] != submit
        || !rows[0]["resourceId"].is_string()
        || rows[0]["resourceId"] != resources[0]["resourceId"]
    {
        return Ok(None);
    }
    Ok(rows[0]["creditsAmount"].as_u64())
}
// Reconcile only correlated provider records. A failed, ambiguous or incomplete
// response does not release a hold and cannot replace a confirmed charge.
fn reconcile(
    data: &Value,
    status: &Value,
    resources: &[Value],
    video: impl FnOnce(&str) -> Res<Value>,
) -> Res<Value> {
    let submit = string(&data["submit"])?;
    let remote = string(&data["remote"])?;
    if status.get("projectId").is_some_and(|id| id != remote)
        || status.get("nodeId").is_some_and(|id| id != &data["node"])
    {
        return Err(BAD.into());
    }
    let rows: Vec<_> = resources
        .iter()
        .filter(|v| v["submitId"] == submit)
        .collect();
    let amount = settled_amount(status, &rows, submit)?;
    let mut next = data.clone();
    let raw = string(&status["state"])?.to_ascii_lowercase();
    next["state"] = json!(receipts::state(&raw));
    next["results"] = json!(rows.len());
    next["issue"] = Value::Null;
    let Some(n) = amount else {
        if !data["settled"].is_null() {
            return Err(CHANGED.into());
        }
        if next["state"] == "succeeded" {
            next["issue"] = json!(if rows.len() == 1 && !rows[0]["creditsAmount"].is_u64() {
                "cost_missing"
            } else {
                "ambiguous"
            });
        }
        return Ok(next);
    };
    let resource = string(&rows[0]["resourceId"])?;
    valid(remote, resource)?;
    if (!data["resource"].is_null() && data["resource"] != resource)
        || (!data["settled"].is_null() && data["settled"] != n)
        || [rows[0], &status["resources"][0]].iter().any(|r| {
            r.get("projectId").is_some_and(|id| id != remote)
                || r.get("nodeId").is_some_and(|id| id != &data["node"])
                || r.get("submitId").is_some_and(|id| id != submit)
        })
    {
        return Err(CHANGED.into());
    }
    if n > data["ceiling"].as_u64().ok_or(BAD)?
        || status["resources"][0]
            .get("creditsAmount")
            .is_some_and(|x| x != n)
    {
        next["issue"] = json!("cost_conflict");
        return Ok(next);
    }
    next["resource"] = json!(resource);
    next["settled"] = json!(n);
    if next["image"] == false {
        let response = video(resource);
        if let Ok(r) = &response {
            if r["resourceId"] != resource
                || r.get("projectId").is_some_and(|id| id != remote)
                || r.get("submitId").is_some_and(|id| id != submit)
                || r.get("nodeId").is_some_and(|id| id != &data["node"])
            {
                return Err(CHANGED.into());
            }
            if r.get("creditsAmount").is_some_and(|x| x != n) {
                next["settled"] = data["settled"].clone();
                next["issue"] = json!("cost_conflict");
                return Ok(next);
            }
        }
        match response.and_then(|r| receipts::spec(&r, resource, &next)) {
            Ok(spec) => next["video"] = spec,
            Err(_) => next["issue"] = json!("spec"),
        }
    }
    Ok(next)
}

fn persist(db: &mut Connection, project: &str, job: &Value, next: &Value) -> Res<()> {
    let data = &job["value"];
    let submit = string(&data["submit"])?;
    let request = string(&data["request"])?;
    let record = |db: &Connection| -> Res<()> {
        if data != next {
            storage::cas(
                db,
                project,
                &format!("dreamina/{submit}"),
                next,
                job["rev"].as_i64().ok_or(BAD)?,
            )?;
        }
        Ok(())
    };
    if let Some(n) = next["settled"].as_u64() {
        credit_budget::accepted(db, project, OWNER, request, submit)?;
        credit_budget::settle_with(db, project, OWNER, request, &n.to_string(), record)
    } else {
        record(db)
    }
}

pub fn recover(b: &Backend, p: &WorkspaceProfile, project: &str, submit: &str) -> Res<Value> {
    let job = b.production_scope(Some(&p.id), project, |db, _| {
        receipts::receipt(db, project, submit)
    })?;
    let data = &job["value"];
    let remote = string(&data["remote"])?;
    let node = string(&data["node"])?;
    receipts::check_account(p, data)?;
    if data["settled"].is_u64() && (data["image"] == true || data["video"].is_object()) {
        return Ok(receipts::report(data));
    }
    let status = call(p, &["operation", "status", submit, "--project-id", remote])?;
    if status["operationRef"] != submit {
        return Err(BAD.into());
    }
    let snapshot = show(p, remote, node)?;
    let resources = items(&snapshot["nodes"][0]["node"]["resources"])?;
    let next = reconcile(data, &status, resources, |resource| {
        call(p, &["resource", "get", resource, "--project-id", remote])
    })?;
    receipts::check_account(p, data)?;
    b.production_scope(Some(&p.id), project, |db, _| {
        persist(db, project, &job, &next)
    })?;
    Ok(receipts::report(&next))
}

// The public CLI supports downloads for successful image resources only.
// Never use resource URLs, a browser's cookies or an account's local cache.
fn downloaded(file: &Path, resource: &str, reply: &Value) -> Res<&'static str> {
    if reply["resourceId"] != resource || Path::new(string(&reply["path"])?) != file {
        return Err(BAD.into());
    }
    let mut f = knowledge::file(file)?;
    let size = f.metadata().map_err(msg)?.len();
    if !(32..=32 << 20).contains(&size)
        || reply["size"] != size
        || file_hash(file)? != reply["sha256"]
    {
        return Err(BAD.into());
    }
    let mut bytes = [0; 8];
    f.read_exact(&mut bytes).map_err(msg)?;
    if bytes == *b"\x89PNG\r\n\x1a\n" {
        Ok("png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Ok("jpg")
    } else {
        Err("받은 시트가 PNG 또는 JPEG가 아닙니다.".into())
    }
}
pub(super) fn collect(
    b: &Backend,
    app: &AppHandle,
    p: &WorkspaceProfile,
    project: &str,
    result: &Value,
    epoch: Option<&str>,
) -> Res<Value> {
    if result["settled"].is_null() || result["image"] != true {
        return Err("정산이 확인된 이미지 결과만 수령할 수 있습니다.".into());
    }
    let submit = string(&result["submit"])?;
    let resource = string(&result["resource"])?;
    let scope = Some(p.id.as_str());
    let verify = |w: &Workspace| -> Res<()> {
        if epoch.is_some_and(|key| !w.policy.same(key, project)) {
            return Err(CHANGED.into());
        }
        Ok(())
    };
    let job = b.production_scope(scope, project, |db, w| {
        verify(w)?;
        let job = receipts::receipt(db, project, submit)?;
        ledger::published(db, w, project, &job["value"])?;
        Ok(job)
    })?;
    let data = &job["value"];
    let remote = string(&data["remote"])?;
    let version = string(&data["version"])?;
    if data["image"] != true
        || data["submit"] != submit
        || data["resource"] != resource
        || data["settled"] != result["settled"]
    {
        return Err(BAD.into());
    }
    receipts::check_account(p, data)?;
    if !data["take"].is_null() {
        return b.production_scope(scope, project, |db, w| {
            ledger::verify_received(db, w, project, submit)
        });
    }
    valid(remote, resource)?;
    let base = format!("참조_Dreamina_{}", &ws::sha(submit.as_bytes())[..20]);
    let existing=b.production_scope(scope,project,|db,w|{
        let dir=asset_folder(p,w.project(project)?,"참조")?;
        for ext in ["png","jpg"]{
            let path=resolve(&dir,&format!("{base}.{ext}"))?;
            let rel=knowledge::path_text(path.strip_prefix(&p.assets_root).map_err(|_|DENIED)?);
            let prior:Option<String>=db.query_row("SELECT id FROM takes WHERE prompt_version_id=? AND adapter_kind='mcp_cli' AND file_rel_path=?",params![version,rel],|r|r.get(0)).optional().map_err(msg)?;
            if let Some(id)=prior{
                let take=takes::Take::get(db,w,project,&id)?;
                take.verify()?;
                return Ok(Some(json!({"id":id})))
            }
        }
        Ok(None)
    })?;
    if let Some(take) = existing {
        if data["take"].is_null() {
            b.production_scope(scope, project, |db, _| {
                receipts::link(db, project, &job, string(&take["id"])?, "official")
            })?;
        }
        return Ok(take);
    }
    let temp = tempfile::Builder::new()
        .prefix("ys-image-")
        .tempdir()
        .map_err(msg)?;
    let path = temp.path().canonicalize().map_err(msg)?.join("result");
    let response = call(
        p,
        &[
            "resource",
            "download",
            resource,
            "--project-id",
            remote,
            "--output",
            path.to_str().ok_or(BAD)?,
        ],
    )?;
    receipts::check_account(p, data)?;
    let ext = downloaded(&path, resource, &response)?;
    let info = media::inspect(app, &path, ext)?;
    if info.hash != response["sha256"] {
        return Err(BAD.into());
    }
    b.production_scope(scope, project, |db, w| {
        verify(w)?;
        let dir = asset_folder(p, w.project(project)?, "참조")?;
        let dest = resolve(&dir, &format!("{base}.{ext}"))?;
        let rel = knowledge::path_text(dest.strip_prefix(&p.assets_root).map_err(|_| DENIED)?);
        bridge::move_new(&path, &dest, &info.hash)?;
        let saved = (|| {
            w.count = asset_watcher::sync(db, &w.profile)?;
            asset_watcher::enrich(db, &w.profile, &rel)?;
            if draft::reference(db, &w.profile, &rel)?["hash"] != info.hash {
                return Err(STALE.into());
            }
            takes::register_with(db, w, project, version, &rel, &info, "mcp_cli", |tx, id| {
                receipts::link(tx, project, &job, id, "official")
            })
        })();
        if saved.is_err() {
            bridge::move_new(&dest, &path, &info.hash)?;
            w.count = asset_watcher::sync(db, &w.profile)?
        }
        saved
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn account_changes_and_insufficient_or_unknown_funds_stop_the_order() {
        let auth = json!({"profile":"work","loggedIn":true,"expiresAt":"expiry"});
        let a = json!({"userId":11,"credits":{"available":"3.5"}});
        let b = json!({"userId":12,"availableCredits":"4"});
        assert_ne!(identity(&auth, &a), identity(&auth, &b));
        assert!(identity(&auth, &json!({})).is_err());
        assert!(identity(&json!({"loggedIn":false}), &a).is_err());
        assert!(balance(&a, 4).is_err());
        assert!(balance(&a, 3).is_ok());
        assert!(balance(&b, 4).is_ok());
        assert!(balance(&json!({}), 1).is_err());
        assert!(balance(
            &json!({"availableCredits":"1","credits":{"available":"0.999999"}}),
            1
        )
        .is_err());
        assert!(balance(&json!({"availableCredits":"2e5"}), 1).is_err());
        assert!(balance(&b, u64::MAX).is_err());
    }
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
