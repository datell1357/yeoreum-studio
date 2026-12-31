use super::*;
use regex::Regex;
use std::sync::LazyLock;

// Compare tokens including whitespace. Keep both reconstructions lossless even
// when the middle is too large to allocate a quadratic LCS table.
fn changes(before: &str, after: &str) -> Vec<(char, String)> {
    static TOKEN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\p{L}\p{M}\p{N}_]+|\s+|[^\s]").unwrap());
    fn words(text: &str) -> Vec<&str> {
        TOKEN.find_iter(text).map(|m| m.as_str()).collect()
    }
    let (a, b) = (words(before), words(after));
    let start = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let end = a[start..]
        .iter()
        .rev()
        .zip(b[start..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let mut out: Vec<(char, String)> = vec![];
    let mut add = |op: char, v: &str| {
        if v.is_empty() {
            return;
        }
        if let Some((_, s)) = out.last_mut().filter(|(c, _)| *c == op) {
            s.push_str(v)
        } else {
            out.push((op, v.to_owned()))
        }
    };
    add('=', &a[..start].concat());
    let (x, y) = (&a[start..a.len() - end], &b[start..b.len() - end]);
    let cols = y.len() + 1;
    if x.is_empty() || y.is_empty() || (x.len() + 1) * cols > 2_000_000 {
        add('-', &x.concat());
        add('+', &y.concat());
    } else {
        let mut lens = vec![0u32; (x.len() + 1) * cols];
        for i in (0..x.len()).rev() {
            for j in (0..y.len()).rev() {
                let k = i * cols + j;
                lens[k] = if x[i] == y[j] {
                    1 + lens[k + cols + 1]
                } else {
                    lens[k + cols].max(lens[k + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < x.len() || j < y.len() {
            let k = i * cols + j;
            if i < x.len() && j < y.len() && x[i] == y[j] {
                add('=', x[i]);
                i += 1;
                j += 1
            } else if j == y.len() || i < x.len() && lens[k + cols] >= lens[k + 1] {
                add('-', x[i]);
                i += 1
            } else {
                add('+', y[j]);
                j += 1
            }
        }
    }
    add('=', &a[a.len() - end..].concat());
    out
}
pub fn list(db: &Connection, project: &str) -> Res<Vec<Value>> {
    let mut query=db.prepare("SELECT v.id,v.scene_id,v.version_no,v.mode,v.blocks_json,v.raw_text,v.target_model,v.target_platform,v.diff_from_parent_json,v.change_summary_line,v.ref_snapshot_json,v.created_at,v.preflight_report_json
        FROM prompt_versions v JOIN scenes s ON v.scene_id=s.id JOIN blocks b ON b.id=s.block_id
        WHERE b.project_id=? ORDER BY v.created_at DESC,v.version_no DESC").map_err(msg)?;
    let mut takes=db.prepare("SELECT take_code,file_rel_path,is_locked,file_sha256,media_kind,id,lineage_kind,parent_take_id,qa_status,qa_scores_json,failure_category,refund_note,width,height,fps,duration_sec,resolution_tier,adapter_kind FROM takes WHERE prompt_version_id=? ORDER BY rowid").map_err(msg)?;
    let mut rows = query.query([project]).map_err(msg)?;
    let mut versions = Vec::new();
    while let Some(r) = rows.next().map_err(msg)? {
        let text = |i| r.get::<_, String>(i).map_err(msg);
        let parsed = |i| serde_json::from_str::<Value>(&text(i)?).map_err(msg);
        let id = text(0)?;
        let results=takes.query_map([&id],|r|Ok(json!({"code":r.get::<_,String>(0)?,"file":r.get::<_,String>(1)?,"locked":r.get::<_,bool>(2)?,"hash":r.get::<_,String>(3)?,"kind":r.get::<_,String>(4)?,"id":r.get::<_,String>(5)?,"lineage":r.get::<_,String>(6)?,"parent":r.get::<_,Option<String>>(7)?,"status":r.get::<_,String>(8)?,"scores":r.get::<_,Option<String>>(9)?.and_then(|s|serde_json::from_str::<Value>(&s).ok()),"failure":r.get::<_,Option<String>>(10)?,"refund":r.get::<_,Option<String>>(11)?,"width":r.get::<_,Option<u32>>(12)?,"height":r.get::<_,Option<u32>>(13)?,"fps":r.get::<_,Option<f64>>(14)?,"duration":r.get::<_,Option<f64>>(15)?,"tier":r.get::<_,String>(16)?,"adapter":r.get::<_,String>(17)?}))).map_err(msg)?.collect::<Result<Vec<_>,_>>().map_err(msg)?;
        let report = parsed(12)?;
        versions.push(json!({"id":id,"scene":text(1)?,"number":r.get::<_,i64>(2).map_err(msg)?,"mode":text(3)?,
            "fields":parsed(4)?,"raw":text(5)?,"model":text(6)?,"platform":text(7)?,"delta":parsed(8)?,"summary":text(9)?,
            "refs":parsed(10)?,"created":r.get::<_,i64>(11).map_err(msg)?,"file":report["file"],"results":results,"read":report["read"],"web":report["web"],"branch":report["branch"],"preview":report["preview"],"speech":report["speech"]}));
    }
    Ok(versions)
}

// Load exactly the published draft. Never combine earlier camera cuts with the current scene.
pub(super) fn snapshot(db: &Connection, w: &Workspace, project: &str, version: &str) -> Res<Value> {
    let report = takes::report(db, project, version)?;
    let rel = string(&report["file"])?;
    if !rel.starts_with(&format!("{}/", ws::SLOTS[1])) {
        return Err(DENIED.into());
    }
    let root = w.locate(db, Some(project))?;
    let data = read_blob(&resolve(&root, rel)?, 16 << 20)?;
    let hash:String=db.query_row("SELECT artifact_sha256 FROM audit_events WHERE project_id=? AND event_type='prompt_versioned' AND target_id=? ORDER BY id DESC LIMIT 1",params![project,version],|r|r.get(0)).map_err(|_|CHANGED)?;
    if ws::sha(&data) != hash {
        return Err("발행 원문이 변경됐습니다. 원본 파일을 확인하세요.".into());
    }
    let mut doc: Value = serde_json::from_slice(&data).map_err(msg)?;
    if doc["id"] != version || doc["draft"]["id"] != doc["scene"] || doc["receipt"] != report {
        return Err(CHANGED.into());
    }
    Ok(doc["draft"].take())
}

pub fn publish(
    db: &mut Connection,
    w: &mut Workspace,
    project: &str,
    rev: i64,
    exceptions: Vec<Exception>,
    summary: &str,
) -> Res<Value> {
    let scene = draft::Scene::open(db, w, project, rev)?;
    let s = &scene.shot;
    let check = scene.check(w, project, Operation::Inspect, exceptions)?;
    let mut receipt = w.receipt(db, &check)?;
    draft::approved(db, &w.profile, s)?;
    model::verify(&w.profile, w.project(project)?, s)?;
    let text = check.input.text;
    let refs = s["refs"].to_string();
    let root = w.locate(db, Some(project))?;
    let dir = folder(&root, ws::SLOTS[1])?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let prev=tx.query_row("SELECT id,version_no,raw_text,ref_snapshot_json,target_model,target_platform FROM prompt_versions WHERE scene_id=? ORDER BY version_no DESC LIMIT 1",[&scene.id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?))).optional().map_err(msg)?;
    let number = prev.as_ref().map_or(1, |v| v.1 + 1);
    let parent = prev.as_ref().map(|v| v.0.as_str());
    let before = prev.as_ref().map_or("", |v| v.2.as_str());
    let delta = changes(before, &text);
    let line = summary.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > 180 {
        return Err("변경 요약은 180자 이내로 작성하세요.".into());
    }
    let line = if !line.is_empty() {
        line
    } else if let Some(old) = &prev {
        let count = |c| {
            delta
                .iter()
                .filter(|(op, _)| *op == c)
                .map(|(_, t)| t.chars().count())
                .sum::<usize>()
        };
        let mut desc = vec![];
        if old.4 != s["model"] || old.5 != s["platform"] {
            desc.push("모델 변경".into())
        }
        if old.3 != refs {
            desc.push("참조 변경".into())
        }
        if text != before {
            desc.push(format!("{}자 추가 · {}자 삭제", count('+'), count('-')))
        }
        if desc.is_empty() {
            desc.push("원문 유지".to_owned())
        }
        desc.join(" · ")
    } else {
        format!(
            "첫 판 · {}자 · 참조 {}개",
            text.chars().count(),
            items(&s["refs"])?.len()
        )
    };
    knowledge::ensure_safe(&line)?;
    let id = uid();
    let name = format!("{}_v{number:03}_{}.json", scene.code, &id[..8]);
    let file = format!("{}/{name}", ws::SLOTS[1]);
    let ts = now();
    receipt["file"] = json!(file);
    receipt["stage"] = json!(scene.stamp);
    receipt["web"] = json!(draft::is_web(s));
    receipt["branch"] = s["branch"].clone();
    receipt["speech"] = s["speech"].clone();
    takes::lineage(&tx, w, project, &scene.id, &receipt)?;
    let stamp = draft::output_stamp(s)?;
    let mut preview = storage::doc(&tx, project, &format!("previs/{}", scene.id))?["value"].clone();
    if preview["stamp"] != stamp && !receipt["branch"].is_null() {
        let previous:Option<String>=tx.query_row(
            "SELECT json_extract(preflight_report_json,'$.preview') FROM prompt_versions WHERE scene_id=? AND json_extract(preflight_report_json,'$.preview.stamp')=? ORDER BY version_no DESC LIMIT 1",
            params![scene.id,stamp],|r|r.get(0)).optional().map_err(msg)?;
        if let Some(previous) = previous {
            preview = serde_json::from_str(&previous).map_err(msg)?;
        }
    }
    if preview["stamp"] == stamp {
        let path = resolve(&root, string(&preview["file"])?)?;
        if preview["scene"] != scene.id || file_hash(&path)? != string(&preview["digest"])? {
            return Err("촬영본이 변경됐습니다. 다시 촬영한 뒤 발행하세요.".into());
        }
        receipt["preview"] = preview;
        receipt["blocking"] = json!({"aspect":s["aspect"],"cuts":items(&s["cuts"])?.iter().map(|c|json!({"actors":c["actors"],"frames":c["frames"],"camera":c["camera"],"set":c["set"]})).collect::<Vec<_>>()});
    }
    let payload = json!({"format":1,"id":id,"scene":scene.id,"code":scene.code,"number":number,"parent":parent,"summary":line,"created":ts,"raw":text,"delta":delta,"receipt":receipt,"draft":s});
    let bytes = serde_json::to_vec_pretty(&payload).map_err(msg)?;
    if bytes.len() > 16 << 20 {
        return Err("발행 자료가 16MB를 넘습니다. 사용하지 않는 원문을 정리하세요.".into());
    }
    let hash = ws::sha(&bytes);
    tx.execute(
        "INSERT INTO prompt_versions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![
            id,
            scene.id,
            number,
            parent,
            string(&s["mode"])?,
            s["fields"].to_string(),
            text,
            string(&s["model"])?,
            string(&s["platform"])?,
            json!(delta).to_string(),
            line,
            refs,
            receipt.to_string(),
            ts
        ],
    )
    .map_err(msg)?;
    storage::audit(
        &tx,
        project,
        "prompt_versioned",
        &id,
        &line,
        &json!({"version":number,"scene":scene.id,"parent":parent,"file":file}),
        Some(&hash),
    )?;
    let path = resolve(&dir, &name)?;
    write_new(&path, &bytes)?;
    if let Err(e) = tx.commit() {
        // Only the file just created with no-clobber is eligible for rollback.
        if file_hash(&path).as_ref() != Ok(&hash) || fs::remove_file(&path).is_err() {
            return Err(
                "버전 등록에 실패했습니다. 02_프롬프트에서 미등록 파일을 확인하세요.".into(),
            );
        }
        return Err(msg(e));
    }
    w.writes.mark(&path, hash);
    Ok(json!({"file":file,"versions":list(db,project)?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diff_is_lossless() {
        let long = "긴 문장 반복. ".repeat(1200);
        for (a, b) in [
            ("", ""),
            ("첫 장면", ""),
            ("하나 하나\n둘", "하나  둘\n둘\n"),
            ("45mm 왼쪽, 거리 1.0m", "50mm 오른쪽, 거리 1.0m"),
            ("여름🍃\t장면", "여름\n새 장면"),
            (long.as_str(), "사라지지 않은 부분"),
        ] {
            let d = changes(a, b);
            let restore = |ignore| {
                d.iter()
                    .filter(|(k, _)| *k != ignore)
                    .map(|(_, s)| s.as_str())
                    .collect::<String>()
            };
            assert_eq!(restore('+'), a);
            assert_eq!(restore('-'), b);
        }
    }
}
