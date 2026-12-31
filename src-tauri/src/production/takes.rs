//! A take is always resolved through the selected project's signed prompt version.
use super::*;
#[cfg(test)]
#[path = "review_tests.rs"]
mod review_tests;
const CHANGED_FILE: &str = "테이크 파일이 변경됐습니다. 원본을 확인하세요.";
const LOCKED: &str = "확정 테이크입니다. 잠금을 직접 해제하거나 새 판을 만드세요.";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Files,
    Import {
        version: String,
        file: String,
        approved: bool,
    },
    Basis {
        version: String,
    },
    Inspect {
        id: String,
        #[serde(default)]
        refresh: bool,
    },
    Images {
        id: String,
        proof: String,
        frames: Vec<usize>,
        strip: bool,
    },
    Record {
        id: String,
        proof: String,
        scores: review::Scores,
        status: String,
        failure: Option<String>,
        refund: Option<String>,
        tail: Option<review::Tail>,
    },
    Lock(LockChange),
    Queue,
    Decide {
        changes: Vec<feedback::Decision>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LockChange {
    id: String,
    locked: bool,
    hash: String,
    approved: bool,
    review: Option<String>,
}

pub(super) struct Take {
    pub id: String,
    pub scene: String,
    pub version: String,
    pub code: String,
    pub kind: String,
    pub path: PathBuf,
    pub hash: String,
    pub status: String,
    pub locked: bool,
    pub tier: String,
    pub refs: Value,
    pub report: Value,
}

pub(super) fn report(db: &Connection, project: &str, version: &str) -> Res<Value> {
    let raw:String=db.query_row("SELECT v.preflight_report_json FROM prompt_versions v JOIN scenes s ON v.scene_id=s.id JOIN blocks b ON b.id=s.block_id WHERE b.project_id=? AND v.id=?",params![project,version],|r|r.get(0)).map_err(|_|CHANGED)?;
    serde_json::from_str(&raw).map_err(msg)
}
impl Take {
    pub fn get(db: &Connection, w: &Workspace, project: &str, id: &str) -> Res<Self> {
        let mut q=db.prepare("SELECT t.scene_id,t.prompt_version_id,t.take_code,t.media_kind,t.file_rel_path,t.file_sha256,t.qa_status,t.is_locked,t.resolution_tier,v.ref_snapshot_json,v.preflight_report_json FROM takes t JOIN prompt_versions v ON v.id=t.prompt_version_id AND v.scene_id=t.scene_id JOIN scenes s ON t.scene_id=s.id JOIN blocks b ON b.id=s.block_id WHERE b.project_id=? AND t.id=?").map_err(msg)?;
        let mut rows = q.query(params![project, id]).map_err(msg)?;
        let r = rows
            .next()
            .map_err(msg)?
            .ok_or("이 작품의 테이크를 선택하세요.")?;
        let s = |i| r.get::<_, String>(i).map_err(msg);
        let kind = s(3)?;
        let rel = s(4)?;
        let path = match kind.as_str() {
            "image" => resolve(&w.profile.assets_root, &rel)?,
            "video" if rel.starts_with(&format!("{}/", ws::SLOTS[2])) => {
                resolve(&w.locate(db, Some(project))?, &rel)?
            }
            _ => return Err(DENIED.into()),
        };
        Ok(Self {
            id: id.to_owned(),
            scene: s(0)?,
            version: s(1)?,
            code: s(2)?,
            kind,
            path,
            hash: s(5)?,
            status: s(6)?,
            locked: r.get(7).map_err(msg)?,
            tier: s(8)?,
            refs: serde_json::from_str(&s(9)?).map_err(msg)?,
            report: serde_json::from_str(&s(10)?).map_err(msg)?,
        })
    }
    pub fn verify(&self) -> Res<()> {
        if file_hash(&self.path)? != self.hash {
            return Err(CHANGED_FILE.into());
        }
        Ok(())
    }
    pub fn source(
        &self,
        db: &Connection,
        w: &Workspace,
        project: &str,
    ) -> Res<Option<(PathBuf, String)>> {
        self.verify()?;
        let snapshot = versions::snapshot(db, w, project, &self.version)?;
        if snapshot["id"] != self.scene || snapshot["refs"] != self.refs {
            return Err(CHANGED.into());
        }
        draft::approved(db, &w.profile, &json!({"refs":self.refs}))?;
        let preview = &self.report["preview"];
        if self.kind == "image" || preview.is_null() {
            return Ok(None);
        }
        let rel = string(&preview["file"])?;
        if !rel.starts_with(&format!("{}/", ws::SLOTS[2])) {
            return Err(DENIED.into());
        }
        let path = resolve(&w.locate(db, Some(project))?, rel)?;
        let hash = string(&preview["digest"])?;
        if preview["scene"] != self.scene || file_hash(&path)? != hash {
            return Err("발행 당시 프리비즈가 변경됐습니다.".into());
        }
        Ok(Some((path, hash.into())))
    }
}
pub(super) fn lineage(
    db: &Connection,
    w: &Workspace,
    project: &str,
    scene: &str,
    receipt: &Value,
) -> Res<(&'static str, Option<Take>)> {
    let b = &receipt["branch"];
    if b.is_null() {
        return Ok(("fresh_root", None));
    }
    let t = Take::get(db, w, project, string(&b["take"])?)?;
    if t.scene != scene || b["hash"] != t.hash {
        return Err(CHANGED.into());
    }
    let kind = match b["kind"].as_str() {
        Some("fresh_root") => return Ok(("fresh_root", None)),
        Some("incremental_edit") => "incremental_edit",
        Some("upscale_promote") if t.tier == "draft_480p" && t.status == "passed" && t.locked => {
            let model: String = db
                .query_row(
                    "SELECT target_model FROM prompt_versions WHERE id=?",
                    [&t.version],
                    |r| r.get(0),
                )
                .map_err(msg)?;
            if draft::is_seedance(&model) {
                return Err("이 모델은 480p 초안만 지원합니다.".into());
            }
            "upscale_promote"
        }
        _ => return Err("승격은 채택하고 잠근 480p 초안에서 시작하세요.".into()),
    };
    t.verify()?;
    Ok((kind, Some(t)))
}
fn lock(db: &mut Connection, w: &Workspace, project: &str, change: &LockChange) -> Res<()> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let t = Take::get(&tx, w, project, &change.id)?;
    let locked = change.locked;
    let hash = change.hash.as_str();
    if !change.approved || t.locked == locked || t.hash != hash {
        return Err("해당 테이크와 잠금 변경을 직접 확인하세요.".into());
    }
    if locked && t.status != "passed" {
        return Err("검수에서 채택한 테이크만 확정할 수 있습니다.".into());
    }
    let mut receipt = json!({"unlock":!locked,"code":t.code});
    let at = if locked {
        receipt["approval"] = review::lock_approval(&tx, w, project, &t, change.review.as_deref())?;
        now()
    } else {
        t.verify()?;
        tx.query_row(
            "SELECT locked_at FROM takes WHERE id=? AND is_locked=1 AND locked_sha256=?",
            params![t.id, hash],
            |r| r.get::<_, i64>(0),
        )
        .map_err(msg)?
    };
    receipt["at"] = json!(at);
    storage::audit(
        &tx,
        project,
        "take_locked",
        &t.id,
        if locked {
            "확정본 잠금"
        } else {
            "확정본 잠금 해제"
        },
        &receipt,
        Some(&t.hash),
    )?;
    let n=tx.execute("UPDATE takes SET is_locked=?,locked_sha256=?,locked_at=? WHERE id=? AND is_locked=? AND file_sha256=? AND qa_status=?",params![locked,locked.then_some(hash),locked.then_some(at),t.id,!locked,hash,t.status]).map_err(msg)?;
    if n != 1 {
        return Err(CHANGED.into());
    }
    tx.commit().map_err(msg)
}

// Only app-qa's isolated order fixture uses this, never a real workspace.
#[cfg(feature = "app-qa")]
pub(crate) fn integrity(db: &mut Connection, w: &Workspace, project: &str, id: &str) -> Res<Value> {
    if !crate::qa::local_orders() {
        return Err(DENIED.into());
    }
    let t = Take::get(db, w, project, id)?;
    if t.locked || t.kind != "image" || t.status != "passed" {
        return Err(DENIED.into());
    }
    let root = crate::qa::folder()
        .map_err(msg)?
        .canonicalize()
        .map_err(msg)?;
    let work = w.locate(db, Some(project))?;
    let meta = review::validate_proof(db, w, project, &t, None)?;
    let proof = resolve(&work, string(&meta["folder"])?)?;
    let record:String=db.query_row("SELECT json_extract(payload_json,'$.file') FROM audit_events WHERE event_type='take_reviewed' AND target_id=? ORDER BY id DESC LIMIT 1",[id],|r|r.get(0)).map_err(msg)?;
    let mut rejected = vec![];
    let change = LockChange {
        id: t.id.clone(),
        locked: true,
        hash: t.hash.clone(),
        approved: true,
        review: None,
    };
    for (label, path) in [
        ("원본", t.path.clone()),
        ("원문", resolve(&work, string(&t.report["file"])?)?),
        ("검수 화면", resolve(&proof, "b00000.png")?),
        ("축소 화면", resolve(&proof, "s00000.png")?),
        ("프레임 목록", resolve(&proof, "frames.json")?),
        ("판정 파일", resolve(&work, &record)?),
    ] {
        if !path.canonicalize().map_err(msg)?.starts_with(&root) {
            return Err(DENIED.into());
        }
        let before = file_hash(&path)?;
        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .map_err(msg)?;
        let length = file.metadata().map_err(msg)?.len();
        file.write_all(b" ").map_err(msg)?;
        let result = lock(db, w, project, &change);
        file.set_len(length).map_err(msg)?;
        if file_hash(&path)? != before || result.is_ok() || storage::locked(db, id)? {
            return Err(CHANGED.into());
        }
        review::validate_record(db, w, project, &t)?;
        rejected.push(label);
    }
    lock(db, w, project, &change)?;
    for sql in [
        "UPDATE takes SET file_rel_path='other' WHERE id=?",
        "UPDATE takes SET is_locked=0, locked_at=NULL, locked_sha256=NULL WHERE id=?",
        "DELETE FROM takes WHERE id=?",
    ] {
        if db.execute(sql, [id]).is_ok() {
            return Err(CHANGED.into());
        }
    }
    Ok(json!({"refused":rejected,"locked":storage::locked(db,id)?}))
}

pub(super) fn incoming_files(db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
    let root = w.locate(db, Some(project))?;
    let dir = resolve(&root, ws::SLOTS[2])?;
    let mut files = vec![];
    for entry in fs::read_dir(dir).map_err(msg)?.flatten() {
        let name = knowledge::nfc(&entry.file_name().to_string_lossy());
        if !name.to_lowercase().ends_with(".mp4")
            || !knowledge::valid_part(&name)
            || !entry.file_type().is_ok_and(|x| x.is_file())
        {
            continue;
        }
        let rel = format!("{}/{name}", ws::SLOTS[2]);
        let used:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM takes t JOIN scenes s ON t.scene_id=s.id JOIN blocks b ON s.block_id=b.id WHERE b.project_id=? AND t.file_rel_path=?)",params![project,rel],|r|r.get(0)).map_err(msg)?;
        if !used {
            files.push(name);
        }
    }
    files.sort();
    Ok(json!(files))
}
pub(super) fn register(
    db: &mut Connection,
    w: &Workspace,
    project: &str,
    version: &str,
    rel: &str,
    info: &media::Info,
    adapter: &str,
) -> Res<Value> {
    register_with(db, w, project, version, rel, info, adapter, |_, _| Ok(()))
}
// Receipt and result must appear together even if the process exits.
#[allow(clippy::too_many_arguments)]
pub(super) fn register_with(
    db: &mut Connection,
    w: &Workspace,
    project: &str,
    version: &str,
    rel: &str,
    info: &media::Info,
    adapter: &str,
    on_insert: impl FnOnce(&Connection, &str) -> Res<()>,
) -> Res<Value> {
    versions::snapshot(db, w, project, version)?;
    let receipt = report(db, project, version)?;
    let (scene, model, number): (String, String, u32) = db
        .query_row(
            "SELECT scene_id,target_model,version_no FROM prompt_versions WHERE id=?",
            [version],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(msg)?;
    let (lineage, parent) = lineage(db, w, project, &scene, &receipt)?;
    let edge = info.width.min(info.height);
    let tier = if info.kind == "image" {
        "other"
    } else if edge <= 480 {
        "draft_480p"
    } else if edge >= 1080 {
        "final_1080p"
    } else {
        "other"
    };
    if draft::is_seedance(&model) && info.kind == "video" && edge > 480 {
        return Err("이 모델은 480p 초안만 등록할 수 있습니다.".into());
    }
    if lineage == "upscale_promote" && tier != "final_1080p" {
        return Err("승격 결과의 해상도를 확인하세요.".into());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let used:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM takes t JOIN scenes s ON t.scene_id=s.id JOIN blocks b ON s.block_id=b.id WHERE b.project_id=? AND t.file_rel_path=?)",params![project,rel],|r|r.get(0)).map_err(msg)?;
    if used {
        return Err("이미 등록된 결과입니다.".into());
    }
    let n: u32 = tx
        .query_row(
            "SELECT count(*)+1 FROM takes WHERE scene_id=?",
            [&scene],
            |r| r.get(0),
        )
        .map_err(msg)?;
    let id = uid();
    let code = format!("T{n:03}");
    let prior = parent.map(|p| p.id);
    tx.execute("INSERT INTO takes(id,scene_id,prompt_version_id,take_code,lineage_kind,parent_take_id,adapter_kind,media_kind,file_rel_path,file_sha256,width,height,fps,duration_sec,resolution_tier) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![id,scene,version,code,lineage,prior,adapter,info.kind,rel,info.hash,info.width,info.height,info.fps,info.duration,tier]).map_err(msg)?;
    let data = json!({"id":id,"code":code,"scene":scene,"version":version,"file":rel,"source":adapter,"parent":prior,"lineage":lineage,"info":info});
    storage::audit(
        &tx,
        project,
        "take_generated",
        &id,
        &format!("v{number:02} · {code} 수령"),
        &data,
        Some(&info.hash),
    )?;
    on_insert(&tx, &id)?;
    tx.commit().map_err(msg)?;
    Ok(data)
}
impl Backend {
    pub(super) fn take(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        request: Request,
    ) -> Res<Value> {
        use Request::*;
        match request {
            Inspect { id, refresh } => self.prepare_review(app, profile, project, &id, refresh),
            Import {
                version,
                file,
                approved,
            } => {
                if !approved
                    || !knowledge::valid_part(&file)
                    || !file.to_lowercase().ends_with(".mp4")
                {
                    return Err(DENIED.into());
                }
                let rel = format!("{}/{file}", ws::SLOTS[2]);
                let path = self.production_scope(Some(profile), project, |db, w| {
                    report(db, project, &version)?;
                    resolve(&w.locate(db, Some(project))?, &rel)
                })?;
                let info = media::inspect(app, &path, "mp4")?;
                self.production_scope(Some(profile), project, |db, w| {
                    if path != resolve(&w.locate(db, Some(project))?, &rel)?
                        || file_hash(&path)? != info.hash
                    {
                        return Err(CHANGED_FILE.into());
                    }
                    register(db, w, project, &version, &rel, &info, "manual_import")
                })
            }
            task => self.production_scope(Some(profile), project, |db, w| match task {
                Files => incoming_files(db, w, project),
                Basis { version } => versions::snapshot(db, w, project, &version),
                Images {
                    id,
                    proof,
                    frames,
                    strip,
                } => review::images(db, w, project, &id, &proof, frames, strip),
                Record {
                    id,
                    proof,
                    scores,
                    status,
                    failure,
                    refund,
                    tail,
                } => {
                    let t = Take::get(db, w, project, &id)?;
                    if t.locked {
                        return Err(LOCKED.into());
                    }
                    review::record(
                        db,
                        w,
                        project,
                        &t,
                        review::Verdict {
                            proof,
                            status,
                            scores,
                            failure,
                            refund,
                            tail,
                        },
                    )?;
                    w.policy.observe(db, &t.scene)?;
                    versions::list(db, project).map(Value::Array)
                }
                Lock(change) => {
                    lock(db, w, project, &change)?;
                    versions::list(db, project).map(Value::Array)
                }
                Queue => feedback::queue(db, project),
                Decide { changes } => feedback::decide(db, w, project, changes),
                _ => Err(DENIED.into()),
            }),
        }
    }
}
