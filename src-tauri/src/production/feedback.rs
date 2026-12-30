//! Append only explicitly selected review notes. Repeated suggestions never activate a rule.
use super::*;
use std::collections::{BTreeMap, HashSet};
const PENDING: &str = "이미 처리한 교정이 있습니다. 승인 목록을 다시 여세요.";
const CONFLICT: &str = "기록 대상이 바뀌었습니다. 원문을 확인한 뒤 다시 시도하세요.";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    id: String,
    text: String,
    approve: bool,
}

fn timestamp(db: &Connection) -> Res<String> {
    db.query_row(
        "SELECT strftime('%Y-%m-%d %H:%M','now','localtime')",
        [],
        |r| r.get(0),
    )
    .map_err(msg)
}
fn monthly(time: &str) -> String {
    format!("raw/feedback/{}.md", &time[..7])
}
fn valid_monthly(path: &str) -> bool {
    let Some(s) = path
        .strip_prefix("raw/feedback/")
        .and_then(|s| s.strip_suffix(".md"))
    else {
        return false;
    };
    s.len() == 7
        && s.split_once('-').is_some_and(|(y, m)| {
            y.len() == 4
                && m.len() == 2
                && y.bytes().chain(m.bytes()).all(|c| c.is_ascii_digit())
                && ("01"..="12").contains(&m)
        })
}
fn label(kind: &str) -> &'static str {
    match kind {
        "keep" => "유지할 점",
        "ban" => "금지할 점",
        "direction" => "의도·방향",
        _ => "승격 후보",
    }
}
fn clean(s: &str) -> Res<String> {
    let text = knowledge::nfc(&s.split_whitespace().collect::<Vec<_>>().join(" "));
    if text.is_empty()
        || text.chars().count() > 600
        || text.contains(['<', '>'])
        || text.contains("](")
        || text.contains("![[")
        || text.contains("{{")
    {
        return Err("교정은 일반 텍스트 1~600자로 입력하세요.".into());
    }
    knowledge::ensure_safe(&text)?;
    Ok(text)
}
pub(super) fn propose(
    db: &Connection,
    project: &str,
    t: &takes::Take,
    v: &review::Verdict,
) -> Res<()> {
    let scores = &v.scores;
    let best = [
        ("원본 시트와의 일관성", scores.consistency),
        ("동작과 물리적 정합성", scores.reality_coherence),
        ("촬영 동선과 구도", scores.controllability),
    ]
    .into_iter()
    .max_by_key(|s| s.1)
    .ok_or(INVALID)?;
    let note = scores.notes.first();
    let issue = note
        .map(|n| format!("{:.2}초 · {}", n.frame as f64 / 24., n.text))
        .unwrap_or_else(|| "승인한 시트와 다른 인물이나 의상으로 바꾸지 않는다.".into());
    let intent = if !scores.comment.trim().is_empty() {
        scores.comment.clone()
    } else if v.status == "passed" {
        "채택한 화면의 구도와 장면 흐름을 다음 컷에 이어간다.".into()
    } else {
        "문제 시각을 먼저 확인하고 수정 전후를 같은 프레임으로 비교한다.".into()
    };
    let targets = json!([ws::STATUS, monthly(&timestamp(db)?)]).to_string();
    for (kind, line) in [
        (
            "keep",
            format!("다음 판에서 {} 항목을 우선 대조한다.", best.0),
        ),
        ("ban", issue),
        ("direction", intent),
    ] {
        let text = line.split_whitespace().collect::<Vec<_>>().join(" ");
        db.execute(
            "INSERT INTO pending_feedback VALUES(?,?,?,?,?,?,'pending',?)",
            params![uid(), project, t.id, kind, text, targets, now()],
        )
        .map_err(msg)?;
    }
    Ok(())
}
pub(super) fn queue(db: &Connection, project: &str) -> Res<Value> {
    let mut q=db.prepare("SELECT f.id,f.kind,f.summary_ko,f.source_take_id,b.code||'-'||s.code||' · v'||printf('%02d',v.version_no)||' · '||t.take_code,f.created_at,f.target_files_json FROM pending_feedback f JOIN takes t ON f.source_take_id=t.id JOIN prompt_versions v ON v.id=t.prompt_version_id JOIN scenes s ON s.id=t.scene_id JOIN blocks b ON b.id=s.block_id AND b.project_id=f.project_id WHERE f.project_id=? AND f.approval_state='pending' ORDER BY f.rowid DESC").map_err(msg)?;
    let mut rows = q.query([project]).map_err(msg)?;
    let mut result = vec![];
    while let Some(row) = rows.next().map_err(msg)? {
        let s = |i| row.get::<_, String>(i).map_err(msg);
        result.push(json!({"id":s(0)?,"kind":s(1)?,"label":label(&s(1)?),"text":s(2)?,"take":s(3)?,"code":s(4)?,"time":row.get::<_,i64>(5).map_err(msg)?,"targets":serde_json::from_str::<Value>(&s(6)?).map_err(msg)?}))
    }
    Ok(Value::Array(result))
}
struct Page {
    path: PathBuf,
    prior: Option<String>,
    body: String,
}
impl Page {
    fn load(root: &Path, rel: &str) -> Res<Self> {
        let mut parent = root.to_owned();
        let mut parts = rel.split('/').peekable();
        while let Some(dir) = parts.next() {
            if parts.peek().is_some() {
                parent = folder(&parent, dir)?
            }
        }
        let path = resolve(root, rel)?;
        let prior = if path.exists() {
            Some(knowledge::read(&path)?)
        } else {
            None
        };
        let body = prior.clone().unwrap_or_else(|| {
            if rel.contains("후보함") {
                "# 승격 후보함\n".into()
            } else {
                "# 검수 피드백\n".into()
            }
        });
        knowledge::ensure_safe(&body)?;
        Ok(Self { path, prior, body })
    }
    fn append(&mut self, id: &str, line: &str, work: bool) -> Res<()> {
        let tag = format!("<!-- studio-feedback {id} -->");
        if let Some(old) = self.body.lines().find(|s| s.contains(&tag)) {
            // A process may have stopped between the two file replacements.
            // Preserve its timestamp if the approved payload and marker match.
            let duplicate = old
                .strip_prefix("- ")
                .and_then(|s| s.strip_suffix(&format!(" {tag}")));
            let same = duplicate.is_some_and(|s| {
                s == line
                    || s.get(16..)
                        .is_some_and(|tail| tail.starts_with(" · ") && Some(tail) == line.get(16..))
            });
            if !same {
                return Err(CONFLICT.into());
            }
            return Ok(());
        }
        let mut pos = self.body.len();
        if work {
            let heading = "## 자가개선 로그";
            if let Some(i) = self.body.match_indices(heading).find_map(|(i, s)| {
                let tail = &self.body[i + s.len()..];
                ((i == 0 || self.body[..i].ends_with('\n'))
                    && (tail.is_empty() || tail.starts_with(['\n', '\r'])))
                .then_some(i + s.len())
            }) {
                if let Some(offset) = self.body[i..].find("\n## ") {
                    pos = i + offset;
                }
            } else {
                self.body.push_str(&format!("\n\n{heading}"));
                pos = self.body.len();
            }
        }
        let prefix = if self.body[..pos].ends_with('\n') {
            ""
        } else {
            "\n"
        };
        self.body
            .insert_str(pos, &format!("{prefix}- {line} {tag}\n"));
        Ok(())
    }
    fn write(&self) -> Res<String> {
        let hash = self.prior.as_ref().map(|s| ws::sha(s.as_bytes()));
        ws::write_atomic(&self.path, &self.body, hash.as_deref())
    }
    fn rollback(&self, hash: &str) -> Res<()> {
        if let Some(body) = &self.prior {
            ws::write_atomic(&self.path, body, Some(hash))?;
        } else if file_hash(&self.path)? == hash {
            fs::remove_file(&self.path).map_err(msg)?;
        } else {
            return Err(CONFLICT.into());
        }
        Ok(())
    }
}
fn candidate_path(w: &Workspace) -> String {
    if w.profile.wiki_root.join("wiki/persona").is_dir() {
        "wiki/persona/승격_후보함.md"
    } else {
        "persona/승격_후보함.md"
    }
    .into()
}
fn suggest(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
    kind: &str,
    text: &str,
) -> Res<()> {
    let n:u32=db.query_row("SELECT count(*) FROM pending_feedback WHERE project_id=? AND kind=? AND summary_ko=? AND approval_state='approved'",params![project,kind,text],|r|r.get(0)).map_err(msg)?;
    if n != 2 {
        return Ok(());
    }
    let rule = if kind == "ban" {
        "hard · 금지 조건을 검토한다"
    } else {
        "soft · 연출 지침으로 제안한다"
    };
    let candidate = format!("규칙 초안 · {rule} · {text}");
    let candidate = candidate.chars().take(600).collect::<String>();
    db.execute(
        "INSERT INTO pending_feedback VALUES(?,?,?,'rule_candidate',?,?,'pending',?)",
        params![
            uid(),
            project,
            id,
            candidate,
            json!([candidate_path(w)]).to_string(),
            now()
        ],
    )
    .map_err(msg)?;
    Ok(())
}

pub(super) fn decide(
    db: &mut Connection,
    w: &mut Workspace,
    project: &str,
    changes: Vec<Decision>,
) -> Res<Value> {
    if changes.is_empty() || changes.len() > 120 {
        return Err("반영할 교정을 선택하세요.".into());
    }
    let time = timestamp(db)?;
    let root = w.locate(db, Some(project))?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let mut pages: BTreeMap<String, Page> = BTreeMap::new();
    let mut seen = HashSet::new();
    for d in changes {
        if !seen.insert(d.id.clone()) {
            return Err(PENDING.into());
        }
        let (kind,id,code,stored):(String,String,String,String)=tx.query_row("SELECT f.kind,f.source_take_id,b.code||'-'||s.code||' · v'||printf('%02d',v.version_no)||' · '||t.take_code,f.target_files_json FROM pending_feedback f JOIN takes t ON f.source_take_id=t.id JOIN prompt_versions v ON v.id=t.prompt_version_id JOIN scenes s ON s.id=t.scene_id JOIN blocks b ON b.id=s.block_id AND b.project_id=f.project_id WHERE f.id=? AND f.project_id=? AND f.approval_state='pending'",params![d.id,project],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|_|PENDING)?;
        if !d.approve {
            tx.execute(
                "UPDATE pending_feedback SET approval_state='dismissed' WHERE id=?",
                [&d.id],
            )
            .map_err(msg)?;
            continue;
        }
        let text = clean(&d.text)?;
        let work = w.project(project)?;
        let episode = work
            .episode_code
            .as_ref()
            .map_or_else(String::new, |ep| format!(" · {ep}"));
        let line = format!(
            "{time} · {}{episode} · {code} · {} · {text}",
            work.title,
            label(&kind)
        );
        // Never silently switch the destination after the approval screen is opened.
        // A proposal belongs to its review month even when approved the next month.
        let targets: Vec<String> = serde_json::from_str(&stored).map_err(msg)?;
        if kind == "rule_candidate" {
            if targets != [candidate_path(w)] {
                return Err(CONFLICT.into());
            }
        } else if targets.len() != 2 || targets[0] != ws::STATUS || !valid_monthly(&targets[1]) {
            return Err(CONFLICT.into());
        }
        for rel in &targets {
            let work = rel == ws::STATUS;
            if !pages.contains_key(rel) {
                pages.insert(
                    rel.clone(),
                    Page::load(if work { &root } else { &w.profile.wiki_root }, rel)?,
                );
            }
            pages
                .get_mut(rel)
                .ok_or(CONFLICT)?
                .append(&d.id, &line, work)?;
        }
        tx.execute("UPDATE pending_feedback SET approval_state='approved',summary_ko=?,target_files_json=? WHERE id=?",params![text,json!(targets).to_string(),d.id]).map_err(msg)?;
        if kind != "rule_candidate" {
            suggest(&tx, w, project, &id, &kind, &text)?;
        }
        storage::audit(
            &tx,
            project,
            "feedback_approved",
            &d.id,
            label(&kind),
            &json!({"take":id,"targets":targets}),
            Some(&ws::sha(text.as_bytes())),
        )?;
    }
    if let Some(page) = pages.get(ws::STATUS) {
        w.check_save(&tx, project, ws::STATUS, &page.body)?
    }
    let mut wrote = vec![];
    let result = (|| -> Res<()> {
        for (rel, page) in &pages {
            let hash = page.write()?;
            wrote.push((page, hash.clone()));
            w.writes.mark(&page.path, hash);
            if rel != ws::STATUS {
                w.wiki.update(rel)?
            }
        }
        tx.commit().map_err(msg)
    })();
    if let Err(error) = result {
        let mut conflict = false;
        for (page, hash) in wrote.into_iter().rev() {
            conflict |= page.rollback(&hash).is_err()
        }
        for rel in pages.keys().filter(|s| *s != ws::STATUS) {
            w.wiki.update(rel)?
        }
        return Err(if conflict { CONFLICT.into() } else { error });
    }
    if !pages.is_empty() {
        w.invalidate();
        w.projects = ws::scan_projects(db, &w.profile)?
    }
    Ok(json!({"pending":queue(db,project)?,"files":pages.keys().collect::<Vec<_>>()}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_retry_after_interrupted_write_keeps_the_original_time() {
        let tmp = tempfile::Builder::new()
            .prefix("studio-review-")
            .tempdir()
            .unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let file = root.join("상태.md");
        fs::write(&file, "# 작업\n## 자가개선 로그\n\n## 다음 장\n본문\n").unwrap();
        let mut page = Page::load(&root, "상태.md").unwrap();
        let line = "2026-12-29 23:58 · 작품 · T001 · 유지할 점 · 동선";
        page.append("one", line, true).unwrap();
        page.write().unwrap();
        let mut again = Page::load(&root, "상태.md").unwrap();
        again
            .append("one", &line.replace("23:58", "23:59"), true)
            .unwrap();
        assert_eq!(page.body, again.body);
        assert!(again
            .append("one", &line.replace("동선", "시간"), true)
            .is_err());
        assert!(page.body.find("T001").unwrap() < page.body.find("## 다음").unwrap());
        assert_eq!(page.body.matches("studio-feedback").count(), 1);
    }
    #[test]
    fn concurrent_edits_are_preserved_and_prior_writes_recover() {
        let tmp = tempfile::Builder::new()
            .prefix("studio-review-")
            .tempdir()
            .unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let file = root.join("상태.md");
        fs::write(&file, "원본\n").unwrap();
        let mut first = Page::load(&root, "상태.md").unwrap();
        let mut stale = Page::load(&root, "상태.md").unwrap();
        first.append("good", "원본 방향", true).unwrap();
        stale.append("other", "외부 변경", true).unwrap();
        let hash = first.write().unwrap();
        assert!(stale.write().is_err());
        assert_eq!(knowledge::read(&file).unwrap(), first.body);
        first.rollback(&hash).unwrap();
        assert_eq!(knowledge::read(&file).unwrap(), "원본\n");
        let hash = first.write().unwrap();
        fs::write(&file, "새로 편집한 내용").unwrap();
        assert!(first.rollback(&hash).is_err());
        assert_eq!(knowledge::read(&file).unwrap(), "새로 편집한 내용");
        let new_page = Page::load(&root, "raw/feedback/month.md").unwrap();
        let hash = new_page.write().unwrap();
        new_page.rollback(&hash).unwrap();
        assert!(!new_page.path.exists());
        assert!(valid_monthly("raw/feedback/2026-12.md"));
        for path in [
            "raw/feedback/2026-13.md",
            "raw/feedback/../2026-12.md",
            "persona/2026-12.md",
        ] {
            assert!(!valid_monthly(path))
        }
        for text in [
            "  ",
            "<tag>",
            "[이동](file:///tmp)",
            "![[참조]]",
            "{{내부}}",
        ] {
            assert!(clean(text).is_err())
        }
    }
}
