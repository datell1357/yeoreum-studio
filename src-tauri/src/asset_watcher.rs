use crate::{
    knowledge::{self, nfc, path_text, resolve, DENIED},
    storage::{millis, msg, uid, Res},
    workspace_sync::{files, key, WorkspaceProfile},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    ffi::{c_char, CString},
    io::Read,
    os::unix::ffi::OsStrExt,
    path::Path,
};

extern "C" {
    fn ys_preview(
        path: *const c_char,
        side: i32,
        video: bool,
        frame: i32,
        size: *mut usize,
    ) -> *mut u8;
    fn ys_media_info(
        path: *const c_char,
        image: bool,
        w: *mut i32,
        h: *mut i32,
        duration: *mut f64,
    );
}
pub fn kind(rel: &str) -> Option<&'static str> {
    match rel.rsplit_once('.')?.1.to_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "heic" | "avif" | "gif" | "tiff" => Some("image"),
        "mp4" | "mov" | "m4v" | "webm" => Some("video"),
        "wav" | "mp3" | "m4a" | "flac" | "aac" | "aiff" | "ogg" => Some("audio"),
        _ => None,
    }
}
pub fn preview(path: &Path, large: bool) -> Res<String> {
    preview_at(path, large, None)
}
pub fn preview_at(path: &Path, large: bool, frame: Option<u32>) -> Res<String> {
    let video = match kind(&path_text(path)) {
        Some("image") => false,
        Some("video") => true,
        _ => return Err(DENIED.into()),
    };
    let _guard = knowledge::file(path)?;
    let path = CString::new(path.as_os_str().as_bytes()).map_err(msg)?;
    let mut len = 0;
    unsafe {
        let ptr = ys_preview(
            path.as_ptr(),
            if large { 1280 } else { 384 },
            video,
            frame.map_or(-1, |f| f as i32),
            &mut len,
        );
        if ptr.is_null() {
            return Err("이미지를 읽을 수 없습니다.".into());
        }
        let data = STANDARD.encode(std::slice::from_raw_parts(ptr, len));
        libc::free(ptr.cast());
        Ok(format!("data:image/jpeg;base64,{data}"))
    }
}
#[derive(Default)]
pub struct Inventory {
    pub ready: usize,
    pub linked: usize,
}
pub fn sync(db: &Connection, p: &WorkspaceProfile) -> Res<Inventory> {
    let root = &p.assets_root;
    if !root.is_dir() || root.is_symlink() {
        return Err("에셋 폴더에 연결할 수 없습니다.".into());
    }
    let tx = db.unchecked_transaction().map_err(msg)?;
    tx.execute(
        "UPDATE asset_index SET missing=1 WHERE profile_id=? AND missing=0",
        [&p.id],
    )
    .map_err(msg)?;
    let mut count = Inventory::default();
    {
        let mut q=tx.prepare("INSERT INTO asset_index(id,profile_id,rel_path,area,work_name,category,kind,bytes,mtime_ms) VALUES(?,?,?,?,?,?,?,?,?)
            ON CONFLICT(profile_id,rel_path) DO UPDATE SET missing=0,bytes=excluded.bytes,mtime_ms=excluded.mtime_ms,
            sha1=CASE WHEN bytes=excluded.bytes AND mtime_ms=excluded.mtime_ms THEN sha1 END,
            sha256=CASE WHEN bytes=excluded.bytes AND mtime_ms=excluded.mtime_ms THEN sha256 END,
            width=CASE WHEN bytes=excluded.bytes AND mtime_ms=excluded.mtime_ms THEN width END,
            height=CASE WHEN bytes=excluded.bytes AND mtime_ms=excluded.mtime_ms THEN height END,
            duration_sec=CASE WHEN bytes=excluded.bytes AND mtime_ms=excluded.mtime_ms THEN duration_sec END").map_err(msg)?;
        for f in files(root, 16) {
            let rel = path_text(f.path().strip_prefix(root).map_err(msg)?);
            let Some(media) = kind(&rel) else { continue };
            let Ok(meta) = f.metadata() else { continue };
            // Use the same file policy as the hash, preview, and reference readers.
            if !knowledge::regular_original(&meta) {
                count.linked += 1;
                continue;
            }
            let parts: Vec<_> = rel.split('/').collect();
            let dir = |i: usize| if i < parts.len() - 1 { parts[i] } else { "" };
            q.execute(params![
                uid(),
                p.id,
                rel,
                dir(0),
                dir(1),
                dir(2),
                media,
                meta.len() as i64,
                millis(meta.modified().map_err(msg)?)
            ])
            .map_err(msg)?;
            count.ready += 1;
        }
    }
    tx.commit().map_err(msg)?;
    Ok(count)
}
#[derive(Default)]
pub struct WorkAssets {
    pub images: Vec<String>,
    pub total: usize,
}
pub fn by_work(db: &Connection, id: &str) -> Res<HashMap<String, WorkAssets>> {
    let mut result = HashMap::new();
    let mut q=db.prepare("SELECT work_name,kind,rel_path,category FROM asset_index WHERE profile_id=? AND missing=0 AND bytes>0 ORDER BY favorite DESC,mtime_ms DESC,rel_path").map_err(msg)?;
    let mut rows = q.query([id]).map_err(msg)?;
    let mut groups = HashMap::<String, Vec<String>>::new();
    let mut extra = HashMap::<String, Vec<String>>::new();
    while let Some(r) = rows.next().map_err(msg)? {
        let k = key(&r.get::<_, String>(0).map_err(msg)?);
        let item: &mut WorkAssets = result.entry(k.clone()).or_default();
        item.total += 1;
        if r.get::<_, String>(1).map_err(msg)? == "image" {
            let rel = r.get::<_, String>(2).map_err(msg)?;
            let category = r.get::<_, String>(3).map_err(msg)?;
            let seen = groups.entry(k.clone()).or_default();
            if !seen.contains(&category) {
                seen.push(category);
                item.images.push(rel)
            } else {
                extra.entry(k).or_default().push(rel)
            }
        }
    }
    for (k, item) in &mut result {
        if let Some(more) = extra.remove(k) {
            item.images.extend(more)
        }
    }
    Ok(result)
}
pub fn search(
    db: &Connection,
    p: &WorkspaceProfile,
    query: &str,
    work: Option<&str>,
    offset: usize,
) -> Res<Vec<Value>> {
    let mut stmt=db.prepare("SELECT id,rel_path,work_name,kind,category,bytes,sha1,sha256,width,height,duration_sec,favorite,mtime_ms
    FROM asset_index WHERE profile_id=? AND missing=0 AND instr(lower(rel_path),?)>0 ORDER BY favorite DESC,mtime_ms DESC,rel_path").map_err(msg)?;
    let mut rows = stmt
        .query(params![p.id, nfc(query).to_lowercase()])
        .map_err(msg)?;
    let work = work.map(key);
    let mut items = Vec::new();
    let mut skipped = 0;
    while let Some(r) = rows.next().map_err(msg)? {
        let name = r.get::<_, String>(2).map_err(msg)?;
        if work.as_ref().is_some_and(|w| *w != key(&name)) {
            continue;
        }
        if skipped < offset {
            skipped += 1;
            continue;
        }
        let item=(||->rusqlite::Result<Value>{Ok(json!({"id":r.get::<_,String>(0)?,"rel":r.get::<_,String>(1)?,"work":name,"kind":r.get::<_,String>(3)?,
            "category":r.get::<_,String>(4)?,"bytes":r.get::<_,i64>(5)?,"sha1":r.get::<_,Option<String>>(6)?,"sha256":r.get::<_,Option<String>>(7)?,
            "width":r.get::<_,Option<i32>>(8)?,"height":r.get::<_,Option<i32>>(9)?,"duration":r.get::<_,Option<f64>>(10)?,
            "favorite":r.get::<_,bool>(11)?,"mtime":r.get::<_,i64>(12)?}))})().map_err(msg)?;
        items.push(item);
        if items.len() == 60 {
            break;
        }
    }
    Ok(items)
}
pub fn asset_path(db: &Connection, p: &WorkspaceProfile, rel: &str) -> Res<std::path::PathBuf> {
    if !db.query_row("SELECT EXISTS(SELECT 1 FROM asset_index WHERE profile_id=? AND rel_path=? AND missing=0)",params![p.id,rel],|r|r.get::<_,bool>(0)).map_err(msg)?{return Err(DENIED.into())}
    resolve(&p.assets_root, rel)
}

/// Metadata is ready before full hashes. Read each changed file once, off the UI thread.
pub fn enrich(db: &Connection, p: &WorkspaceProfile, rel: &str) -> Res<()> {
    let path = asset_path(db, p, rel)?;
    let mut reader = knowledge::file(&path)?;
    let meta = reader.metadata().map_err(msg)?;
    let mtime = millis(meta.modified().map_err(msg)?);
    let mut buf = vec![0u8; 256 * 1024];
    let (mut s1, mut s2) = (Sha1::new(), Sha256::new());
    loop {
        let n = reader.read(&mut buf).map_err(msg)?;
        if n == 0 {
            break;
        }
        s1.update(&buf[..n]);
        s2.update(&buf[..n]);
    }
    let a = crate::workspace_sync::hex(&s1.finalize());
    let b = crate::workspace_sync::hex(&s2.finalize());
    let (mut w, mut h, mut duration) = (0i32, 0i32, 0.0);
    let cpath = CString::new(path.as_os_str().as_bytes()).map_err(msg)?;
    unsafe {
        ys_media_info(
            cpath.as_ptr(),
            kind(rel) == Some("image"),
            &mut w,
            &mut h,
            &mut duration,
        );
    }
    if reader.metadata().and_then(|m| m.modified()).map_err(msg)? != meta.modified().map_err(msg)? {
        return Err("에셋이 변경됐습니다.".into());
    }
    let tx = db.unchecked_transaction().map_err(msg)?;
    let moved:Option<(String,bool)>=tx.query_row("SELECT id,favorite FROM asset_index WHERE profile_id=? AND missing=1 AND sha256=? AND sha1=? ORDER BY favorite DESC LIMIT 1",params![p.id,b,a],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(msg)?;
    if let Some((old, fav)) = moved {
        let used:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM scenes WHERE location_asset_id=ai.id OR wide_anchor_asset_id=ai.id) FROM asset_index ai WHERE profile_id=? AND rel_path=?",params![p.id,rel],|r|r.get(0)).map_err(msg)?;
        if !used {
            let deleted=tx.execute("DELETE FROM asset_index WHERE profile_id=? AND rel_path=? AND missing=0 AND sha256 IS NULL AND mtime_ms=? AND bytes=?",params![p.id,rel,mtime,meta.len() as i64]).map_err(msg)?;
            if deleted == 1 {
                let parts: Vec<_> = rel.split('/').collect();
                let dir = |i: usize| if i < parts.len() - 1 { parts[i] } else { "" };
                tx.execute("UPDATE asset_index SET rel_path=?,area=?,work_name=?,category=?,missing=0,mtime_ms=?,favorite=? WHERE id=?",params![rel,dir(0),dir(1),dir(2),mtime,fav,old]).map_err(msg)?;
            }
        }
    }
    tx.execute("UPDATE asset_index SET sha1=?,sha256=?,width=nullif(?,0),height=nullif(?,0),duration_sec=nullif(?,0) WHERE profile_id=? AND rel_path=? AND mtime_ms=? AND bytes=? AND missing=0",
        params![a,b,w,h,duration,p.id,rel,mtime,meta.len() as i64]).map_err(msg)?;
    tx.commit().map_err(msg)
}
pub fn pending(db: &Connection, id: &str) -> Res<Vec<String>> {
    let mut q=db.prepare("SELECT rel_path FROM asset_index WHERE profile_id=? AND missing=0 AND sha256 IS NULL ORDER BY mtime_ms DESC").map_err(msg)?;
    let rows = q.query_map([id], |r| r.get::<_, String>(0)).map_err(msg)?;
    rows.collect::<Result<_, _>>().map_err(msg)
}
