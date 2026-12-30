use super::*;
use takes::Take;
const INVALID_PROOF: &str = "검수 자료가 변경됐습니다. 다시 추출하세요.";
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Note {
    pub frame: u32,
    pub text: String,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Scores {
    pub consistency: u8,
    pub reality_coherence: u8,
    pub controllability: u8,
    pub notes: Vec<Note>,
    pub comment: String,
    #[serde(default)]
    pub animation: Option<[bool; 5]>,
}
#[derive(serde::Serialize)]
pub(super) struct Verdict {
    pub proof: String,
    pub status: String,
    pub scores: Scores,
    pub failure: Option<String>,
    pub refund: Option<String>,
}
fn cache(id: &str) -> String {
    format!("proof/{id}")
}
fn directory(db: &Connection, w: &Workspace, project: &str, meta: &Value) -> Res<PathBuf> {
    let root = w.locate(db, Some(project))?;
    let dir = resolve(&root, string(&meta["folder"])?)?;
    knowledge::root_dir(&dir)
}
fn metadata(db: &Connection, project: &str, id: &str) -> Res<Value> {
    Ok(storage::doc(db, project, &cache(id))?["value"].clone())
}
fn manifest(dir: &Path, meta: &Value) -> Res<Value> {
    let bytes = read_blob(&resolve(dir, "frames.json")?, 5 << 20)?;
    if ws::sha(&bytes) != meta["proof"] {
        return Err(INVALID_PROOF.into());
    }
    let m: Value = serde_json::from_slice(&bytes).map_err(msg)?;
    if m["id"] != meta["id"]
        || m["source"] != meta["hash"]
        || m["preview"] != meta["preview"]
        || m["version"] != meta["version"]
        || m["scan"] != meta["scan"]
    {
        return Err(INVALID_PROOF.into());
    }
    Ok(m)
}
pub(super) fn validate_proof(
    db: &Connection,
    w: &Workspace,
    project: &str,
    t: &Take,
    proof: Option<&str>,
) -> Res<Value> {
    let meta = metadata(db, project, &t.id)?;
    if meta.is_null() || meta["hash"] != t.hash || proof.is_some_and(|p| p != meta["proof"]) {
        return Err(INVALID_PROOF.into());
    }
    let preview = t.source(db, w, project)?;
    if meta["preview"] != json!(preview.map(|p| p.1)) {
        return Err(INVALID_PROOF.into());
    }
    let dir = directory(db, w, project, &meta)?;
    let hashes = manifest(&dir, &meta)?;
    for track in ["a", "b", "s"] {
        for (i, v) in items(&hashes[track])?.iter().enumerate() {
            if file_hash(&resolve(&dir, &format!("{track}{i:05}.png"))?)? != *v {
                return Err(INVALID_PROOF.into());
            }
        }
    }
    Ok(meta)
}
pub(super) fn validate_record(db: &Connection, w: &Workspace, project: &str, t: &Take) -> Res<()> {
    let (audit,hash,scores):(String,String,String)=db.query_row(
        "SELECT a.payload_json,a.artifact_sha256,t.qa_scores_json FROM audit_events a JOIN takes t ON t.id=a.target_id WHERE a.project_id=? AND a.target_id=? AND a.actor='human' AND a.event_type='take_reviewed' ORDER BY a.id DESC LIMIT 1",
        params![project,t.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|INVALID_PROOF)?;
    let audit: Value = serde_json::from_str(&audit).map_err(msg)?;
    let scores: Value = serde_json::from_str(&scores).map_err(msg)?;
    if audit["scores"] != scores || audit["status"] != "passed" {
        return Err(INVALID_PROOF.into());
    }
    let proof = string(&scores["proof"])?;
    let file = resolve(&w.locate(db, Some(project))?, string(&audit["file"])?)?;
    let bytes = read_blob(&file, 8 << 20)?;
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID_PROOF)?;
    if ws::sha(&bytes) != hash
        || body["take"] != t.id
        || body["version"] != t.version
        || body["digest"] != t.hash
        || body["review"]["proof"] != proof
        || body["review"]["status"] != "passed"
    {
        return Err("채택 당시 판정 파일이 변경됐습니다. 원본을 확인하세요.".into());
    }
    validate_proof(db, w, project, t, Some(proof))?;
    Ok(())
}
impl Backend {
    pub(super) fn prepare_review(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        id: &str,
        refresh: bool,
    ) -> Res<Value> {
        let _guard = self
            .producer
            .try_lock()
            .map_err(|_| "진행 중인 추출 또는 생성 작업을 기다리세요.")?;
        self.extract_review(app, profile, project, id, refresh)
    }
    // Called by the player and the serial production queue under the same producer lock.
    pub(super) fn extract_review(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        id: &str,
        refresh: bool,
    ) -> Res<Value> {
        let (take, preview, slot, old, ready) =
            self.production_scope(Some(profile), project, |db, w| {
                let t = Take::get(db, w, project, id)?;
                let preview = t.source(db, w, project)?;
                let slot = folder(&w.locate(db, Some(project))?, ws::SLOTS[4])?;
                let old = storage::doc(db, project, &cache(id))?;
                let meta = &old["value"];
                let ready = !refresh
                    && !meta["scan"].is_null()
                    && meta["hash"] == t.hash
                    && meta["preview"] == json!(preview.as_ref().map(|p| &p.1))
                    && directory(db, w, project, meta)
                        .and_then(|dir| manifest(&dir, meta))
                        .is_ok();
                Ok((t, preview, slot, old, ready))
            })?;
        if ready {
            return Ok(old["value"].clone());
        }
        let tmp = tempfile::Builder::new()
            .prefix(".review-")
            .tempdir_in(&slot)
            .map_err(msg)?;
        let dir = tmp.path();
        let video = take.kind == "video";
        let b = media::extract(app, dir, &take.path, video, "b", 14400)?;
        let s = media::extract(app, dir, &take.path, video, "s", b.len() as u32)?;
        let a = match &preview {
            Some((path, _)) => media::extract(app, dir, path, true, "a", 14400)?,
            None => vec![],
        };
        if b.len() != s.len() {
            return Err(INVALID_PROOF.into());
        }
        let count = if a.is_empty() {
            b.len()
        } else {
            a.len().min(b.len())
        };
        let name = format!("검수_{}_{}_{}", take.code, &id[..8], &uid()[..8]);
        let mut meta = json!({"folder":format!("{}/{name}",ws::SLOTS[4]),"id":id,"version":take.version,"hash":take.hash,"preview":preview.as_ref().map(|p|&p.1),"fps":24,"count":count,"left":a.len(),"right":b.len(),"blocking":take.report["blocking"]});
        meta["scan"] = review_scan::inspect(dir, a.len(), &s, video)?;
        let hashes = json!({"scan":meta["scan"],"a":a,"b":b,"s":s,"fps":24,"id":id,"version":take.version,"source":take.hash,"preview":meta["preview"]});
        let bytes = serde_json::to_vec(&hashes).map_err(msg)?;
        meta["proof"] = json!(ws::sha(&bytes));
        write_new(&dir.join("frames.json"), &bytes)?;
        self.production_scope(Some(profile), project, |db, w| {
            if slot != folder(&w.locate(db, Some(project))?, ws::SLOTS[4])?
                || tmp.path().is_symlink()
            {
                return Err(CHANGED.into());
            }
            let current = Take::get(db, w, project, id)?;
            let same = current.source(db, w, project)?;
            if current.hash != take.hash || same != preview || current.version != take.version {
                return Err(CHANGED.into());
            }
            let target = resolve(&slot, &name)?;
            if target.exists() {
                return Err(CHANGED.into());
            }
            let tx = db.transaction().map_err(msg)?;
            storage::cas(
                &tx,
                project,
                &cache(id),
                &meta,
                old["rev"].as_i64().ok_or(CHANGED)?,
            )?;
            fs::rename(dir, &target).map_err(msg)?;
            tx.commit().map_err(msg)?;
            Ok(meta)
        })
    }
}
pub(super) fn cut_frame(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
    index: usize,
    strip: bool,
) -> Res<Value> {
    let take = Take::get(db, w, project, id)?;
    let meta = metadata(db, project, id)?;
    if !take.locked
        || take.status != "passed"
        || take.kind != "video"
        || meta["id"] != id
        || meta["hash"] != take.hash
    {
        return Err(INVALID_PROOF.into());
    }
    let dir = directory(db, w, project, &meta)?;
    let hashes = manifest(&dir, &meta)?;
    media::image(&dir, if strip { "s" } else { "b" }, index, &hashes)
}
pub(super) fn images(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
    proof: &str,
    frames: Vec<usize>,
    strip: bool,
) -> Res<Value> {
    if frames.is_empty() || frames.len() > if strip { 48 } else { 5 } {
        return Err(DENIED.into());
    }
    let meta = metadata(db, project, id)?;
    if meta["proof"] != proof || meta["id"] != id {
        return Err(CHANGED.into());
    }
    let dir = directory(db, w, project, &meta)?;
    let hashes = manifest(&dir, &meta)?;
    let mut list = vec![];
    for i in frames {
        if i >= meta["count"].as_u64().ok_or(CHANGED)? as usize {
            return Err(INVALID.into());
        }
        let image = |track| media::image(&dir, track, i, &hashes);
        let left = if strip || meta["left"] == 0 {
            Value::Null
        } else {
            image("a")?
        };
        list.push(json!({"index":i,"left":left,"right":image(if strip{"s"}else{"b"})?}))
    }
    Ok(Value::Array(list))
}
pub(super) fn record(
    db: &mut Connection,
    w: &Workspace,
    project: &str,
    t: &Take,
    v: Verdict,
) -> Res<()> {
    let s = &v.scores;
    if !matches!(v.status.as_str(), "passed" | "rejected" | "needs_edit")
        || ![s.consistency, s.reality_coherence, s.controllability]
            .into_iter()
            .all(|x| (1..=5).contains(&x))
        || s.notes.len() > 120
        || s.comment.chars().count() > 500
        || v.refund.as_ref().is_some_and(|x| x.chars().count() > 300)
        || !matches!(
            v.failure.as_deref(),
            None | Some("censorship" | "copyright" | "duration" | "quota" | "network" | "other")
        )
    {
        return Err("세 가지 점수와 검수 내용을 확인하세요.".into());
    }
    if v.status != "passed" && s.notes.is_empty() {
        return Err("수정하거나 기각할 시각에 메모를 남기세요.".into());
    }
    let meta = validate_proof(db, w, project, t, Some(&v.proof))?;
    let count = meta["count"].as_u64().ok_or(INVALID_PROOF)?;
    if s.notes.iter().any(|n| {
        n.frame as u64 >= count || n.text.trim().is_empty() || n.text.chars().count() > 300
    }) {
        return Err("메모 시각과 내용을 확인하세요.".into());
    }
    if v.status == "passed" && t.kind == "video" && meta["left"] == 0 {
        return Err("채택하려면 촬영본이 연결된 발행판이 필요합니다.".into());
    }
    let animated = w.project(project)?.genre.contains("애니메이션");
    if v.status == "passed" && (animated || s.animation.is_some()) && s.animation != Some([true; 5])
    {
        return Err("애니메이션의 다섯 가지 검수 항목을 확인하세요.".into());
    }
    let mut scores = json!(s);
    scores["proof"] = json!(v.proof);
    scores["at"] = json!(now());
    let body = json!({"take":t.id,"version":t.version,"digest":t.hash,"frames":meta,"review":v,"at":scores["at"]});
    let data = serde_json::to_vec_pretty(&body).map_err(msg)?;
    knowledge::ensure_safe(&String::from_utf8_lossy(&data))?;
    let name = format!("판정_{}_{}.json", now(), &uid()[..8]);
    let dir = directory(db, w, project, &meta)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let changed=tx.execute("UPDATE takes SET qa_status=?,qa_scores_json=?,failure_category=?,refund_note=? WHERE id=? AND file_sha256=? AND is_locked=0",params![v.status,scores.to_string(),v.failure,v.refund,t.id,t.hash]).map_err(msg)?;
    if changed != 1 {
        return Err(CHANGED.into());
    }
    feedback::propose(&tx, project, t, &v)?;
    storage::audit(
        &tx,
        project,
        "take_reviewed",
        &t.id,
        &format!("{} · 프레임 검수", t.code),
        &json!({"status":v.status,"scores":scores,"file":format!("{}/{}",string(&meta["folder"])?,name)}),
        Some(&ws::sha(&data)),
    )?;
    write_new(&resolve(&dir, &name)?, &data)?;
    tx.commit().map_err(msg)
}
