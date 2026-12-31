//! Recover only the exact timeline behind a local, verified final publication.
use super::*;
use restore_parts::{available, compatible, merge, stats, Scope};

pub(super) struct Target {
    pub rev: i64,
    pub id: i64,
    pub hash: String,
    pub stamp: String,
    pub scope: Scope,
}

// A replacement is prepared again inside the write transaction. The client
// supplies identifiers and the expected result digest, never a document.
struct Change {
    timeline: Value,
    stamp: String,
    history: Value,
    label: &'static str,
}

fn checked(db: &Connection, w: &Workspace, project: &str, value: &Value) -> Res<Plan> {
    let plan = Plan::build(db, w, project, value, true)?;
    if plan.edit.clips.is_empty() {
        return Err(CHANGED.into());
    }
    plan.gate(db, w, project, &[])?;
    Ok(plan)
}

fn document(db: &Connection, project: &str, rev: i64) -> Res<Value> {
    let mut doc = storage::doc(db, project, DOC)?;
    if rev < 1 || doc["rev"] != rev {
        return Err(CHANGED.into());
    }
    Ok(doc["value"].take())
}

struct Previous {
    id: i64,
    before: Value,
    stamp: String,
}

// A subsequent save ends the undo window, even if it recreates the same edit.
fn previous(db: &Connection, project: &str, rev: i64, current: &str) -> Res<Option<Previous>> {
    let event: Option<(i64, String)> = db
        .query_row(
            "SELECT id, payload_json FROM audit_events
         WHERE project_id=?1 AND target_id=?1 AND step_no=6 AND event_type='timeline_edited'
           AND json_extract(payload_json,'$.rev')=?2 AND artifact_sha256=?3
         ORDER BY id DESC LIMIT 1",
            params![project, rev, current],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(msg)?;
    let Some((id, raw)) = event else {
        return Ok(None);
    };
    let mut payload: Value = serde_json::from_str(&raw).map_err(msg)?;
    let Some(row) = payload.get_mut("restore") else {
        return Ok(None);
    };
    let before = row["before"].take();
    let stamp = ws::sha(before.to_string().as_bytes());
    if !before.is_object()
        || row["beforeRev"] != rev - 1
        || row["beforeStamp"] != stamp
        || row["result"] != current
        || stamp == current
    {
        return Err(CHANGED.into());
    }
    Ok(Some(Previous { id, before, stamp }))
}

pub(super) fn options(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Value> {
    let now = Plan::load(db, w, project, rev)?;
    // Comparable admits a different stamp only with a matching snapshot size.
    let items: Vec<_> = editions::comparable(db,project,&now)?.into_iter()
        .filter(|e| e.stamp != now.stamp && digest(&e.stamp))
        .map(|e| json!({"id":e.id,"rev":e.rev,"time":e.time,"frames":e.frames,"hash":e.hash,"stamp":e.stamp})).collect();
    let undo = if let Some(prior) = previous(db, project, rev, &now.stamp)? {
        let edit: plan::Edit = serde_json::from_value(prior.before).map_err(msg)?;
        json!({"id":prior.id,"rev":rev-1,"stamp":prior.stamp,"stats":stats(&edit)})
    } else {
        Value::Null
    };
    Ok(json!({"items":items,"current":stats(&now.edit),"undo":undo}))
}

impl Target {
    fn prepare(
        &self,
        db: &Connection,
        w: &Workspace,
        project: &str,
        body: &Value,
        index: Option<u32>,
    ) -> Res<(Change, Value)> {
        let before = &body["timeline"];
        let current = checked(db, w, project, before)?;
        if current.stamp == self.stamp || !digest(&self.stamp) || !digest(&self.hash) {
            return Err(CHANGED.into());
        }
        let raw:String = db.query_row(
            "SELECT payload_json FROM audit_events WHERE project_id=? AND id=? AND step_no=6
               AND event_type='timeline_exported' AND artifact_sha256=?
               AND json_extract(payload_json,'$.kind')='final' AND json_extract(payload_json,'$.stamp')=?",
            params![project,self.id,self.hash,self.stamp], |r| r.get(0)
        ).optional().map_err(msg)?.ok_or(CHANGED)?;
        let payload: Value = serde_json::from_str(&raw).map_err(msg)?;
        let source = &payload["timeline"];
        let prior = checked(db, w, project, source)?;
        if prior.stamp != self.stamp
            || prior.root != current.root
            || prior.edit.size != current.edit.size
            || prior.edit.aspect != current.edit.aspect
        {
            return Err(CHANGED.into());
        }
        let edition = editions::Edition::select(db, project, &prior, self.id, &self.hash)?;
        let fits = compatible(&current.edit, &prior.edit);
        let timeline = merge(before, source, fits, self.scope)?;
        let after = if self.scope == Scope::All {
            &prior
        } else {
            &checked(db, w, project, &timeline)?
        };
        let (movie, names) = edition.checked_path(&prior)?;
        render::check_subtitles((&prior.edit, &movie, &names))?;
        let preview = if let Some(index) = index {
            let image = edition.frame(&prior, index)?;
            json!({"before":stats(&current.edit),"after":stats(&after.edit),"source":stats(&prior.edit),
                "available":available(before,source,fits),"compatible":fits,"index":index,
                "result":after.stamp,"image":image})
        } else {
            Value::Null
        };
        let history = json!({"restore":{"id":self.id,"hash":self.hash,"stamp":self.stamp,
            "scope":self.scope,"before":before,"beforeRev":self.rev,"beforeStamp":current.stamp,
            "result":after.stamp}});
        Ok((
            Change {
                timeline,
                stamp: after.stamp.clone(),
                history,
                label: "발행본에서 편집 복원",
            },
            preview,
        ))
    }

    pub(super) fn preview(
        &self,
        db: &Connection,
        w: &Workspace,
        project: &str,
        index: u32,
    ) -> Res<Value> {
        let body = document(db, project, self.rev)?;
        Ok(self.prepare(db, w, project, &body, Some(index))?.1)
    }
}

pub(super) fn write(
    db: &mut Connection,
    w: &Workspace,
    project: &str,
    request: Request,
) -> Res<Value> {
    let rev = match &request {
        Request::RestoreEdit {
            rev,
            approved: true,
            ..
        }
        | Request::UndoRestore {
            rev,
            approved: true,
            ..
        } => *rev,
        _ => return Err("복원할 내용을 먼저 확인하세요.".into()),
    };
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let mut body = document(&tx, project, rev)?;
    let mut change = match request {
        Request::RestoreEdit {
            id,
            hash,
            stamp,
            scope,
            result,
            ..
        } => {
            let target = Target {
                rev,
                id,
                hash,
                stamp,
                scope,
            };
            let change = target.prepare(&tx, w, project, &body, None)?.0;
            if result != change.stamp {
                return Err(CHANGED.into());
            }
            change
        }
        Request::UndoRestore { id, stamp, .. } => {
            let current = checked(&tx, w, project, &body["timeline"])?;
            let row = previous(&tx, project, rev, &current.stamp)?
                .filter(|row| row.id == id && row.stamp == stamp)
                .ok_or(CHANGED)?;
            let prior = checked(&tx, w, project, &row.before)?;
            Change {
                timeline: row.before,
                stamp: prior.stamp.clone(),
                label: "복원 직전 편집으로 복귀",
                history: json!({"undo":{"id":id,"beforeStamp":current.stamp,"result":prior.stamp}}),
            }
        }
        _ => return Err(DENIED.into()),
    };
    body["timeline"] = change.timeline;
    plan::validate_body(&body)?;
    let next = storage::cas(&tx, project, DOC, &body, rev)?;
    let delivery = storage::doc(&tx, project, OUTPUT)?["rev"]
        .as_i64()
        .ok_or(CHANGED)?;
    if delivery > 0 {
        storage::cas(&tx, project, OUTPUT, &json!({}), delivery)?;
    }
    change.history["rev"] = json!(next);
    change.history["clips"] = json!(items(&body["timeline"]["clips"])?.len());
    storage::audit(
        &tx,
        project,
        "timeline_edited",
        project,
        change.label,
        &change.history,
        Some(&change.stamp),
    )?;
    tx.commit().map_err(msg)?;
    schedule::automatic(db, w, project);
    let failed = w.profile.backup_dir.is_some() && schedule::failed(db, project).unwrap_or(true);
    Ok(json!({"rev":next,"timeline":body["timeline"],"backupFailed":failed}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restore_accepts_only_the_reviewed_fields() {
        let command = json!({"kind":"restore_edit","rev":7,"id":9,"hash":"h","stamp":"s",
            "scope":"all","result":"r","approved":true});
        assert!(serde_json::from_value::<Request>(command.clone()).is_ok());
        for (field, value) in [
            ("timeline", json!({})),
            ("path", json!("file")),
            ("scope", json!("clips")),
            ("exceptions", json!([])),
        ] {
            let mut injected = command.clone();
            injected[field] = value;
            assert!(serde_json::from_value::<Request>(injected).is_err());
        }
        let mut missing = command;
        missing.as_object_mut().unwrap().remove("approved");
        assert!(serde_json::from_value::<Request>(missing).is_err());
    }

    #[test]
    fn undo_is_bound_to_one_project_revision_and_pair_of_digests() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE audit_events(id INTEGER PRIMARY KEY,project_id TEXT,step_no INTEGER,
            actor TEXT,event_type TEXT,target_id TEXT,summary_ko TEXT,payload_json TEXT,artifact_sha256 TEXT,created_at INTEGER)").unwrap();
        let value = json!({"burn":true});
        let hash = ws::sha(value.to_string().as_bytes());
        let event = json!({"rev":4,"restore":{"before":value,"beforeRev":3,"beforeStamp":hash,"result":"new"}});
        storage::audit(
            &db,
            "one",
            "timeline_edited",
            "one",
            "복원",
            &event,
            Some("new"),
        )
        .unwrap();
        assert_eq!(
            previous(&db, "one", 4, "new").unwrap().unwrap().before,
            value
        );
        for (p, r, s) in [("one", 5, "new"), ("two", 4, "new"), ("one", 4, "other")] {
            assert!(previous(&db, p, r, s).unwrap().is_none());
        }
        let mut bad = event;
        bad["restore"]["before"]["burn"] = json!(false);
        storage::audit(
            &db,
            "one",
            "timeline_edited",
            "one",
            "복원",
            &bad,
            Some("new"),
        )
        .unwrap();
        assert!(previous(&db, "one", 4, "new").is_err());
    }
}
