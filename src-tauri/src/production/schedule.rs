//! Episode dates and opt-in snapshots. Media, credentials and approvals have no restore path here.
use super::*;
use knowledge::{path_text, root_dir};
use serde::Serialize;

const BAD:&str="현재 작품의 원본 백업 파일과 위치를 확인하세요. 손상되거나 다른 작품의 백업은 복원할 수 없습니다.";
const DIR: &str = "작품, 위키, 에셋과 다른 작업실의 백업에 겹치지 않는 폴더를 고르세요.";
const BACKUP_ERROR: &str = "backup_error";
const MAX: u64 = 48 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    List,
    Status,
    Upsert {
        stamp: String,
        event: Event,
    },
    Folder,
    Disable,
    Backup,
    Restore {
        id: String,
        stamp: String,
        rev: i64,
        approved: bool,
    },
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Event {
    #[serde(default)]
    id: String,
    title: String,
    channel: String,
    date: i64,
    status: String,
    notes: String,
}
impl Event {
    fn validate(&self) -> Res<()> {
        let single = |s: &str, len| {
            !s.trim().is_empty() && s.chars().count() <= len && !s.chars().any(char::is_control)
        };
        if uuid::Uuid::parse_str(&self.id).is_err()
            || !single(&self.title, 100)
            || !single(&self.channel, 50)
            || !(946684800000..4102444800000).contains(&self.date)
            || !matches!(
                self.status.as_str(),
                "scheduled" | "published" | "cancelled"
            )
            || self.notes.chars().count() > 1000
            || self.notes.chars().any(|c| c.is_control() && c != '\n')
        {
            return Err("일정의 제목, 채널, 일시와 메모를 확인하세요.".into());
        }
        knowledge::ensure_safe(&serde_json::to_string(self).map_err(msg)?)
    }
    fn write(&self, db: &Connection, p: &str, project: &str) -> Res<()> {
        self.validate()?;
        let n=db.execute("INSERT INTO calendar_events(id,profile_id,project_id,title,channel,scheduled_at,status,notes) VALUES(?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET title=excluded.title,channel=excluded.channel,scheduled_at=excluded.scheduled_at,status=excluded.status,notes=excluded.notes
            WHERE calendar_events.profile_id=excluded.profile_id AND calendar_events.project_id=excluded.project_id",
            params![self.id,p,project,self.title,self.channel,self.date,self.status,self.notes]).map_err(msg)?;
        if n != 1 {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}
fn events(db: &Connection, p: &str, project: &str) -> Res<Vec<Event>> {
    let mut q=db.prepare("SELECT id,title,channel,scheduled_at,status,coalesce(notes,'') FROM calendar_events WHERE profile_id=? AND project_id=? ORDER BY scheduled_at,id").map_err(msg)?;
    let rows = q
        .query_map([p, project], |r| {
            Ok(Event {
                id: r.get(0)?,
                title: r.get(1)?,
                channel: r.get(2)?,
                date: r.get(3)?,
                status: r.get(4)?,
                notes: r.get(5)?,
            })
        })
        .map_err(msg)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(msg)
}
fn stamp(rows: &[Event]) -> Res<String> {
    Ok(ws::sha(&serde_json::to_vec(rows).map_err(msg)?))
}
fn upsert(db: &mut Connection, p: &str, project: &str, expected: &str, mut e: Event) -> Res<()> {
    let tx = db.transaction().map_err(msg)?;
    let rows = events(&tx, p, project)?;
    if stamp(&rows)? != expected {
        return Err(CHANGED.into());
    }
    if e.id.is_empty() {
        if rows.len() >= 2000 {
            return Err("작품당 최대 2,000개까지 일정을 등록할 수 있습니다.".into());
        }
        e.id = uid();
    } else if !rows.iter().any(|row| row.id == e.id) {
        return Err(CHANGED.into());
    }
    e.title = e.title.trim().to_owned();
    e.channel = e.channel.trim().to_owned();
    e.write(&tx, p, project)?;
    storage::audit(
        &tx,
        project,
        "calendar_changed",
        &e.id,
        "업로드 일정 변경",
        &json!({"date":e.date,"status":e.status}),
        Some(&ws::sha(&serde_json::to_vec(&e).map_err(msg)?)),
    )?;
    tx.commit().map_err(msg)
}

fn directory(db: &Connection, p: &str, path: &Path) -> Res<PathBuf> {
    let dir = root_dir(path)?;
    if path_text(&dir) != path_text(path) {
        return Err(DIR.into());
    }
    for row in ws::profiles(db)? {
        let peer = ws::by_id(db, row["id"].as_str())?.ok_or(CHANGED)?;
        let other = peer.backup_dir.iter().filter(|_| peer.id != p);
        if [&peer.works_root, &peer.wiki_root, &peer.assets_root]
            .into_iter()
            .chain(other)
            .any(|r| dir.starts_with(r) || r.starts_with(&dir))
        {
            return Err(DIR.into());
        }
    }
    Ok(dir)
}
#[cfg(not(feature = "app-qa"))]
fn pick() -> Res<Option<PathBuf>> {
    Ok(rfd::FileDialog::new()
        .set_title("편집 상태와 일정의 자동 백업 폴더")
        .pick_folder())
}
#[cfg(feature = "app-qa")]
fn pick() -> Res<Option<PathBuf>> {
    let dir = crate::qa::folder().map_err(msg)?.join("백업");
    if !dir.exists() {
        fs::create_dir(&dir).map_err(msg)?
    }
    Ok(Some(dir))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    format: u32,
    profile: String,
    project: String,
    title: String,
    body: Value,
    events: Vec<Event>,
}
struct Record {
    id: String,
    path: PathBuf,
    hash: String,
    time: i64,
    bytes: i64,
}
fn records(db: &Connection, p: &str, project: &str, dir: &Path, limit: i64) -> Res<Vec<Record>> {
    let mut q=db.prepare("SELECT id,snapshot_path,sha256,created_at,size_bytes FROM backup_snapshots
        WHERE profile_id=? AND substr(id,1,length(?2))=?2 AND substr(snapshot_path,1,length(?3))=?3 ORDER BY created_at DESC,rowid DESC LIMIT ?4").map_err(msg)?;
    let rows = q
        .query_map(
            params![
                p,
                format!("{project}_"),
                format!("{}/", dir.display()),
                limit
            ],
            |r| {
                Ok(Record {
                    id: r.get(0)?,
                    path: PathBuf::from(r.get::<_, String>(1)?),
                    hash: r.get(2)?,
                    time: r.get(3)?,
                    bytes: r.get(4)?,
                })
            },
        )
        .map_err(msg)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(msg)
}
impl Record {
    fn verified(&self, dir: &Path) -> Res<Vec<u8>> {
        let path = resolve(dir, &format!("{}.json", self.id)).map_err(|_| BAD)?;
        if self.path != path {
            return Err(BAD.into());
        }
        let data = read_blob(&path, MAX).map_err(|_| BAD)?;
        if data.len() as i64 != self.bytes || ws::sha(&data) != self.hash {
            return Err(BAD.into());
        }
        Ok(data)
    }
}
fn snapshot(db: &Connection, w: &Workspace, project: &str, mode: &str) -> Res<()> {
    let p = &w.profile;
    let dir = directory(
        db,
        &p.id,
        p.backup_dir
            .as_deref()
            .ok_or("백업할 폴더를 먼저 선택하세요.")?,
    )?;
    let data = serde_json::to_vec(&Snapshot {
        format: 1,
        profile: p.id.clone(),
        project: project.into(),
        title: w.project(project)?.title.clone(),
        body: storage::doc(db, project, DOC)?["value"].take(),
        events: events(db, &p.id, project)?,
    })
    .map_err(msg)?;
    if data.len() as u64 > MAX {
        return Err("백업 크기 한도를 초과했습니다.".into());
    }
    knowledge::ensure_safe(std::str::from_utf8(&data).map_err(msg)?)?;
    let hash = ws::sha(&data);
    if mode == "auto"
        && records(db, &p.id, project, &dir, 1)?
            .first()
            .is_some_and(|r| r.hash == hash && r.verified(&dir).is_ok())
    {
        return Ok(());
    }
    let id = format!("{project}_{mode}_{}", uid());
    let file = resolve(&dir, &format!("{id}.json"))?;
    write_new(&file, &data)?;
    db.execute("INSERT INTO backup_snapshots(id,profile_id,snapshot_path,sha256,created_at,size_bytes) VALUES(?,?,?,?,?,?)",
        params![id,p.id,file.to_str().ok_or(DIR)?,hash,now(),data.len() as i64]).map_err(msg)?;
    Ok(())
}

fn mark(db: &Connection, project: &str, failed: bool) -> Res<()> {
    let doc = storage::doc(db, project, BACKUP_ERROR)?;
    if doc["value"].as_bool().unwrap_or(false) != failed {
        storage::cas(
            db,
            project,
            BACKUP_ERROR,
            &json!(failed),
            doc["rev"].as_i64().ok_or(CHANGED)?,
        )?;
    }
    Ok(())
}
pub(super) fn automatic(db: &Connection, w: &Workspace, project: &str) {
    if w.profile.backup_dir.is_some() {
        let result = snapshot(db, w, project, "auto");
        let _ = mark(db, project, result.is_err());
    }
}
pub(super) fn failed(db: &Connection, project: &str) -> Res<bool> {
    Ok(storage::doc(db, project, BACKUP_ERROR)?["value"] == true)
}
fn list(db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
    let p = &w.profile;
    let rows = events(db, &p.id, project)?;
    let mut history = vec![];
    if let Some(dir) = &p.backup_dir {
        for r in records(db, &p.id, project, dir, 100)? {
            history.push(json!({"id":r.id,"time":r.time,"bytes":r.bytes,"hash":r.hash,"before":r.id.contains("_before_")}));
        }
    }
    Ok(
        json!({"rev":storage::doc(db,project,DOC)?["rev"],"events":rows,"stamp":stamp(&rows)?,"folder":p.backup_dir,"backups":history,"error":p.backup_dir.is_some()&&failed(db,project)?}),
    )
}
// The project ledger is append-only. Keep scenes created after this snapshot.
fn retain_scenes(restored: &mut Value, active: &Value) -> Res<()> {
    if restored.is_null() || active.is_null() {
        return Ok(());
    }
    let blocks = restored["blocks"].as_array_mut().ok_or(BAD)?;
    for (i, b) in items(&active["blocks"])?.iter().enumerate() {
        if i == blocks.len() {
            blocks.push(b.clone());
            continue;
        }
        if blocks[i]["id"] != b["id"] {
            return Err(BAD.into());
        }
        let dest = blocks[i]["scenes"].as_array_mut().ok_or(BAD)?;
        for (j, s) in items(&b["scenes"])?.iter().enumerate() {
            if j == dest.len() {
                dest.push(s.clone())
            } else if dest[j]["id"] != s["id"] {
                return Err(BAD.into());
            }
        }
    }
    Ok(())
}
fn restore(
    db: &mut Connection,
    w: &mut Workspace,
    project: &str,
    id: &str,
    expected: &str,
    rev: i64,
) -> Res<()> {
    let p = &w.profile;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let folder = directory(&tx, &p.id, p.backup_dir.as_deref().ok_or(BAD)?)?;
    let r = records(&tx, &p.id, project, &folder, 100)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or(BAD)?;
    let mut data: Snapshot = serde_json::from_slice(&r.verified(&folder)?).map_err(|_| BAD)?;
    if data.format != 1
        || data.profile != p.id
        || data.project != project
        || data.events.len() > 2000
    {
        return Err(BAD.into());
    }
    let prior = storage::doc(&tx, project, DOC)?;
    if prior["rev"] != rev || stamp(&events(&tx, &p.id, project)?)? != expected {
        return Err(CHANGED.into());
    }
    retain_scenes(&mut data.body, &prior["value"])?;
    timeline::check_restore(&tx, w, project, &data.body)?;
    snapshot(&tx, w, project, "before")?;
    if !data.body.is_null() {
        let board = draft::board_for(&data.body)?;
        draft::write(&tx, w, project, rev, &data.body, &board)?;
    }
    tx.execute(
        "DELETE FROM calendar_events WHERE project_id=? AND profile_id=?",
        params![project, p.id],
    )
    .map_err(msg)?;
    for e in &data.events {
        e.write(&tx, &p.id, project)?
    }
    if stamp(&events(&tx, &p.id, project)?)? != stamp(&data.events)? {
        return Err(BAD.into());
    }
    storage::audit(
        &tx,
        project,
        "backup_restored",
        id,
        "편집 상태와 일정 복원",
        &json!({"events":data.events.len(),"draft":!data.body.is_null(),"time":r.time}),
        Some(&r.hash),
    )?;
    tx.commit().map_err(msg)?;
    w.disarm();
    w.invalidate();
    automatic(db, w, project);
    Ok(())
}
impl Backend {
    pub(super) fn schedule(&self, profile: &str, project: &str, request: Request) -> Res<Value> {
        let p = Some(profile);
        let selection = if matches!(request, Request::Folder) {
            self.production_scope(p, project, |_, _| Ok(()))?;
            pick()?
        } else {
            None
        };
        self.production_scope(p, project, |db, w| {
            match request {
                Request::List => {}
                Request::Status => {
                    return Ok(json!(
                        w.profile.backup_dir.is_some() && failed(db, project)?
                    ))
                }
                Request::Upsert { stamp, event } => {
                    upsert(db, profile, project, &stamp, event)?;
                    automatic(db, w, project)
                }
                Request::Folder | Request::Disable => {
                    if selection.is_none() && matches!(request, Request::Folder) {
                        return list(db, w, project);
                    }
                    let dir = selection
                        .map(|path| directory(db, profile, &path))
                        .transpose()?;
                    let previous = std::mem::replace(&mut w.profile.backup_dir, dir);
                    if let Err(e) = w.persist(db) {
                        w.profile.backup_dir = previous;
                        return Err(e);
                    }
                    if w.profile.backup_dir.is_some() {
                        automatic(db, w, project)
                    } else {
                        mark(db, project, false)?
                    }
                }
                Request::Backup => {
                    let result = snapshot(db, w, project, "manual");
                    mark(db, project, result.is_err())?;
                    result?;
                }
                Request::Restore {
                    id,
                    stamp,
                    rev,
                    approved,
                } => {
                    if !approved {
                        return Err("복원할 자료와 범위를 확인하세요.".into());
                    }
                    restore(db, w, project, &id, &stamp, rev)?;
                }
            }
            list(db, w, project)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn snapshots_are_scoped_and_recovery_preserves_live_state() {
        let tmp = tempfile::Builder::new()
            .prefix("studio-calendar-")
            .tempdir()
            .unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let mut db = storage::open(&root.join("qa.sqlite")).unwrap();
        let mut p = ws::blank(&db, &root, "영화관").unwrap();
        let folder = root.join("회차 백업");
        fs::create_dir(&folder).unwrap();
        p.backup_dir = Some(folder.clone());
        ws::store(&db, &p).unwrap();
        let mut input = ws::NewWork {
            title: "회차 경계".into(),
            area: String::new(),
            series: true,
            parent: None,
            summary: "서로 다른 편집판".into(),
        };
        let (a, _) = ws::create_project(&db, &p, &input).unwrap();
        input.parent = Some(a.clone());
        let (b, _) = ws::create_project(&db, &p, &input).unwrap();
        let mut w = Workspace::index(&db, p.clone()).unwrap();
        let mut other = ws::blank(&db, &root, "다른 작업실").unwrap();
        assert!(directory(&db, &other.id, &folder).is_err());
        let peer_dir = root.join("다른 백업");
        fs::create_dir(&peer_dir).unwrap();
        other.backup_dir = Some(peer_dir.clone());
        ws::store(&db, &other).unwrap();
        for blocked in [
            &root,
            &p.wiki_root,
            &p.assets_root,
            &p.works_root,
            &other.assets_root,
            &peer_dir,
        ] {
            assert!(directory(&db, &p.id, blocked).is_err());
        }
        let linked = root.join("연결된 폴더");
        symlink(&folder, &linked).unwrap();
        assert!(directory(&db, &p.id, &linked).is_err());

        let empty = stamp(&[]).unwrap();
        let rev = storage::doc(&db, &a, DOC).unwrap()["rev"].as_i64().unwrap();
        let event = Event {
            id: String::new(),
            title: "시사회".into(),
            channel: "상영관".into(),
            date: 1_800_000_000_000,
            status: "scheduled".into(),
            notes: String::new(),
        };
        upsert(&mut db, &p.id, &a, &empty, event.clone()).unwrap();
        snapshot(&db, &w, &a, "auto").unwrap();
        snapshot(&db, &w, &a, "auto").unwrap();
        let mut rows = records(&db, &p.id, &a, &folder, 10).unwrap();
        assert_eq!(rows.len(), 1);
        let record = rows.pop().unwrap();
        assert!(records(&db, &p.id, &b, &folder, 10).unwrap().is_empty());
        assert!(records(&db, &other.id, &a, &folder, 10).unwrap().is_empty());
        assert!(restore(&mut db, &mut w, &b, &record.id, &empty, rev).is_err());
        assert!(restore(&mut db, &mut w, &a, &record.id, &empty, rev).is_err());
        let current = stamp(&events(&db, &p.id, &a).unwrap()).unwrap();
        assert!(restore(&mut db, &mut w, &a, &record.id, &current, rev + 1).is_err());
        assert!(upsert(&mut db, &p.id, &a, &empty, event.clone()).is_err());
        let original = record.verified(&folder).unwrap();
        let outside = root.join("같은 내용.json");
        fs::rename(&record.path, &outside).unwrap();
        symlink(&outside, &record.path).unwrap();
        assert!(record.verified(&folder).is_err());
        assert!(restore(&mut db, &mut w, &a, &record.id, &current, rev).is_err());
        assert_eq!(fs::read(outside).unwrap(), original);
        assert_eq!(events(&db, &p.id, &a).unwrap().len(), 1);
        assert!(events(&db, &p.id, &b).unwrap().is_empty());
        assert_eq!(records(&db, &p.id, &a, &folder, 10).unwrap().len(), 1);
        automatic(&db, &w, &a);
        assert!(!failed(&db, &a).unwrap());
        assert_eq!(records(&db, &p.id, &a, &folder, 10).unwrap().len(), 2);
        w.profile.backup_dir = Some(root.join("없는 폴더"));
        automatic(&db, &w, &a);
        assert!(failed(&db, &a).unwrap());
        w.profile.backup_dir = Some(folder);
        automatic(&db, &w, &a);
        assert!(!failed(&db, &a).unwrap());
    }

    #[test]
    fn later_scenes_survive_and_conflicting_ids_do_not_merge() {
        let mut prior = json!({"blocks":[{"id":"one","scenes":[{"id":"a","name":"원본"}]}]});
        let active = json!({"blocks":[{"id":"one","scenes":[{"id":"a","name":"수정"},{"id":"b"}]},{"id":"two","scenes":[{"id":"c"}]}]});
        retain_scenes(&mut prior, &active).unwrap();
        assert_eq!(prior["blocks"][0]["scenes"][0]["name"], "원본");
        assert_eq!(prior["blocks"][0]["scenes"][1]["id"], "b");
        assert_eq!(prior["blocks"][1], active["blocks"][1]);
        prior["blocks"][0]["scenes"][0]["id"] = json!("x");
        assert!(retain_scenes(&mut prior, &active).is_err());
    }
}
