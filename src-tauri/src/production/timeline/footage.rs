//! Directly confirmed camera media. No generated version, review or lock is manufactured.
use super::*;
const USED: &str = "이미 테이크로 등록된 영상입니다. 05에서 범위를 확인하세요.";
pub(super) fn unused(db: &Connection, project: &str, rel: &str, hash: &str) -> Res<()> {
    let found:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM takes t JOIN scenes s ON s.id=t.scene_id JOIN blocks b ON b.id=s.block_id WHERE t.file_sha256=? OR (b.project_id=? AND t.file_rel_path=?))", params![hash,project,rel],|r|r.get(0)).map_err(msg)?;
    if found {
        return Err(USED.into());
    }
    Ok(())
}
pub(super) fn ids(db: &Connection, project: &str) -> Res<Vec<String>> {
    let mut q=db.prepare("SELECT substr(k,8) FROM docs WHERE project_id=? AND k GLOB 'camera/*' ORDER BY rowid DESC").map_err(msg)?;
    let rows = q
        .query_map([project], |r| r.get::<_, String>(0))
        .map_err(msg)?;
    rows.collect::<Result<_, _>>().map_err(msg)
}
pub(super) fn path(
    db: &Connection,
    w: &Workspace,
    project: &str,
    name: &str,
) -> Res<(String, PathBuf)> {
    if !knowledge::valid_part(name) || !name.to_lowercase().ends_with(".mp4") {
        return Err(DENIED.into());
    }
    let rel = format!("{}/{name}", ws::SLOTS[2]);
    let file = resolve(&w.locate(db, Some(project))?, &rel)?;
    Ok((rel, file))
}
pub(super) fn source(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
) -> Res<Option<plan::Source>> {
    let Some((source, _)) = registered(db, w, project, id)? else {
        return Ok(None);
    };
    player::verified(&source.take.path, &source.take.hash)?;
    Ok(Some(source))
}

pub(super) fn missing(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
) -> Res<(plan::Source, i64)> {
    let (source, rev) = registered(db, w, project, id)?.ok_or(CHANGED)?;
    match fs::symlink_metadata(&source.take.path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((source, rev)),
        Ok(_) => Err("기존 위치에 파일이 있습니다. 누락된 원본만 다시 연결할 수 있습니다.".into()),
        Err(_) => Err(DENIED.into()),
    }
}

// Read the approval without opening the media. Only source() returns playable footage.
fn registered(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
) -> Res<Option<(plan::Source, i64)>> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err(DENIED.into());
    }
    let doc = storage::doc(db, project, &format!("camera/{id}"))?;
    let record = &doc["value"];
    if record.is_null() {
        return Ok(None);
    }
    let data = &record["data"];
    let proof = ws::sha(data.to_string().as_bytes());
    if record["proof"] != proof || data["id"] != id || data["project"] != project {
        return Err(CHANGED.into());
    }
    let confirmed:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM audit_events WHERE project_id=? AND target_id=? AND event_type='timeline_edited' AND artifact_sha256=?)",params![project,id,proof],|r|r.get(0)).map_err(msg)?;
    if !confirmed {
        return Err(CHANGED.into());
    }
    let hash = string(&data["hash"])?;
    if !digest(hash) {
        return Err(CHANGED.into());
    }
    let (name, link_rev) = relink::location(db, project, id, &proof, string(&data["name"])?)?;
    let (rel, path) = path(db, w, project, &name)?;
    unused(db, project, &rel, hash)?;
    let number = |key: &str| {
        data[key]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or(CHANGED)
    };
    let first = number("start")?;
    let frames = number("end")?;
    let received = data["received"].is_object();
    let limit = if received { 86_400 } else { 14_400 };
    if first >= frames || frames > number("frames")? || frames > limit {
        return Err(CHANGED.into());
    }
    let source = plan::Source {
        take: takes::Take {
            id: id.into(),
            scene: id.into(),
            version: String::new(),
            code: "원본".into(),
            kind: "video".into(),
            path,
            hash: hash.into(),
            status: "camera".into(),
            locked: false,
            tier: "other".into(),
            refs: json!([]),
            report: data.clone(),
        },
        model: if received {
            "인계 영상"
        } else {
            "촬영 원본"
        }
        .into(),
        platform: "로컬".into(),
        label: name,
        first,
        frames,
        width: number("width")?,
        height: number("height")?,
        rel,
        version_no: 0,
        adapter: "camera".into(),
        proof,
    };
    Ok(Some((source, link_rev)))
}
impl Backend {
    pub(super) fn camera(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        name: &str,
        range: Option<(String, u32, u32)>,
    ) -> Res<Value> {
        let p = Some(profile);
        let (rel, file) = self.production_scope(p, project, |db, w| path(db, w, project, name))?;
        let info = media::inspect(app, &file, "mp4")?;
        let frames = (info.duration * 24.).round() as u32;
        if !(1..=14400).contains(&frames) {
            return Err("영상 길이를 확인하세요.".into());
        }
        self.production_scope(p,project,|db,w|{
 let tx=db.transaction().map_err(msg)?;
 if path(&tx,w,project,name)?.1!=file || file_hash(&file)?!=info.hash {return Err(CHANGED.into())}
 unused(&tx,project,&rel,&info.hash)?;
 let mut data=json!({"name":name,"hash":info.hash,"frames":frames,"width":info.width,"height":info.height,"fps":info.fps});
 if let Some((hash,start,end))=range {
    if hash!=info.hash || start>=end || end>frames {return Err("촬영 원본과 확인할 구간을 다시 선택하세요.".into())}
    let id=uid();
    data["start"]=json!(start);data["end"]=json!(end);data["id"]=json!(id);data["project"]=json!(project);data["confirmed"]=json!(now());
    let proof=ws::sha(data.to_string().as_bytes());
    storage::cas(&tx,project,&format!("camera/{id}"),&json!({"data":data,"proof":proof}),0)?;
    storage::audit(&tx,project,"timeline_edited",&id,"촬영 원본 구간 확인",&json!({"start":start,"end":end,"source":hash}),Some(&proof))?;
    tx.commit().map_err(msg)?;
 }
 Ok(data)
 })
    }
}
pub(super) fn frame_path(
    db: &Connection,
    w: &Workspace,
    project: &str,
    name: &str,
    hash: &str,
    index: u32,
) -> Res<PathBuf> {
    if index >= 14400 || !digest(hash) {
        return Err(DENIED.into());
    }
    let (rel, file) = path(db, w, project, name)?;
    unused(db, project, &rel, hash)?;
    Ok(file)
}

pub(super) fn preview(
    app: &AppHandle,
    file: &Path,
    hash: &str,
    index: u32,
    large: bool,
) -> Res<Value> {
    let (_file, before) = player::verified(file, hash)?;
    let dir = tempfile::tempdir().map_err(msg)?;
    let ctx = render::Job {
        app,
        dir: dir.path(),
        stop: &std::sync::atomic::AtomicBool::new(false),
    };
    let mut cmd = ctx.encoder()?;
    render::movie_input(&mut cmd, file);
    cmd.args([
        "-filter_complex",
        &render::camera_filter(index, if large { 1280 } else { 384 }),
        "-map",
        "[still]",
        "-frames:v",
        "1",
        "-threads",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2",
        "frame%01d.png",
    ]);
    ctx.execute(&mut cmd, "촬영 원본의 프레임을 읽을 수 없습니다.")?;
    if player::verified(file, hash)?.1 != before {
        return Err(CHANGED.into());
    }
    Ok(json!(asset_watcher::preview(
        &dir.path().join("frame1.png"),
        large
    )?))
}
