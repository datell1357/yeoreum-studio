use super::*;
use takes::Take;
#[path = "review_continuity.rs"]
pub(super) mod continuity;
#[path = "review_range.rs"]
mod range;
use range::Bounds;
pub use range::Tail;
const NO_REVIEW: &str =
    "채택 근거와 잠금을 확인할 수 없습니다. 05 검수에서 다시 판정하고 잠그세요.";
const INVALID_PROOF: &str = "검수 자료가 변경됐습니다. 05 검수에서 다시 추출하세요.";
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
    #[serde(skip)]
    pub tail: Option<Tail>,
}
fn cache(id: &str) -> String {
    format!("proof/{id}")
}
fn metadata(db: &Connection, project: &str, id: &str) -> Res<Value> {
    Ok(storage::doc(db, project, &cache(id))?["value"].take())
}

struct Evidence {
    dir: PathBuf,
    meta: Value,
    hashes: Value,
    bounds: Bounds,
}

impl Evidence {
    fn load(root: &Path, meta: Value) -> Res<Self> {
        let folder = meta["folder"].as_str().ok_or(INVALID_PROOF)?;
        if !folder.starts_with(&format!("{}/", ws::SLOTS[4])) {
            return Err(INVALID_PROOF.into());
        }
        let dir = knowledge::root_dir(&resolve(root, folder)?)?;
        let bytes = read_blob(&resolve(&dir, "frames.json")?, 5 << 20)?;
        if ws::sha(&bytes) != meta["proof"] {
            return Err(INVALID_PROOF.into());
        }
        let hashes: Value = serde_json::from_slice(&bytes).map_err(msg)?;
        if hashes["id"] != meta["id"]
            || hashes["source"] != meta["hash"]
            || hashes["preview"] != meta["preview"]
            || hashes["version"] != meta["version"]
            || hashes["scan"] != meta["scan"]
        {
            return Err(INVALID_PROOF.into());
        }
        let bounds = Bounds::checked(&meta, &hashes)?;
        Ok(Self {
            dir,
            meta,
            hashes,
            bounds,
        })
    }

    fn matches(&self, t: &Take) -> Res<()> {
        let preview = &t.report["preview"];
        let meta = &self.meta;
        if meta["id"] != t.id
            || meta["version"] != t.version
            || meta["hash"] != t.hash
            || meta["blocking"] != t.report["blocking"]
            || (t.kind == "video"
                && ((self.bounds.common == 0) != preview.is_null()
                    || meta["preview"] != preview["digest"]
                    || (!preview.is_null()
                        && (preview["scene"] != t.scene
                            || preview["frames"] != meta["left"]
                            || preview["fps"] != 24))))
            || (t.kind == "image" && (meta["left"] != 0 || meta["right"] != 1))
        {
            return Err(INVALID_PROOF.into());
        }
        Ok(())
    }

    fn verify_frames(&self) -> Res<()> {
        for track in ["a", "b", "s"] {
            for (i, v) in items(&self.hashes[track])?.iter().enumerate() {
                if file_hash(&resolve(&self.dir, &format!("{track}{i:05}.png"))?)? != *v {
                    return Err(INVALID_PROOF.into());
                }
            }
        }
        Ok(())
    }

    fn cached(db: &Connection, root: &Path, project: &str, t: &Take, meta: Value) -> Res<Value> {
        if meta["scan"].is_null() {
            return Err(INVALID_PROOF.into());
        }
        let mut evidence = Self::load(root, meta)?;
        evidence.matches(t)?;
        if t.locked {
            evidence.approval(db, root, project, t)?;
        } else if t.status == "passed" && evidence.approval(db, root, project, t).is_err() {
            // Return a hint to the inspector without modifying the stored proof.
            evidence.meta["needsReview"] = json!(true);
        }
        Ok(evidence.meta)
    }

    // The last human verdict is authoritative, including for a pre-0.5 lock.
    // The mutable proof cache alone cannot grant access to any frames.
    fn approval(&self, db: &Connection, root: &Path, project: &str, t: &Take) -> Res<(u32, Value)> {
        self.matches(t)?;
        if t.status != "passed" {
            return Err(NO_REVIEW.into());
        }
        let (review_id, raw, hash, scores, at): (i64, String, String, String, Option<i64>) = db
            .query_row(
                "SELECT a.id,a.payload_json,a.artifact_sha256,t.qa_scores_json,t.locked_at
              FROM audit_events a JOIN takes t ON t.id=a.target_id
              JOIN scenes s ON s.id=t.scene_id JOIN blocks b ON b.id=s.block_id
              WHERE a.project_id=? AND b.project_id=a.project_id AND a.target_id=?
                AND a.actor='human' AND a.event_type='take_reviewed'
                AND t.scene_id=? AND t.media_kind=? AND t.prompt_version_id=? AND t.file_sha256=? AND t.qa_status='passed'
                AND t.is_locked=? AND (t.is_locked=0 OR t.locked_sha256=t.file_sha256)
              ORDER BY a.id DESC LIMIT 1",
                params![project, t.id, t.scene, t.kind, t.version, t.hash, t.locked],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|_| NO_REVIEW)?;
        let audit: Value = serde_json::from_str(&raw).map_err(msg)?;
        let scores: Value = serde_json::from_str(&scores).map_err(msg)?;
        if audit["scores"] != scores
            || audit["status"] != "passed"
            || scores["proof"] != self.meta["proof"]
        {
            return Err(NO_REVIEW.into());
        }
        let file = string(&audit["file"])?;
        if !file.starts_with(&format!("{}/", string(&self.meta["folder"])?)) {
            return Err(INVALID_PROOF.into());
        }
        let bytes = read_blob(&resolve(root, file)?, 8 << 20)?;
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID_PROOF)?;
        if ws::sha(&bytes) != hash
            || body["take"] != t.id
            || body["version"] != t.version
            || body["digest"] != t.hash
            || body["frames"] != self.meta
            || body["review"]["proof"] != self.meta["proof"]
            || body["review"]["status"] != "passed"
            || body.get("range") != scores.get("range")
            || !body["review"]["scores"].is_object()
        {
            return Err(
                "채택 당시 판정 파일과 검수 근거가 다릅니다. 05 검수에서 다시 판정하세요.".into(),
            );
        }
        let mut expected = body["review"]["scores"].clone();
        expected["proof"] = body["review"]["proof"].clone();
        expected["at"] = body["at"].clone();
        if let Some(range) = body.get("range") {
            expected["range"] = range.clone();
        }
        if expected != scores {
            return Err(INVALID_PROOF.into());
        }
        let end = if t.kind == "image" {
            if scores.get("range").is_some() {
                return Err(INVALID_PROOF.into());
            }
            1
        } else {
            self.bounds
                .approved_end(&self.meta, &self.hashes, scores.get("range"))?
        };
        if t.kind == "video" && end > self.bounds.common {
            let last = resolve(&self.dir, &format!("b{:05}.png", end - 1))?;
            if ws::sha(&read_blob(&last, 2 << 20)?) != scores["range"]["last"]["hash"] {
                return Err(INVALID_PROOF.into());
            }
        }
        let approval = json!({"review_id":review_id, "digest":hash, "version":t.version, "hash":t.hash,
            "proof":scores["proof"],"range":scores["range"],"allowed_end":end});
        if t.locked {
            let (id, raw, artifact): (i64, String, String) = db.query_row(
                "SELECT id,payload_json,artifact_sha256 FROM audit_events WHERE project_id=?
                AND target_id=? AND actor='human' AND event_type='take_locked' ORDER BY id DESC LIMIT 1",
                params![project,t.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            ).map_err(|_| NO_REVIEW)?;
            let lock: Value = serde_json::from_str(&raw).map_err(msg)?;
            let legacy = lock.get("approval").is_none() && scores.get("range").is_none();
            if id <= review_id
                || artifact != t.hash
                || lock["unlock"] != false
                || lock["at"] != at.ok_or(NO_REVIEW)?
                || lock["code"] != t.code
                || (!legacy && lock["approval"] != approval)
            {
                return Err(NO_REVIEW.into());
            }
        }
        Ok((end, approval))
    }
}

fn checked_proof(
    db: &Connection,
    w: &Workspace,
    project: &str,
    t: &Take,
    proof: Option<&str>,
) -> Res<Evidence> {
    let meta = metadata(db, project, &t.id)?;
    if meta.is_null() || proof.is_some_and(|p| p != meta["proof"]) {
        return Err(INVALID_PROOF.into());
    }
    t.source(db, w, project)?;
    let evidence = Evidence::load(&w.locate(db, Some(project))?, meta)?;
    evidence.matches(t)?;
    evidence.verify_frames()?;
    Ok(evidence)
}

// Changes are annotations on the result strip. They never grant edit or tail access.
pub(super) fn change_strip(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
    proof: &str,
) -> Res<(PathBuf, Vec<String>)> {
    let take = Take::get(db, w, project, id)?;
    let meta = metadata(db, project, id)?;
    if take.kind != "video" || meta["proof"] != proof || !digest(proof) {
        return Err(INVALID_PROOF.into());
    }
    take.source(db, w, project)?;
    let mut evidence = Evidence::load(&w.locate(db, Some(project))?, meta)?;
    evidence.matches(&take)?;
    let strip = serde_json::from_value(evidence.hashes["s"].take()).map_err(msg)?;
    Ok((evidence.dir, strip))
}

#[cfg(feature = "app-qa")]
pub(super) fn validate_proof(
    db: &Connection,
    w: &Workspace,
    project: &str,
    t: &Take,
    proof: Option<&str>,
) -> Res<Value> {
    Ok(checked_proof(db, w, project, t, proof)?.meta)
}

pub(super) fn validate_record(db: &Connection, w: &Workspace, project: &str, t: &Take) -> Res<()> {
    let evidence = checked_proof(db, w, project, t, None)?;
    evidence.approval(db, &w.locate(db, Some(project))?, project, t)?;
    Ok(())
}

pub(super) fn lock_approval(
    db: &Connection,
    w: &Workspace,
    project: &str,
    t: &Take,
    expected: Option<&str>,
) -> Res<Value> {
    let evidence = checked_proof(db, w, project, t, None)?;
    let (_, approval) = evidence.approval(db, &w.locate(db, Some(project))?, project, t)?;
    if t.kind == "video" && evidence.bounds.right > evidence.bounds.common && expected.is_none() {
        return Err(if evidence.bounds.common == 0 {
            NO_REVIEW
        } else {
            range::NO_CHOICE
        }
        .into());
    }
    if expected.is_some_and(|id| approval["range"]["id"] != id) {
        return Err(CHANGED.into());
    }
    Ok(approval)
}

// source() verifies the original itself. Keep catalog and frame reads bounded
// here; lock and final output additionally rehash every frame via checked_proof.
pub(super) fn allowed_end(
    db: &Connection,
    project: &str,
    take: &takes::Take,
    right: u32,
) -> Res<u32> {
    if !take.locked || take.kind != "video" || take.status != "passed" {
        return Err(NO_REVIEW.into());
    }
    let (root, rel): (String, String) = db
        .query_row(
            "SELECT p.work_dir,t.file_rel_path FROM projects p JOIN blocks b ON b.project_id=p.id
          JOIN scenes s ON s.block_id=b.id JOIN takes t ON t.scene_id=s.id WHERE p.id=? AND t.id=?",
            params![project, take.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| NO_REVIEW)?;
    let root = knowledge::root_dir(Path::new(&root))?;
    if resolve(&root, &rel)? != take.path {
        return Err(CHANGED.into());
    }
    let evidence = Evidence::load(&root, metadata(db, project, &take.id)?)?;
    if evidence.bounds.right != right {
        return Err(INVALID_PROOF.into());
    }
    Ok(evidence.approval(db, &root, project, take)?.0)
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
                let root = w.locate(db, Some(project))?;
                let old = storage::doc(db, project, &cache(id))?;
                let ready = if refresh {
                    None
                } else {
                    Evidence::cached(db, &root, project, &t, old["value"].clone()).ok()
                };
                if t.locked && ready.is_none() {
                    return Err("잠긴 검수 자료를 교체할 수 없습니다. 원본을 복구하거나 잠금을 해제한 뒤 다시 추출하세요.".into());
                }
                let slot = folder(&root, ws::SLOTS[4])?;
                Ok((t, preview, slot, old, ready))
            })?;
        if let Some(meta) = ready {
            return Ok(meta);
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
        Bounds::checked(&meta, &hashes)?;
        let bytes = serde_json::to_vec(&hashes).map_err(msg)?;
        meta["proof"] = json!(ws::sha(&bytes));
        write_new(&dir.join("frames.json"), &bytes)?;
        self.production_scope(Some(profile), project, |db, w| {
            if slot != folder(&w.locate(db, Some(project))?, ws::SLOTS[4])?
                || tmp.path().is_symlink()
            {
                return Err(CHANGED.into());
            }
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(msg)?;
            let current = Take::get(&tx, w, project, id)?;
            let same = current.source(&tx, w, project)?;
            if current.locked
                || current.hash != take.hash
                || same != preview
                || current.version != take.version
            {
                return Err(CHANGED.into());
            }
            let target = resolve(&slot, &name)?;
            if target.exists() {
                return Err(CHANGED.into());
            }
            storage::cas(
                &tx,
                project,
                &cache(id),
                &meta,
                old["rev"].as_i64().ok_or(CHANGED)?,
            )?;
            fs::rename(dir, &target).map_err(msg)?;
            tx.commit().map_err(msg)?;
            // This UI hint is not part of the immutable proof or the stored document.
            if current.status == "passed" {
                meta["needsReview"] = json!(true);
            }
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
    if !take.locked || take.kind != "video" {
        return Err(NO_REVIEW.into());
    }
    let root = w.locate(db, Some(project))?;
    let evidence = Evidence::load(&root, metadata(db, project, id)?)?;
    let (end, _) = evidence.approval(db, &root, project, &take)?;
    if index >= end as usize {
        return Err(range::NO_CHOICE.into());
    }
    media::image(
        &evidence.dir,
        if strip { "s" } else { "b" },
        index,
        &evidence.hashes,
    )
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
    let evidence = Evidence::load(&w.locate(db, Some(project))?, meta)?;
    let last = evidence.bounds.last_request(&frames, strip);
    let mut list = vec![];
    for i in frames {
        if i >= evidence.bounds.right as usize {
            return Err(INVALID.into());
        }
        let image = |track| media::image(&evidence.dir, track, i, &evidence.hashes);
        let left = if strip || i >= evidence.bounds.common as usize {
            Value::Null
        } else {
            image("a")?
        };
        let mut pair = json!({"index":i,"left":left,"right":image(if strip{"s"}else{"b"})?});
        if last {
            let t = Take::get(db, w, project, id)?;
            evidence.matches(&t)?;
            t.verify()?;
            if t.kind == "video" && !t.locked {
                pair["endReceipt"] = json!(range::issue(db, project, &evidence.meta)?);
            }
        }
        list.push(pair);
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
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let evidence = checked_proof(&tx, w, project, t, Some(&v.proof))?;
    let meta = &evidence.meta;
    let count = evidence.bounds.right;
    if s.notes
        .iter()
        .any(|n| n.frame >= count || n.text.trim().is_empty() || n.text.chars().count() > 300)
    {
        return Err("메모 시각과 내용을 확인하세요.".into());
    }
    let animated = w.project(project)?.genre.contains("애니메이션");
    if v.status == "passed" && (animated || s.animation.is_some()) && s.animation != Some([true; 5])
    {
        return Err("애니메이션의 다섯 가지 검수 항목을 확인하세요.".into());
    }
    let mut scores = json!(s);
    scores["proof"] = json!(v.proof);
    scores["at"] = json!(now());
    let mut body = json!({"take":t.id,"version":t.version,"digest":t.hash,"frames":meta,"review":v,"at":scores["at"]});
    if t.kind == "video" && v.status == "passed" {
        let range =
            evidence
                .bounds
                .decide(&tx, project, meta, &evidence.hashes, v.tail.as_ref())?;
        scores["range"] = range.clone();
        body["range"] = range;
    } else if v.tail.is_some() {
        return Err(INVALID.into());
    }
    let data = serde_json::to_vec_pretty(&body).map_err(msg)?;
    knowledge::ensure_safe(&String::from_utf8_lossy(&data))?;
    let name = format!("판정_{}_{}.json", now(), &uid()[..8]);
    let changed=tx.execute("UPDATE takes SET qa_status=?,qa_scores_json=?,failure_category=?,refund_note=? WHERE id=? AND file_sha256=? AND is_locked=0 AND prompt_version_id=?",params![v.status,scores.to_string(),v.failure,v.refund,t.id,t.hash,t.version]).map_err(msg)?;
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
    write_new(&resolve(&evidence.dir, &name)?, &data)?;
    tx.commit().map_err(msg)
}
