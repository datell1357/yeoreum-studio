//! Historical final outputs are selected by immutable project audit ID, never by a caller's path.
use super::*;

const WRONG: &str = "현재 편집과 일치하는 출력본이 아닙니다. 이전 출력본을 다시 확인하세요.";
const MAIN: &str = "최종.mp4";

#[derive(serde::Serialize, PartialEq, Debug)]
pub(super) struct Edition {
    pub id: i64,
    pub(super) rev: i64,
    pub(super) time: i64,
    pub hash: String,
    pub(super) file: String,
    pub(super) frames: u32,
    #[serde(skip)]
    pub manifest: Value,
    #[serde(skip)]
    pub(super) stamp: String,
}

fn matching(db: &Connection, project: &str, plan: &Plan, id: Option<i64>) -> Res<Vec<Edition>> {
    history(db, project, plan, id, false)
}

// Presentation only. Access to the selected movie always goes through
// Edition::select with a verified plan, including for comparisons.
pub(super) fn comparable(db: &Connection, project: &str, plan: &Plan) -> Res<Vec<Edition>> {
    history(db, project, plan, None, true)
}

fn history(
    db: &Connection,
    project: &str,
    plan: &Plan,
    id: Option<i64>,
    comparisons: bool,
) -> Res<Vec<Edition>> {
    let mut q = db
        .prepare(
            "SELECT id, created_at, target_id, artifact_sha256, json_extract(payload_json,'$.rev'),
                json_extract(payload_json,'$.manifest'), json_extract(payload_json,'$.frames'),
                json_extract(payload_json,'$.stamp')
         FROM audit_events
         WHERE project_id=?1 AND event_type='timeline_exported' AND step_no=6
           AND json_extract(payload_json,'$.kind')='final'
           AND json_type(payload_json,'$.frames')='integer'
           AND ((json_extract(payload_json,'$.stamp')=?2 AND json_extract(payload_json,'$.frames')=?3)
              OR (?5 AND json_extract(payload_json,'$.stamp')<>?2
                  AND json_extract(payload_json,'$.timeline.aspect')=?6
                  AND json_extract(payload_json,'$.timeline.size')=?7
                  AND json_extract(payload_json,'$.frames') BETWEEN 1 AND 86400))
           AND json_extract(payload_json,'$.file')=target_id
           AND json_type(payload_json,'$.manifest')='object'
           AND artifact_sha256 IS NOT NULL AND (?4 IS NULL OR id=?4)
         ORDER BY id DESC",
        )
        .map_err(msg)?;
    let frames = plan.edit.frames();
    let mut rows = q
        .query(params![
            project,
            plan.stamp,
            frames,
            id,
            comparisons,
            plan.edit.aspect,
            plan.edit.size
        ])
        .map_err(msg)?;
    let mut entries = vec![];
    while let Some(r) = rows.next().map_err(msg)? {
        let file: String = r.get(2).map_err(msg)?;
        let hash: String = r.get(3).map_err(msg)?;
        let manifest: Value =
            serde_json::from_str(r.get_ref(5).map_err(msg)?.as_str().map_err(msg)?).map_err(msg)?;
        let pieces: Vec<_> = file.split('/').collect();
        if !matches!(pieces.as_slice(), [slot, dir, MAIN] if *slot == ws::SLOTS[5] && knowledge::valid_part(dir))
            || !digest(&hash)
            || !manifest["hash"].as_str().is_some_and(digest)
            || !matches!(manifest["count"].as_u64(), Some(1..=4))
        {
            continue;
        }
        entries.push(Edition {
            id: r.get(0).map_err(msg)?,
            time: r.get(1).map_err(msg)?,
            rev: r.get(4).map_err(msg)?,
            file,
            hash,
            frames: r.get(6).map_err(msg)?,
            stamp: r.get(7).map_err(msg)?,
            manifest,
        });
    }
    Ok(entries)
}

pub(super) fn list(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Value> {
    let plan = Plan::load(db, w, project, rev)?;
    Ok(json!(matching(db, project, &plan, None)?))
}

impl Edition {
    pub fn select(db: &Connection, project: &str, plan: &Plan, id: i64, hash: &str) -> Res<Self> {
        matching(db, project, plan, Some(id))?
            .pop()
            .filter(|e| e.hash == hash)
            .ok_or_else(|| WRONG.into())
    }

    pub fn origin(&self) -> Value {
        json!({"id":self.id,"rev":self.rev,"hash":self.hash})
    }

    fn files(&self, root: &Path, rel: &str) -> Res<Vec<String>> {
        let table = intact(
            root,
            &json!({"file":rel,"hash":self.hash,"manifest":self.manifest}),
        )?;
        let mut names = vec![];
        for name in table.as_object().ok_or(TAMPER)?.keys() {
            if name == MAIN {
                continue;
            }
            if !matches!(name.as_str(), "자막.ko.srt" | "자막.en.srt" | "자막.ja.srt") {
                return Err(TAMPER.into());
            }
            names.push(name.clone())
        }
        Ok(names)
    }

    pub(super) fn checked_path(&self, plan: &Plan) -> Res<(PathBuf, Vec<String>)> {
        let captions = self.files(&plan.root, &self.file)?;
        Ok((resolve(&plan.root, &self.file)?, captions))
    }

    pub fn frame(&self, plan: &Plan, index: u32) -> Res<Value> {
        if index >= self.frames {
            return Err(DENIED.into());
        }
        self.files(&plan.root, &self.file)?;
        let path = resolve(&plan.root, &self.file)?;
        let image = asset_watcher::preview_at(&path, true, Some(index))?;
        self.files(&plan.root, &self.file)?;
        Ok(json!(image))
    }

    pub fn copy_to(&self, ctx: &render::Job, plan: &Plan, out: &Path) -> Res<Vec<String>> {
        let captions = self.files(&plan.root, &self.file)?;
        let source = resolve(&plan.root, &self.file)?;
        let folder = source.parent().ok_or(DENIED)?;
        let mut buf = vec![0; 256 * 1024];
        for name in std::iter::once(MAIN).chain(captions.iter().map(String::as_str)) {
            let mut input = knowledge::file(&resolve(folder, name)?)?;
            let mut target = fs::File::create_new(out.join(name)).map_err(msg)?;
            loop {
                ctx.check()?;
                let n = input.read(&mut buf).map_err(msg)?;
                if n == 0 {
                    break;
                }
                target.write_all(&buf[..n]).map_err(msg)?;
            }
        }
        Ok(captions)
    }

    pub fn confirm(&self, db: &Connection, project: &str, plan: &Plan, out: &Path) -> Res<()> {
        if Self::select(db, project, plan, self.id, &self.hash)? != *self {
            return Err(CHANGED.into());
        }
        self.files(&plan.root, &self.file)?;
        let captions = self.files(out, MAIN)?;
        if fs::read_dir(out).map_err(msg)?.count() != captions.len() + 2 {
            return Err(TAMPER.into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, Connection, Plan, Edition) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let dir = root.join("06_최종/최종_v003_123");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(MAIN), b"approved").unwrap();
        fs::write(dir.join("자막.ko.srt"), b"srt").unwrap();
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE audit_events(id INTEGER PRIMARY KEY,project_id TEXT, step_no INTEGER, actor TEXT, event_type TEXT, target_id TEXT, summary_ko TEXT, payload_json TEXT, artifact_sha256 TEXT,created_at INTEGER);
         CREATE TABLE docs(project_id TEXT,k TEXT,v TEXT,rev INTEGER,PRIMARY KEY(project_id,k));").unwrap();
        let value = json!({"aspect":"9:16","size":480,"burn":true,"clips":[{
            "take":"one","start":12,"end":56,"script":"","captions":["","",""],"volume":100,"level":100,"patches":[]
        }]});
        let plan = Plan {
            root,
            title: "작품".into(),
            stamp: ws::sha(value.to_string().as_bytes()),
            edit: serde_json::from_value(value.clone()).unwrap(),
            sources: Default::default(),
            sounds: Default::default(),
        };
        storage::cas(&db, "episode", DOC, &json!({"timeline":value}), 0).unwrap();
        let rel = "06_최종/최종_v003_123/최종.mp4";
        let hash = ws::sha(b"approved");
        let payload = json!({"rev":3,"file":rel,"stamp":plan.stamp,"kind":"final","frames":44,"manifest":manifest(&dir).unwrap()});
        for (project, kind, stamp) in [
            ("episode", "final", &plan.stamp),
            ("other", "final", &plan.stamp),
            ("episode", "preview", &plan.stamp),
            ("episode", "final", &ws::sha(b"changed")),
        ] {
            let mut v = payload.clone();
            v["kind"] = json!(kind);
            v["stamp"] = json!(stamp);
            storage::audit(
                &db,
                project,
                "timeline_exported",
                rel,
                "발행",
                &v,
                Some(&hash),
            )
            .unwrap();
        }
        let e = Edition::select(&db, "episode", &plan, 1, &hash).unwrap();
        (temp, db, plan, e)
    }

    #[test]
    fn restricts_history_by_project_edit_kind_and_digest() {
        let (_tmp, db, plan, e) = fixture();
        assert_eq!(matching(&db, "episode", &plan, None).unwrap(), vec![e]);
        let hash = ws::sha(b"approved");
        for id in [2, 3, 4, 5] {
            assert!(Edition::select(&db, "episode", &plan, id, &hash).is_err());
        }
        assert!(Edition::select(&db, "episode", &plan, 1, &ws::sha(b"other")).is_err());
        let mut req = json!({"kind":"redeliver","id":1,"rev":4,"hash":hash,"approved":true});
        assert!(serde_json::from_value::<Request>(req.clone()).is_ok());
        req["path"] = json!("custom");
        assert!(serde_json::from_value::<Request>(req).is_err());
    }

    #[test]
    fn other_lengths_need_the_snapshot_and_are_never_deliverable() {
        let (_tmp, db, plan, e) = fixture();
        let history = || comparable(&db, "episode", &plan).unwrap();
        assert_eq!(history().len(), 1);
        db.execute_batch(
            "UPDATE audit_events SET payload_json=json_set(payload_json,'$.frames',56,
               '$.timeline',json_object('aspect','9:16','size',480)) WHERE id=4;",
        )
        .unwrap();
        let rows = history();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].id, rows[0].frames), (4, 56));
        assert!(Edition::select(&db, "episode", &plan, 4, &e.hash).is_err());
        assert_eq!(matching(&db, "episode", &plan, None).unwrap(), vec![e]);
        for invalid in [
            "'$.timeline.size',720",
            "'$.timeline.aspect','16:9'",
            "'$.frames',0",
            "'$.frames',86401",
        ] {
            db.execute_batch(&format!(
                "UPDATE audit_events SET payload_json=json_set(payload_json,
                '$.timeline.size',480,'$.timeline.aspect','9:16','$.frames',56,{invalid}) WHERE id=4;"
            )).unwrap();
            assert_eq!(history().len(), 1);
        }
    }

    #[test]
    fn checks_both_sides_at_commit_and_rejects_shared_files() {
        let (_tmp, db, plan, e) = fixture();
        let src = plan.root.join(&e.file);
        let out = plan.root.join("staged");
        fs::create_dir(&out).unwrap();
        for name in [MAIN, "파일목록.json", "자막.ko.srt"] {
            fs::copy(src.with_file_name(name), out.join(name)).unwrap();
        }
        e.confirm(&db, "episode", &plan, &out).unwrap();
        fs::write(out.join("자막.ko.srt"), b"bad").unwrap();
        assert!(e.confirm(&db, "episode", &plan, &out).is_err());
        fs::write(out.join("자막.ko.srt"), b"srt").unwrap();
        fs::write(&src, b"modified").unwrap();
        assert!(e.confirm(&db, "episode", &plan, &out).is_err());
        fs::write(&src, b"approved").unwrap();
        fs::hard_link(&src, out.join("linked")).unwrap();
        assert!(e.files(&plan.root, &e.file).is_err());
    }

    #[test]
    fn a_new_final_never_inherits_listening_or_other_attestations() {
        let (_tmp, db, plan, e) = fixture();
        let old = json!({"stamp":plan.stamp,"hash":e.hash,"movie":e.hash});
        let first = json!({"final":old,"verify":old,"listen":old,"evidence":old,"preview":old});
        storage::cas(&db, "episode", OUTPUT, &first, 0).unwrap();
        assert_eq!(latest(&db, "episode").unwrap(), first);
        let new = json!({"stamp":plan.stamp,"hash":e.hash,"origin":e.origin()});
        save_receipt(&db, "episode", "final", &new).unwrap();
        assert_eq!(
            latest(&db, "episode").unwrap(),
            json!({"preview":old,"final":new})
        );
    }
}
