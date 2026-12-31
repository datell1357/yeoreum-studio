//! Frame-anchored, local notes. An annotation never updates production, delivery or take approvals.
use super::*;
use editions::Edition;
use serde::Serialize;
use std::collections::BTreeMap;

const CONFLICT: &str = "메모 목록이 바뀌었습니다. 다시 읽고 확인하세요.";
const RANGE: &str = "발행본 안에서 시작과 끝 프레임을 확인하세요.";

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct Reference {
    id: i64,
    hash: String,
}
impl Reference {
    fn matches(&self, row: &Edition) -> bool {
        self.id == row.id && self.hash == row.hash
    }
}

#[derive(Deserialize, Serialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Category {
    Picture,
    Sound,
    Captions,
    Other,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Frame {
    rev: i64,
    current: Reference,
    source: Reference,
    start: u32,
    end: u32,
    index: u32,
    choice: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Add {
    rev: i64,
    cursor: i64,
    current: Reference,
    source: Reference,
    start: u32,
    end: u32,
    category: Category,
    text: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    Edit { category: Category, text: String },
    Resolve {},
    Reopen {},
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    rev: i64,
    cursor: i64,
    current: Reference,
    id: i64,
    change: Change,
}

// Each new event retains its exact source. Only text, category and resolution are editable.
#[derive(Deserialize, Serialize)]
struct Note {
    source: Reference,
    rev: i64,
    stamp: String,
    start: u32,
    end: u32,
    category: Category,
    text: String,
    resolved: Option<i64>,
}

fn content(raw: &str) -> Res<String> {
    let text = raw.trim();
    if text.is_empty()
        || text.chars().count() > 500
        || raw.chars().any(|c| c.is_control() && c != '\n')
    {
        return Err("검토 내용을 1~500자로 입력하세요.".into());
    }
    knowledge::ensure_safe(text)?;
    Ok(text.to_owned())
}

impl Note {
    fn status(&self, current: Option<i64>) -> &'static str {
        match self.resolved {
            None => "open",
            Some(id) if Some(id) == current => "done",
            _ => "recheck",
        }
    }

    fn change(&mut self, change: Change, current: i64) -> Res<&'static str> {
        match change {
            Change::Edit { category, text } => {
                let text = content(&text)?;
                if category == self.category && text == self.text {
                    return Err("바뀐 내용이 없습니다.".into());
                }
                self.category = category;
                self.text = text;
                self.resolved = None;
                Ok("검토 메모 수정")
            }
            Change::Resolve {} if self.resolved != Some(current) => {
                self.resolved = Some(current);
                Ok("검토 메모 해결")
            }
            Change::Reopen {} if self.resolved.is_some() => {
                self.resolved = None;
                Ok("검토 메모 다시 열기")
            }
            _ => Err(CONFLICT.into()),
        }
    }
}

struct Journal {
    cursor: i64,
    notes: BTreeMap<i64, (i64, Note)>,
}

impl Journal {
    fn read(db: &Connection, project: &str) -> Res<Self> {
        let mut q = db
            .prepare(
                "SELECT id, created_at, event_type, payload_json FROM audit_events
             WHERE project_id=?1 AND target_id=?1 AND step_no=6
               AND event_type IN ('review_note_added','review_note_updated') ORDER BY id",
            )
            .map_err(msg)?;
        let mut rows = q.query([project]).map_err(msg)?;
        let mut notes = BTreeMap::new();
        let mut cursor = 0;
        while let Some(r) = rows.next().map_err(msg)? {
            cursor = r.get(0).map_err(msg)?;
            let time = r.get(1).map_err(msg)?;
            let kind: String = r.get(2).map_err(msg)?;
            let raw: String = r.get(3).map_err(msg)?;
            let mut event: Value = serde_json::from_str(&raw).map_err(msg)?;
            let id = if kind == "review_note_added" {
                cursor
            } else {
                event["id"]
                    .as_i64()
                    .filter(|id| notes.contains_key(id))
                    .ok_or(CHANGED)?
            };
            let note: Note = serde_json::from_value(event["note"].take()).map_err(msg)?;
            notes.insert(id, (time, note));
        }
        Ok(Self { cursor, notes })
    }

    fn list(&self, context: Option<&Context>) -> Value {
        fn row(e: &Edition) -> Value {
            json!({"id":e.id,"hash":e.hash,"rev":e.rev,"time":e.time,"frames":e.frames})
        }
        let current = context.map(Context::current);
        let editions: Vec<_> = context
            .into_iter()
            .flat_map(|c| c.editions.iter().map(row))
            .collect();
        let notes:Vec<_>= self.notes.iter().rev().map(|(id,(time,n))| json!({
            "id":id,"time":time,"rev":n.rev,"source":n.source,"start":n.start,"end":n.end,
            "category":n.category,"text":n.text,"resolved":n.resolved,"status":n.status(current.map(|e|e.id))
        })).collect();
        json!({"editions":editions,"current":current.map(row),"cursor":self.cursor,"notes":notes})
    }
}

struct Context {
    now: Plan,
    editions: Vec<Edition>,
    selected: usize,
}
fn verify(row: &Edition, plan: &Plan) -> Res<()> {
    let (path, names) = row.checked_path(plan)?;
    render::check_subtitles((&plan.edit, &path, &names))
}

impl Context {
    fn load(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Option<Self>> {
        if rev < 1 || storage::doc(db, project, DOC)?["rev"] != rev {
            return Err(CHANGED.into());
        }
        let receipt = &latest(db, project)?["final"];
        if receipt.is_null() {
            return Ok(None);
        }
        let now = Plan::load(db, w, project, rev)?;
        now.gate(db, w, project, &[])?;
        let editions = editions::comparable(db, project, &now)?;
        let selected = editions
            .iter()
            .position(|e| e.stamp == now.stamp && changes::is_current(e, receipt))
            .ok_or(OUTDATED)?;
        verify(&editions[selected], &now)?;
        Ok(Some(Self {
            now,
            editions,
            selected,
        }))
    }

    fn current(&self) -> &Edition {
        &self.editions[self.selected]
    }

    fn source(
        &self,
        db: &Connection,
        w: &Workspace,
        project: &str,
        reference: &Reference,
    ) -> Res<(&Edition, Option<Plan>)> {
        let row = self
            .editions
            .iter()
            .find(|e| reference.matches(e))
            .ok_or(CHANGED)?;
        if row.id == self.current().id {
            return Ok((row, None));
        }
        let other = changes::earlier_plan(db, w, project, row.id, &self.now)?;
        let plan = other.as_ref().unwrap_or(&self.now);
        if row.stamp != plan.stamp || row.frames != plan.edit.frames() {
            return Err(TAMPER.into());
        }
        verify(row, plan)?;
        Ok((row, other))
    }
}

pub(super) fn board(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Value> {
    let context = Context::load(db, w, project, rev)?;
    Ok(Journal::read(db, project)?.list(context.as_ref()))
}

impl Frame {
    pub(super) fn read(&self, db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
        let c = Context::load(db, w, project, self.rev)?.ok_or(OUTDATED)?;
        if !self.current.matches(c.current()) {
            return Err(CHANGED.into());
        }
        let (row, prior) = c.source(db, w, project, &self.source)?;
        let source = prior.as_ref().unwrap_or(&c.now);
        let mut result = note_map::locate(
            &source.edit,
            &c.now.edit,
            prior.is_none(),
            self.start,
            self.end,
            self.index,
            self.choice,
        )?;
        let image = row.frame(source, self.index)?;
        result["sourceCaptions"] = render::captions_at(&source.edit, self.index)?;
        if let Some(i) = result["currentIndex"].as_u64() {
            let index = u32::try_from(i).map_err(msg)?;
            result["currentImage"] = if row.id == c.current().id && self.index == index {
                image.clone()
            } else {
                c.current().frame(&c.now, index)?
            };
            result["currentCaptions"] = render::captions_at(&c.now.edit, index)?;
        } else {
            result["currentImage"] = Value::Null;
            result["currentCaptions"] = Value::Null;
        }
        result["sourceImage"] = image;
        if storage::doc(db, project, DOC)?["rev"] != self.rev
            || !changes::is_current(c.current(), &latest(db, project)?["final"])
        {
            return Err(CHANGED.into());
        }
        Ok(result)
    }
}

pub(super) fn write(
    db: &mut Connection,
    w: &Workspace,
    project: &str,
    request: Request,
) -> Res<Value> {
    let (rev, cursor, current) = match &request {
        Request::ReviewAdd(v) => (v.rev, v.cursor, &v.current),
        Request::ReviewUpdate(v) => (v.rev, v.cursor, &v.current),
        _ => return Err(DENIED.into()),
    };
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let mut journal = Journal::read(&tx, project)?;
    if cursor != journal.cursor {
        return Err(CONFLICT.into());
    }
    let c = Context::load(&tx, w, project, rev)?.ok_or(OUTDATED)?;
    if !current.matches(c.current()) {
        return Err(CHANGED.into());
    }
    let (id, note, summary) = match request {
        Request::ReviewAdd(v) => {
            let text = content(&v.text)?;
            let (row, _) = c.source(&tx, w, project, &v.source)?;
            if v.start > v.end || v.end >= row.frames {
                return Err(RANGE.into());
            }
            let note = Note {
                source: v.source,
                rev: row.rev,
                stamp: row.stamp.clone(),
                start: v.start,
                end: v.end,
                category: v.category,
                text,
                resolved: None,
            };
            (None, note, "검토 메모 등록")
        }
        Request::ReviewUpdate(v) => {
            let (_, mut note) = journal.notes.remove(&v.id).ok_or(CONFLICT)?;
            let (row, _) = c.source(&tx, w, project, &note.source)?;
            if note.rev != row.rev
                || note.stamp != row.stamp
                || note.start > note.end
                || note.end >= row.frames
            {
                return Err(CHANGED.into());
            }
            let summary = note.change(v.change, c.current().id)?;
            (Some(v.id), note, summary)
        }
        _ => return Err(DENIED.into()),
    };
    let kind = if id.is_some() {
        "review_note_updated"
    } else {
        "review_note_added"
    };
    let payload = json!({"id":id,"note":note,"current":c.current().origin(),"rev":rev});
    storage::audit(
        &tx,
        project,
        kind,
        project,
        summary,
        &payload,
        Some(&note.source.hash),
    )?;
    let id = id.unwrap_or_else(|| tx.last_insert_rowid());
    let next = Journal::read(&tx, project)?.list(Some(&c));
    tx.commit().map_err(msg)?;
    Ok(json!({"board":next,"id":id}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plain_text_is_bounded_and_sensitive_values_are_refused() {
        assert_eq!(content("  위치\n조정 ").unwrap(), "위치\n조정");
        assert!(content(&"가".repeat(500)).is_ok());
        for s in [
            "",
            "   ",
            "메모\u{0000}",
            "\t들여쓰기",
            "암호=예시",
            &"가".repeat(501),
        ] {
            assert!(content(s).is_err());
        }
    }
    #[test]
    fn commands_never_accept_a_path_or_a_moved_anchor() {
        let r = json!({"id":2,"hash":"h"});
        let update = json!({"kind":"review_update","rev":2,"cursor":1,"current":r,"id":1,"change":{"action":"resolve"}});
        assert!(serde_json::from_value::<Request>(update.clone()).is_ok());
        for field in ["source", "start", "end", "path", "status", "approved"] {
            let mut v = update.clone();
            v[field] = json!(1);
            assert!(serde_json::from_value::<Request>(v).is_err());
        }
        let mut bad = update;
        bad["change"]["end"] = json!(100);
        assert!(serde_json::from_value::<Request>(bad).is_err());
    }
    fn note() -> Note {
        Note {
            source: Reference {
                id: 2,
                hash: "h".into(),
            },
            stamp: "s".into(),
            rev: 3,
            start: 0,
            end: 2,
            category: Category::Sound,
            text: "원음 확인".into(),
            resolved: None,
        }
    }
    #[test]
    fn only_a_person_can_resolve_the_current_publication() {
        let mut n = note();
        assert_eq!(n.status(None), "open");
        assert!(n.change(Change::Reopen {}, 4).is_err());
        n.change(Change::Resolve {}, 4).unwrap();
        assert_eq!(n.status(Some(4)), "done");
        assert_eq!(n.status(Some(5)), "recheck");
        assert_eq!(n.status(None), "recheck");
        assert!(n.change(Change::Resolve {}, 4).is_err());
        n.change(Change::Resolve {}, 5).unwrap();
        n.change(
            Change::Edit {
                category: Category::Captions,
                text: "새 문구".into(),
            },
            5,
        )
        .unwrap();
        assert_eq!(n.status(Some(5)), "open");
        assert_eq!((n.source.id, n.start, n.end), (2, 0, 2));
    }
    #[test]
    fn cursor_and_replay_are_scoped_to_one_project_and_step() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE audit_events(id INTEGER PRIMARY KEY,project_id TEXT,step_no INTEGER,
            actor TEXT,event_type TEXT,target_id TEXT,summary_ko TEXT,payload_json TEXT,artifact_sha256 TEXT,created_at INTEGER);").unwrap();
        let n = note();
        for p in ["a", "b"] {
            storage::audit(
                &db,
                p,
                "review_note_added",
                p,
                "등록",
                &json!({"note":n}),
                None,
            )
            .unwrap();
        }
        let mut changed = note();
        changed.resolved = Some(4);
        storage::audit(
            &db,
            "a",
            "review_note_updated",
            "a",
            "해결",
            &json!({"id":1,"note":changed}),
            None,
        )
        .unwrap();
        let a = Journal::read(&db, "a").unwrap();
        assert_eq!(a.cursor, 3);
        assert_eq!(a.notes.len(), 1);
        assert_eq!(a.notes[&1].1.resolved, Some(4));
        assert_eq!(Journal::read(&db, "b").unwrap().cursor, 2);
        assert_eq!(Journal::read(&db, "c").unwrap().cursor, 0);
    }
}
