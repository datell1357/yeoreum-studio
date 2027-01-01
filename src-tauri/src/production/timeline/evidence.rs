//! Build a local evidence bundle from the locked takes and append-only records.
use super::*;
use std::fmt::Write as _;

fn protected(text: &str) -> bool {
    knowledge::sensitive(text)
        || [
            "/Users/",
            "/private/",
            "/Volumes/",
            "/home/",
            "file:",
            "~/",
            "https://",
            "http://",
        ]
        .iter()
        .any(|v| text.contains(v))
}
fn safe(text: &str) -> String {
    if protected(text) {
        "[민감 정보 제외]".into()
    } else {
        text.into()
    }
}
fn field(text: &str) -> String {
    safe(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace('|', "¦")
        .replace('<', "‹")
        .replace('>', "›")
        .replace('[', "［")
        .replace(']', "］")
}
fn cleanse(v: &mut Value) {
    match v {
        Value::String(s) if protected(s) => *s = "[민감 정보 제외]".into(),
        Value::Object(obj) => obj.values_mut().for_each(cleanse),
        Value::Array(arr) => arr.iter_mut().for_each(cleanse),
        _ => {}
    }
}
fn write_json(dir: &Path, name: &str, mut value: Value) -> Res<()> {
    cleanse(&mut value);
    let bytes = serde_json::to_vec_pretty(&value).map_err(msg)?;
    if bytes.len() > 32 << 20 || protected(&String::from_utf8_lossy(&bytes)) {
        return Err("소명자료의 길이와 민감 정보를 확인하세요.".into());
    }
    write_new(&dir.join(name), &bytes)
}
fn events(db: &Connection, project: &str) -> Res<Vec<Value>> {
    let mut q=db.prepare("SELECT id,step_no,actor,event_type,target_id,summary_ko,artifact_sha256,created_at
        FROM audit_events WHERE project_id=? AND event_type NOT IN ('calendar_changed','backup_restored','review_note_added','review_note_updated') ORDER BY id").map_err(msg)?;
    let rows=q.query_map([project], |r|Ok(json!({"id":r.get::<_,i64>(0)?,"step":r.get::<_,u32>(1)?,
        "actor":r.get::<_,String>(2)?,"kind":r.get::<_,String>(3)?,"target":r.get::<_,String>(4)?,
        "summary":r.get::<_,String>(5)?,"hash":r.get::<_,Option<String>>(6)?,"time":r.get::<_,i64>(7)?}))).map_err(msg)?;
    rows.collect::<Result<_, _>>().map_err(msg)
}

pub(super) fn write(
    db: &Connection,
    w: &Workspace,
    project: &str,
    plan: &Plan,
    prior: &Value,
    dir: &Path,
) -> Res<Value> {
    let history = events(db, project)?;
    let mut md=format!("# {} 제작 소명자료\n\n24fps · {}컷 · {}프레임 · {:.3}초\n\n이 문서는 작품의 제작 과정과 사용한 자료를 기록합니다. 권리 관계와 이용 허락은 별도로 확인하세요.\n\n",field(&plan.title),plan.edit.clips.len(),plan.edit.frames(),plan.edit.frames() as f64/24.);
    let mut docs = vec![];
    md.push_str("## 기획과 대본\n\n");
    let mut remaining = 12 * 1024 * 1024;
    for rel in &w.project(project)?.documents {
        if rel != ws::STATUS && !rel.starts_with(&format!("{}/", ws::SLOTS[0])) {
            continue;
        }
        let source = resolve(&plan.root, rel).and_then(|path| knowledge::read(&path));
        let Some(text) = source.ok() else {
            writeln!(md, "- {} · 파일 미확인", field(rel)).map_err(msg)?;
            docs.push(json!({"file":rel,"missing":true}));
            continue;
        };
        let hash = ws::sha(text.as_bytes());
        let recorded = history.iter().any(|e| {
            e["kind"] == "script_saved" && e["target"] == rel.as_str() && e["hash"] == hash
        });
        let include = text.len() <= remaining && !protected(&text);
        if include {
            remaining -= text.len()
        }
        docs.push(
            json!({"file":rel,"sha256":hash,"savedInApp":recorded,"text":include.then_some(text)}),
        );
        writeln!(
            md,
            "- {} · {} · {}",
            field(rel),
            if recorded {
                "앱 저장 이력과 일치"
            } else {
                "현재 파일 기준"
            },
            if include {
                "본문 포함"
            } else {
                "본문 제외"
            }
        )
        .map_err(msg)?;
    }
    if !docs.iter().any(|v| v["file"] != ws::STATUS) {
        md.push_str("- 별도 기획 문서 미확인\n")
    }
    write_json(dir, "기획과_대본.json", json!(docs))?;
    md.push_str("\n## 최종 컷표\n\n시작을 포함하고 끝을 제외합니다. 모든 시각은 24fps 프레임입니다.\n\n| 순서 | 씬과 테이크 | 편집 구간 | 원본 구간 | 모델과 발행판 |\n| --- | --- | --- | --- | --- |\n");
    let mut at = 0;
    let mut cuts = vec![];
    let mut refs = vec![];
    let mut models = vec![];

    for (index, c) in plan.edit.clips.iter().enumerate() {
        let s = &plan.sources[&c.take];
        let end = at + c.len();
        writeln!(
            md,
            "| {} | {} · {} | {}~{} | {}~{} | {}{} |",
            index + 1,
            field(&s.label),
            field(&s.take.code),
            at,
            end,
            c.start,
            c.end,
            field(&s.model),
            if s.adapter == "camera" {
                String::new()
            } else {
                format!(" · v{}", s.version_no)
            }
        )
        .map_err(msg)?;
        cuts.push(json!({"index":index+1,"offset":at,"frames":c.len(),"clip":c,"scene":s.take.scene,"label":s.label,
            "take":c.take,"code":s.take.code,"version":s.take.version,"file":s.rel,"sha256":s.take.hash}));
        at = end;
    }
    for (id, s) in &plan.sources {
        if s.adapter == "camera" {
            models.push(json!({"take":id,"route":"camera","confirmed":s.take.report["confirmed"],"sha256":s.take.hash,"proof":s.proof,"start":s.first,"end":s.frames}));
            continue;
        }
        let (locked,scores,how,parent):(i64,String,String,Option<String>)=db.query_row(
                "SELECT locked_at,qa_scores_json,lineage_kind,parent_take_id FROM takes WHERE id=? AND is_locked=1",
                [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(msg)?;
        let review: Value = serde_json::from_str(&scores).map_err(msg)?;
        let preview = &s.take.report["preview"];
        let standalone = review["range"]["choice"] == "standalone";
        if standalone != preview.is_null() {
            return Err("발행 당시 프리비즈와 잠근 검수 방식이 다릅니다.".into());
        }
        models.push(json!({"take":id,"platform":s.platform,"model":s.model,"route":s.adapter,"width":s.width,
                "height":s.height,"lineage":how,"parent":parent,"lockedAt":locked,"review":review}));
        let mut sheets = vec![];
        for r in items(&s.take.refs)? {
            sheets.push(json!({"name":r["name"],"role":r["role"],"file":r["rel"],"sha256":r["hash"],
                    "approved":r["approved"],"recorded":history.iter().any(|e|e["kind"]=="sheet_approved"&&e["hash"]==r["hash"]&&e["target"]==r["id"])}))
        }
        let mut source = json!({"take":id,"sheets":sheets,"previs":null,"proof":s.proof});
        if standalone {
            source["reviewMode"] = json!("standalone");
        } else {
            let staged = history
                .iter()
                .any(|r| r["kind"] == "previs_staged" && r["hash"] == preview["digest"]);
            source["previs"] = json!({"file":preview["file"],"sha256":preview["digest"],
                "frames":preview["frames"],"recorded":staged});
        }
        refs.push(source);
    }
    write_json(
        dir,
        "편집_타임라인.json",
        json!({"stamp":plan.stamp,"edit":plan.edit,"fps":24,"cuts":cuts,"sources":plan.provenance()}),
    )?;
    write_json(dir, "모델과_검수.json", json!(models))?;
    write_json(dir, "시트와_프리비즈.json", json!(refs))?;

    md.push_str("\n## 연출과 선택 근거\n\n");
    let mut versions = vec![];
    let mut used = std::collections::BTreeSet::new();
    for s in plan.sources.values() {
        let t = &s.take;
        if s.adapter == "camera" {
            writeln!(md,"### {}\n\n- 촬영 원본 직접 확인 · {}~{}프레임 · 생성 발행판과 비교 검수 없음\n- 원본 SHA-256 {}\n",field(&s.label),s.first,s.frames,t.hash).map_err(msg)?;
            continue;
        }
        let preview = &t.report["preview"];
        let sheet_count = items(&t.refs)?.len();
        let route = match s.adapter.as_str() {
            "manual_import" => "사용자가 가져온 영상",
            "web_bridge" => "브라우저 회수",
            "local_comfyui" => "로컬 도구",
            "mcp_cli" => "공식 도구",
            _ => "경로 미확인",
        };
        let review = if preview.is_null() {
            format!(
                "결과 영상 단독 검수 · 프리비즈 없음 · 사용 가능 구간 {}~{}프레임(끝 제외)",
                s.first, s.frames
            )
        } else {
            format!("프리비즈 {}프레임", preview["frames"])
        };
        writeln!(
            md,
            "### {} · {}\n\n- {} · {} · {}\n- 시트 {}건 · {}\n- 검수 후 잠금 · 원본 SHA-256 {}\n",
            field(&s.label),
            field(&t.code),
            field(&s.platform),
            field(&s.model),
            route,
            sheet_count,
            review,
            t.hash
        )
        .map_err(msg)?;
        let mut next = Some(t.version.clone());
        while let Some(version) = next.take() {
            if !used.insert(version.clone()) {
                break;
            }
            let mut q=db.prepare("SELECT parent_version_id,version_no,raw_text,diff_from_parent_json,change_summary_line,target_model,target_platform,created_at,preflight_report_json
                FROM prompt_versions WHERE id=? AND scene_id=?").map_err(msg)?;
            let mut rows = q.query(params![version, t.scene]).map_err(msg)?;
            let row = rows.next().map_err(msg)?.ok_or(CHANGED)?;
            next = row.get(0).map_err(msg)?;
            let no: u32 = row.get(1).map_err(msg)?;
            let previous: Option<String> = row.get(3).map_err(msg)?;
            let line: String = row.get(4).map_err(msg)?;
            let report: Value =
                serde_json::from_str(&row.get::<_, String>(8).map_err(msg)?).map_err(msg)?;
            let check = history
                .iter()
                .find(|e| e["kind"] == "prompt_versioned" && e["target"] == version);
            let ok = string(&report["file"])
                .and_then(|rel| resolve(&plan.root, rel))
                .and_then(|p| file_hash(&p))
                .is_ok_and(|h| check.is_some_and(|e| e["hash"] == h));
            writeln!(
                md,
                "- v{no} · {} · {}",
                field(&line),
                if ok {
                    "발행 원문 일치"
                } else {
                    "발행 원문 미확인"
                }
            )
            .map_err(msg)?;
            versions.push(json!({"id":version,"number":no,"parent":next,"scene":t.scene,"summary":line,
                "raw":row.get::<_,String>(2).map_err(msg)?,"delta":previous.map(|v|serde_json::from_str::<Value>(&v)).transpose().map_err(msg)?,
                "model":row.get::<_,String>(5).map_err(msg)?,"platform":row.get::<_,String>(6).map_err(msg)?,
                "time":row.get::<_,i64>(7).map_err(msg)?,"verified":ok,"file":report["file"],"sha256":check.map(|e|&e["hash"])}));
        }
        md.push('\n');
    }
    write_json(dir, "발행판과_변경점.json", json!(versions))?;
    md.push_str("## 편집과 납품\n\n");
    let corrected = plan
        .edit
        .clips
        .iter()
        .map(|c| c.patches.len())
        .sum::<usize>();
    writeln!(
        md,
        "- 음성 구간 교체 {corrected}건 · 자막은 한국어, 영어, 일본어 순으로 기록합니다."
    )
    .map_err(msg)?;
    for (key, name) in [
        ("preview", "가편집 영상"),
        ("final", "최종 영상"),
        ("verify", "대본 대조"),
        ("exchange", "외부 편집본"),
    ] {
        let status = match prior[key]["hash"].as_str() {
            Some(h) if ready(&plan.root, prior, key, h).is_ok() => {
                format!("{} · SHA-256 {h}", field(string(&prior[key]["file"])?))
            }
            _ => "파일 미확인".into(),
        };
        writeln!(md, "- {name} · {status}").map_err(msg)?;
    }
    let stt = match prior["verify"]["matched"].as_bool() {
        Some(true) => "일치",
        Some(false) => "불일치",
        None => "미실시",
    };
    let heard = if prior["listen"].is_null() {
        "미확인"
    } else {
        "사용자 확인"
    };
    writeln!(md, "- 자동 전사와 대본 · {stt}\n- 직접 청취 · {heard}\n").map_err(msg)?;
    write_json(
        dir,
        "출력과_대사.json",
        json!({"preview":prior["preview"],"final":prior["final"],"verify":prior["verify"],"listen":prior["listen"],"exchange":prior["exchange"]}),
    )?;
    md.push_str("## 근거 파일\n\n");
    writeln!(md,"- 제작_이력.json에 작업 시각과 주체, 대상, 원본 해시를 시간순으로 기록했습니다. 총 {}건입니다.",history.len()).map_err(msg)?;
    md.push_str("- 편집_타임라인.json은 원본 구간과 대사, 자막, 오디오 설정을 담습니다.\n- 기획과_대본.json, 시트와_프리비즈.json, 발행판과_변경점.json, 모델과_검수.json, 출력과_대사.json에서 단계별 근거를 확인할 수 있습니다.\n- 외부에서 가져온 영상의 모델은 연결한 발행판 기준입니다. 서비스에서의 실행을 별도로 증명하지 않습니다.\n- 시각은 유닉스 밀리초로 기록합니다. 파일목록.json에서 이 묶음의 SHA-256을 대조할 수 있습니다.\n");
    write_json(dir, "제작_이력.json", json!(history))?;
    if protected(&md) {
        return Err("소명자료에 공개할 수 없는 정보가 있습니다.".into());
    }
    write_new(&dir.join("저작권_소명자료.md"), md.as_bytes())?;
    Ok(
        json!({"events":history.len(),"versions":versions.len(),"documents":docs.len(),"sources":refs.len()}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_omits_private_paths_and_contact_text() {
        let mut data = json!({"text":["기획","file:///private/tmp/abc","/Volumes/Work/test","writer@example.invalid"]});
        cleanse(&mut data);
        assert_eq!(data["text"][0], "기획");
        assert!(data["text"].as_array().unwrap()[1..]
            .iter()
            .all(|v| v == "[민감 정보 제외]"));
    }
}
