//! The 04 queue is a view over existing documents. It never carries authority to run a job.
use super::*;

const INVALID_ORDER: &str =
    "작품, 발행판 또는 비용 원장이 일치하지 않습니다. 원본 기록을 확인하세요.";

pub(in crate::production::connectors) fn check_draft(
    db: &Connection,
    project: &str,
    version: &str,
    remote: &str,
    node: &str,
    scope: &str,
) -> Res<()> {
    // A user may also select an independently prepared node. A node created by
    // this studio, however, belongs to its original edition and account.
    let conflict: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM docs
          WHERE k GLOB 'dreamina-draft/*' AND lower(json_extract(v,'$.remote'))=lower(?1)
            AND json_extract(v,'$.node')=?2
            AND (project_id<>?3 OR json_extract(v,'$.version') IS NOT ?4
              OR json_extract(v,'$.scope') IS NOT ?5 OR json_extract(v,'$.verified') IS NOT 1))",
            params![remote, node, project, version, scope],
            |row| row.get(0),
        )
        .map_err(msg)?;
    if conflict {
        return Err("초안의 저장 여부와 원래 계정·작품·발행판을 확인하세요.".into());
    }
    Ok(())
}

fn edition(db: &Connection, project: &str, data: &Value) -> Res<(u32, String)> {
    let (number, model): (u32, String) = db
        .query_row(
            "SELECT v.version_no,v.target_model FROM prompt_versions v
         JOIN scenes s ON s.id=v.scene_id JOIN blocks b ON b.id=s.block_id
         WHERE b.project_id=? AND s.id=? AND v.id=? AND v.target_platform=?",
            params![
                project,
                string(&data["scene"])?,
                string(&data["version"])?,
                OWNER
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| INVALID_ORDER)?;
    if !data["model"].is_null() && data["model"] != model {
        return Err(INVALID_ORDER.into());
    }
    Ok((number, model))
}

fn accounting(db: &Connection, project: &str, data: &Value) -> Res<()> {
    let ceiling = data["ceiling"].as_u64().ok_or(INVALID_ORDER)?;
    let pending = credit_budget::unresolved(db, project, OWNER, string(&data["request"])?)?;
    if pending != data["settled"].is_null()
        || (!pending && data["settled"].as_u64().is_none_or(|n| n > ceiling))
        || (pending && !data["take"].is_null())
    {
        return Err(INVALID_ORDER.into());
    }
    Ok(())
}

pub(super) fn validate(db: &Connection, project: &str, data: &Value) -> Res<()> {
    edition(db, project, data)?;
    accounting(db, project, data)?;
    valid(string(&data["remote"])?, string(&data["node"])?)?;
    if let Some(resource) = data["resource"].as_str() {
        valid(string(&data["remote"])?, resource)?;
    }
    Ok(())
}

pub(super) fn published(db: &Connection, w: &Workspace, project: &str, data: &Value) -> Res<()> {
    let version = string(&data["version"])?;
    let s = versions::snapshot(db, w, project, version)?;
    if data["scene"] != s["id"]
        || s["platform"] != OWNER
        || draft::is_web(&s)
        || (!data["model"].is_null() && data["model"] != s["model"])
        || (!data["input"].is_null() && data["input"] != source(version, &s)?)
    {
        return Err(INVALID_ORDER.into());
    }
    Ok(())
}

pub(super) fn take_info(db: &Connection, data: &Value) -> Res<(String, String, bool)> {
    db.query_row(
        "SELECT take_code,qa_status,is_locked FROM takes
         WHERE id=? AND scene_id=? AND prompt_version_id=? AND adapter_kind='mcp_cli' AND media_kind=?",
        params![string(&data["take"])?, string(&data["scene"])?, string(&data["version"])?,
                if data["image"] == true { "image" } else { "video" }],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))
    ).map_err(|_| INVALID_ORDER.into())
}

pub(in crate::production::connectors) fn verify_received(
    db: &Connection,
    w: &Workspace,
    project: &str,
    submit: &str,
) -> Res<Value> {
    let job = receipts::receipt(db, project, submit)?;
    let data = &job["value"];
    published(db, w, project, data)?;
    take_info(db, data)?;
    let id = string(&data["take"])?;
    takes::Take::get(db, w, project, id)?.verify()?;
    Ok(json!({"id":id,"version":data["version"],"scene":data["scene"]}))
}

pub(in crate::production::connectors) fn list(
    db: &Connection,
    project: &str,
    drafts: bool,
) -> Res<Value> {
    let mut stmt = db
        .prepare(
            "SELECT k,v FROM docs WHERE project_id=?1 AND
         (k GLOB 'dreamina/*' OR (?2 AND k GLOB 'dreamina-draft/*'))
         ORDER BY k GLOB 'dreamina/*' DESC, rowid DESC",
        )
        .map_err(msg)?;
    let mut records = stmt.query(params![project, drafts]).map_err(msg)?;
    let mut submitted = std::collections::HashSet::new();
    let mut list = vec![];
    while let Some(r) = records.next().map_err(msg)? {
        let key = r.get::<_, String>(0).map_err(msg)?;
        let data: Value =
            serde_json::from_str(&r.get::<_, String>(1).map_err(msg)?).map_err(msg)?;
        let mut row = receipts::report(&data);
        let draft = key.starts_with("dreamina-draft/");
        let pair = (
            &data["version"],
            data["remote"].as_str().map(str::to_ascii_lowercase),
            &data["node"],
            &data["scope"],
        );
        let identity = serde_json::to_string(&pair).map_err(msg)?;
        if draft {
            if submitted.contains(&identity) {
                continue;
            }
            row["draft"] = json!(true);
            row["state"] = json!(if data["verified"] == true {
                "saved"
            } else {
                "unverified"
            });
        } else {
            submitted.insert(identity);
            if data["submit"].as_str() != key.strip_prefix("dreamina/")
                || accounting(db, project, &data).is_err()
            {
                row["blocked"] = json!(INVALID_ORDER);
            }
        }
        match edition(db, project, &data) {
            Ok((number, model)) => {
                row["number"] = json!(number);
                row["model"] = json!(model);
                if !data["take"].is_null() {
                    match take_info(db, &data) {
                        Ok((code, qa, locked)) => {
                            row["code"] = json!(code);
                            row["qa"] = json!(qa);
                            row["locked"] = json!(locked);
                        }
                        Err(_) => row["blocked"] = json!(INVALID_ORDER),
                    }
                }
            }
            Err(_) => row["blocked"] = json!(INVALID_ORDER),
        }
        list.push(row);
    }
    Ok(Value::Array(list))
}
