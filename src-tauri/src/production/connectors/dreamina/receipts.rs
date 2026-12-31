//! The provider receipt, accounting entry, and local file each have a different lifetime.
use super::*;
pub(super) const ACCOUNT: &str = "요청을 보낸 Dreamina 계정으로 다시 연결하세요.";
const WAIT: &str = "접수 번호, 정산과 공식 영상 규격을 먼저 확인하세요.";
const FILE: &str = "원본이 바뀌었거나 이미 등록한 파일입니다. 후보를 다시 확인하세요.";

pub(super) fn check_account(p: &WorkspaceProfile, data: &Value) -> Res<()> {
    let scope = data["scope"]
        .as_str()
        .filter(|s| digest(s))
        .ok_or(ACCOUNT)?;
    same_account(scope, &scoped_wallet(p)?.2)
}
pub(super) fn same_account(scope: &str, current: &str) -> Res<()> {
    if !digest(scope) || scope != current {
        return Err(ACCOUNT.into());
    }
    Ok(())
}
pub(super) fn unused(
    db: &Connection,
    project: &str,
    version: &str,
    remote: &str,
    node: &str,
) -> Res<()> {
    let used: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM docs WHERE project_id=? AND k GLOB 'dreamina/*'
         AND json_extract(v,'$.version')=? AND (json_extract(v,'$.settled') IS NULL
         OR (lower(json_extract(v,'$.remote'))=lower(?) AND json_extract(v,'$.node')=?)))",
            params![project, version, remote, node],
            |r| r.get(0),
        )
        .map_err(msg)?;
    if used {
        return Err(
            "이 판에 미정산 작업이 있거나 같은 노드로 이미 제출했습니다. 수령 목록을 확인하세요."
                .into(),
        );
    }
    Ok(())
}
pub(super) fn state(raw: &str) -> &str {
    match raw {
        "success" | "succeeded" | "completed" => "succeeded",
        "submitted" | "queued" | "running" | "processing" | "pending" | "in_progress" => raw,
        "failed" | "cancelled" | "canceled" | "rejected" => "failed",
        _ => "unknown",
    }
}
pub(super) fn receipt(db: &Connection, project: &str, submit: &str) -> Res<Value> {
    if uuid::Uuid::parse_str(submit).is_err() {
        return Err(INVALID.into());
    }
    let job = storage::doc(db, project, &format!("dreamina/{submit}"))?;
    if job["value"]["submit"] != submit {
        return Err(WAIT.into());
    }
    ledger::validate(db, project, &job["value"])?;
    Ok(job)
}
pub(super) fn accepted(db: &Connection, project: &str, submit: &str) -> Res<()> {
    let mut job = receipt(db, project, submit)?;
    if job["value"]["state"] != "unknown" || !job["value"]["settled"].is_null() {
        return Ok(());
    }
    job["value"]["state"] = json!("submitted");
    storage::cas(
        db,
        project,
        &format!("dreamina/{submit}"),
        &job["value"],
        job["rev"].as_i64().ok_or(BAD)?,
    )?;
    Ok(())
}
pub(super) fn report(data: &Value) -> Value {
    let mut out = json!({});
    for k in [
        "submit",
        "node",
        "remote",
        "state",
        "image",
        "results",
        "settled",
        "resource",
        "video",
        "draftVersion",
        "received",
        "issue",
        "take",
        "method",
        "scene",
        "version",
        "ceiling",
        "model",
        "frames",
        "aspect",
        "created",
    ] {
        out[k] = data[k].clone();
    }
    out["authScope"] = json!(data["scope"].as_str().filter(|s| digest(s)).map(label));
    out
}
pub(super) fn link(db: &Connection, project: &str, job: &Value, id: &str, method: &str) -> Res<()> {
    let mut v = job["value"].clone();
    if !v["take"].is_null() || !v["settled"].is_u64() || v["state"] != "succeeded" {
        return Err(WAIT.into());
    }
    ledger::validate(db, project, &v)?;
    let key = format!("dreamina/{}", string(&v["submit"])?);
    v["take"] = json!(id);
    ledger::take_info(db, &v)?;
    v["method"] = json!(method);
    v["received"] = json!(now());
    storage::cas(db, project, &key, &v, job["rev"].as_i64().ok_or(BAD)?)?;
    Ok(())
}
pub(super) fn spec(r: &Value, resource: &str, job: &Value) -> Res<Value> {
    let v = &r["video"];
    if r["resourceId"] != resource
        || r["type"] != "video"
        || r["generationKind"] != "sample"
        || r["creditsAmount"] != job["settled"]
        || !job["settled"].is_u64()
        || state(&string(&r["status"])?.to_ascii_lowercase()) != "succeeded"
        || !string(&v["resolution"])?.eq_ignore_ascii_case("480p")
    {
        return Err(WAIT.into());
    }
    let w = v["width"].as_u64().ok_or(WAIT)?;
    let h = v["height"].as_u64().ok_or(WAIT)?;
    let duration = v["durationSeconds"].as_f64().ok_or(WAIT)?;
    let fps = v["fps"]
        .as_f64()
        .filter(|n| *n > 0.)
        .or_else(|| v["effectiveFps"].as_f64())
        .ok_or(WAIT)?;
    if !(1.0..=120.).contains(&fps)
        || !(1..=480).contains(&w.min(h))
        || w.max(h) > 4096
        || duration <= 0.
    {
        return Err(WAIT.into());
    }
    if let Some(frames) = job["frames"].as_u64() {
        let (a, b) = string(&job["aspect"])?.split_once(':').ok_or(WAIT)?;
        let ratio = a.parse::<f64>().map_err(msg)? / b.parse::<f64>().map_err(msg)?;
        if (duration - frames as f64 / 24.).abs() > 1. / fps + 1e-6
            || !ratio.is_finite()
            || (w as f64 / h as f64 / ratio - 1.).abs() > 0.035
        {
            return Err(WAIT.into());
        }
    }
    Ok(json!({"width":w,"height":h,"duration":duration,"fps":fps}))
}
fn check_spec(v: &Value, i: &media::Info) -> Res<()> {
    if i.kind != "video"
        || v["width"] != i.width
        || v["height"] != i.height
        || (v["duration"].as_f64().ok_or(WAIT)? - i.duration).abs() > 1. / i.fps + 1e-6
        || (v["fps"].as_f64().ok_or(WAIT)? - i.fps).abs() > 0.05
    {
        return Err("공식 결과의 크기, 길이 또는 프레임 속도와 다릅니다.".into());
    }
    Ok(())
}
fn duplicate(db: &Connection, hash: &str) -> Res<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM takes WHERE file_sha256=?)",
        [hash],
        |r| r.get(0),
    )
    .map_err(msg)
}
fn ready(db: &Connection, project: &str, submit: &str) -> Res<Value> {
    let job = receipt(db, project, submit)?;
    let v = &job["value"];
    if v["image"] != false
        || v["state"] != "succeeded"
        || !v["issue"].is_null()
        || !v["settled"].is_u64()
        || !v["video"].is_object()
        || !v["resource"].is_string()
    {
        return Err(WAIT.into());
    }
    Ok(job)
}
// A matching MP4 is not proof of provenance. Only the exact selection shown
// in this session may be linked to this particular operation and edition.
pub(super) fn selection(data: &Value, file: &str, hash: &str) -> String {
    login_tag(
        &json!([
            data["scope"],
            data["scene"],
            data["version"],
            data["submit"],
            data["resource"],
            data["video"],
            file,
            hash
        ])
        .to_string(),
    )
}
pub(in crate::production::connectors) fn candidates(
    b: &Backend,
    app: &AppHandle,
    p: &WorkspaceProfile,
    project: &str,
    submit: &str,
    offset: usize,
) -> Res<Value> {
    let scope = Some(p.id.as_str());
    let (job, root, files) = b.production_scope(scope, project, |db, w| {
        let job = ready(db, project, submit)?;
        if !job["value"]["take"].is_null() {
            return Err(FILE.into());
        }
        ledger::published(db, w, project, &job["value"])?;
        Ok((
            job,
            w.locate(db, Some(project))?,
            takes::incoming_files(db, w, project)?,
        ))
    })?;
    check_account(p, &job["value"])?;
    let files = items(&files)?;
    let mut rows = vec![];
    for file in files.iter().skip(offset).take(12) {
        let inspect = || -> Res<Value> {
            let rel = format!("{}/{}", ws::SLOTS[2], string(file)?);
            let path = resolve(&root, &rel)?;
            let info = media::inspect(app, &path, "mp4")?;
            check_spec(&job["value"]["video"], &info)?;
            if b.production_scope(scope, project, |db, _| duplicate(db, &info.hash))? {
                return Err(FILE.into());
            }
            Ok(
                json!({"file":file,"info":info,"bytes":knowledge::file(&path)?.metadata().map_err(msg)?.len(),
                        "selection":selection(&job["value"],string(file)?,&info.hash)}),
            )
        };
        rows.push(inspect().unwrap_or_else(|e| json!({"file":file,"reason":e})));
    }
    check_account(p, &job["value"])?;
    Ok(json!({"rows":rows,"offset":offset,"total":files.len()}))
}
#[allow(clippy::too_many_arguments)]
pub(in crate::production::connectors) fn attach(
    b: &Backend,
    app: &AppHandle,
    p: &WorkspaceProfile,
    project: &str,
    submit: &str,
    file: &str,
    hash: &str,
    choice: Option<&str>,
) -> Res<Value> {
    if !knowledge::valid_part(file) || !file.to_lowercase().ends_with(".mp4") || !digest(hash) {
        return Err(DENIED.into());
    }
    let scope = Some(p.id.as_str());
    let rel = format!("{}/{file}", ws::SLOTS[2]);
    let (job, path) = b.production_scope(scope, project, |db, w| {
        Ok((
            ready(db, project, submit)?,
            resolve(&w.locate(db, Some(project))?, &rel)?,
        ))
    })?;
    let v = &job["value"];
    check_account(p, v)?;
    if v["take"].is_null() && choice != Some(selection(v, file, hash).as_str()) {
        return Err(FILE.into());
    }
    let info = media::inspect(app, &path, "mp4")?;
    if info.hash != hash {
        return Err(FILE.into());
    }
    check_spec(&v["video"], &info)?;
    check_account(p, v)?;
    b.production_scope(scope,project,|db,w|{
        ledger::published(db,w,project,v)?;
        if path!=resolve(&w.locate(db,Some(project))?,&rel)? || file_hash(&path)?!=hash{return Err(FILE.into())}
        if let Some(id)=v["take"].as_str(){
            let same:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM takes WHERE id=? AND prompt_version_id=? AND file_rel_path=? AND file_sha256=? AND adapter_kind='mcp_cli' AND media_kind='video')",params![id,string(&v["version"])?,rel,hash],|r|r.get(0)).map_err(msg)?;
            if !same{return Err(FILE.into())}
            return Ok(json!({"id":id}));
        }
        if !items(&takes::incoming_files(db,w,project)?)?.iter().any(|name|name==file){return Err(FILE.into())}
        takes::register_with(db,w,project,string(&v["version"])?,&rel,&info,"mcp_cli",|tx,id|{
            let count:u32=tx.query_row("SELECT COUNT(*) FROM takes WHERE file_sha256=?",[hash],|r|r.get(0)).map_err(msg)?;
            if count!=1{return Err(FILE.into())}
            link(tx,project,&job,id,"user_confirmed")
        })
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_inference_from_a_filename_or_a_single_matching_dimension() {
        let job = json!({"aspect":"16:9","frames":96,"settled":4});
        let r = json!({"resourceId":"sample1","type":"video","generationKind":"sample","creditsAmount":4,"status":"succeeded","video":{"resolution":"480p","width":848,"height":480,"fps":24,"durationSeconds":4}});
        let v = spec(&r, "sample1", &job).unwrap();
        let mut i: media::Info = serde_json::from_value(
            json!({"width":848,"height":480,"fps":24,"duration":4,"kind":"video","hash":"fixture"}),
        )
        .unwrap();
        check_spec(&v, &i).unwrap();
        // FFprobe rounds durations to microseconds. Preserve the inclusive final frame.
        i.duration = 4.041667;
        check_spec(&v, &i).unwrap();
        let mut inclusive = r.clone();
        inclusive["video"]["durationSeconds"] = json!(i.duration);
        assert!(spec(&inclusive, "sample1", &job).is_ok());
        i.duration = 4.083333;
        assert!(check_spec(&v, &i).is_err());
        i.duration = 4.;
        i.fps = 30.;
        assert!(check_spec(&v, &i).is_err());
        for (key, value) in [
            ("resourceId", json!("other")),
            ("status", json!("failed")),
            ("creditsAmount", json!(5)),
            ("generationKind", json!("other")),
        ] {
            let mut altered = r.clone();
            altered[key] = value;
            assert!(spec(&altered, "sample1", &job).is_err());
        }
        for (key, value) in [
            ("width", json!(900)),
            ("height", json!(300)),
            ("durationSeconds", json!(5)),
            ("fps", json!(0)),
        ] {
            let mut altered = r.clone();
            altered["video"][key] = value;
            assert!(spec(&altered, "sample1", &job).is_err());
        }
    }
}
