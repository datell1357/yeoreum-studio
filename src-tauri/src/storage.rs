use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub type Res<T> = Result<T, String>;
pub fn msg<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}
pub fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn now() -> i64 {
    millis(SystemTime::now())
}
pub fn millis(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

pub fn open(path: &Path) -> Res<Connection> {
    let mut db = Connection::open(path).map_err(msg)?;
    db.busy_timeout(Duration::from_secs(5)).map_err(msg)?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA trusted_schema=OFF;").map_err(msg)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(msg)?;
    let ver: i64 = tx
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(msg)?;
    match ver {
        0 => {
            tx.execute_batch(include_str!("../migrations/001.sql"))
                .map_err(msg)?;
            tx.execute_batch(include_str!("../migrations/credits.sql"))
                .map_err(msg)?;
            tx.execute_batch("PRAGMA user_version=1;").map_err(msg)?;
        }
        1 => {}
        _ => return Err("이 작업 공간은 더 최신 버전에서 만들었습니다.".into()),
    }
    let release_guard:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='locked_take_contents')",[],|r|r.get(0)).map_err(msg)?;
    if !release_guard {
        tx.execute_batch(include_str!("../migrations/take_lock.sql"))
            .map_err(msg)?;
    }
    tx.commit().map_err(msg)?;
    Ok(db)
}

pub fn doc(c: &Connection, p: &str, k: &str) -> Res<Value> {
    let row: Option<(String, i64)> = c
        .query_row(
            "SELECT v,rev FROM docs WHERE project_id=? AND k=?",
            params![p, k],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(msg)?;
    match row {
        Some((v, rev)) => {
            Ok(json!({"value":serde_json::from_str::<Value>(&v).map_err(msg)?,"rev":rev}))
        }
        None => Ok(json!({"value":null,"rev":0})),
    }
}
pub fn cas(c: &Connection, p: &str, k: &str, v: &Value, rev: i64) -> Res<i64> {
    if k.is_empty() || k.len() > 200 || rev < 0 {
        return Err("잘못된 저장 키".into());
    }
    let raw = serde_json::to_string(v).map_err(msg)?;
    if raw.len() > 32 * 1024 * 1024 {
        return Err("문서 크기 초과".into());
    }
    crate::knowledge::ensure_safe(&raw)?;
    let n = if rev == 0 {
        c.execute(
            "INSERT OR IGNORE INTO docs VALUES(?,?,?,1)",
            params![p, k, raw],
        )
    } else {
        c.execute(
            "UPDATE docs SET v=?, rev=rev+1 WHERE project_id=? AND k=? AND rev=?",
            params![raw, p, k, rev],
        )
    }
    .map_err(msg)?;
    if n != 1 {
        return Err("다른 창에서 변경됐습니다. 최신 내용을 확인하세요.".into());
    }
    Ok(rev + 1)
}

pub fn audit(
    db: &Connection,
    project: &str,
    kind: &str,
    target: &str,
    summary: &str,
    payload: &Value,
    hash: Option<&str>,
) -> Res<()> {
    let (step, actor) = match kind {
        "script_saved" | "project_created" => (1, "human"),
        "gate_checked" => (payload["step"].as_i64().unwrap_or(1), "system_gate"),
        "sheet_approved" => (2, "human"),
        "previs_staged" | "rough_cut_saved" => (3, "human"),
        "prompt_versioned" | "take_generated" => (4, "agent_assisted"),
        "take_reviewed" | "take_locked" | "feedback_approved" => (5, "human"),
        "timeline_edited"
        | "timeline_exported"
        | "copyright_exported"
        | "voice_confirmed"
        | "calendar_changed"
        | "backup_restored"
        | "review_note_added"
        | "review_note_updated" => (6, "human"),
        "audio_transcribed" => (6, "system_gate"),
        _ => return Err("허용되지 않은 기록입니다.".into()),
    };
    crate::knowledge::ensure_safe(&format!("{target} {summary} {payload}"))?;
    db.execute("INSERT INTO audit_events(project_id,step_no,actor,event_type,target_id,summary_ko,payload_json,artifact_sha256,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        params![project,step,actor,kind,target,summary,payload.to_string(),hash,now()]).map_err(msg)?;
    Ok(())
}

pub fn history(db: &Connection, project: &str) -> Res<Vec<Value>> {
    let mut q=db.prepare("SELECT id,step_no,actor,event_type,target_id,summary_ko,artifact_sha256,created_at FROM audit_events WHERE project_id=? ORDER BY id DESC LIMIT 100").map_err(msg)?;
    let rows=q.query_map([project],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"step":r.get::<_,i64>(1)?,"actor":r.get::<_,String>(2)?,"kind":r.get::<_,String>(3)?,"file":r.get::<_,String>(4)?,"summary":r.get::<_,String>(5)?,"hash":r.get::<_,Option<String>>(6)?,"time":r.get::<_,i64>(7)?}))).map_err(msg)?;
    rows.collect::<Result<_, _>>().map_err(msg)
}

pub fn locked(db: &Connection, id: &str) -> Res<bool> {
    db.query_row("SELECT is_locked FROM takes WHERE id=?", [id], |r| r.get(0))
        .optional()
        .map_err(msg)?
        .ok_or_else(|| "테이크를 찾을 수 없습니다.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_cas_append_only_and_locked_take() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("studio.sqlite");
        let c = open(&path).unwrap();
        c.execute_batch("INSERT INTO profiles VALUES('u','u','{}',1,0,0);
        INSERT INTO projects(id,profile_id,title,genre,work_dir,status_md_hash,created_at,updated_at) VALUES('p','u','작품','기타','work','',0,0);
        INSERT INTO blocks VALUES('b','p','B01','시작',0,1,0);
        INSERT INTO scenes(id,block_id,code,title,order_index) VALUES('s','b','S01','컷',0);
        INSERT INTO prompt_versions(id,scene_id,version_no,mode,raw_text,target_model,target_platform,preflight_report_json,created_at) VALUES('v','s',1,'raw','대사','m','p','{}',0);
        INSERT INTO takes(id,scene_id,prompt_version_id,take_code,lineage_kind,adapter_kind,media_kind,file_rel_path,file_sha256,resolution_tier)
        VALUES('t','s','v','T1','fresh_root','manual_import','video','a.mp4',hex(zeroblob(32)),'other');").unwrap();
        assert!(!locked(&c, "t").unwrap());
        c.execute_batch("UPDATE takes SET is_locked=1,locked_at=1,locked_sha256=file_sha256;")
            .unwrap();
        assert!(locked(&c, "t").unwrap());
        audit(&c, "p", "take_locked", "t", "테이크 확정", &json!({}), None).unwrap();
        for sql in [
            "DELETE FROM audit_events",
            "UPDATE audit_events SET summary_ko='수정'",
            "INSERT OR REPLACE INTO audit_events SELECT * FROM audit_events",
            "UPDATE takes SET file_rel_path='b.mp4'",
            "UPDATE takes SET is_locked=0",
            "DELETE FROM takes",
            "INSERT OR REPLACE INTO takes SELECT * FROM takes",
        ] {
            assert!(c.execute_batch(sql).is_err(), "{sql}");
        }
        assert_eq!(cas(&c, "p", "chat", &json!([1]), 0).unwrap(), 1);
        assert!(cas(&c, "p", "chat", &json!([2]), 0).is_err());
        assert_eq!(cas(&c, "p", "chat", &json!([2]), 1).unwrap(), 2);
        assert!(cas(&c, "p", "chat", &json!([3]), 1).is_err());
        drop(c);
        let c = open(&path).unwrap();
        assert_eq!(doc(&c, "p", "chat").unwrap(), json!({"rev":2,"value":[2]}));
        assert_eq!(history(&c, "p").unwrap().len(), 1);
        assert_eq!(
            c.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert_eq!(
            c.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "wal"
        );
        assert_eq!(
            c.query_row("PRAGMA synchronous", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
    }
}
