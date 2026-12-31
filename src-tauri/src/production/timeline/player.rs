//! A local, read-only byte-range player. URLs contain only a scoped receipt.
use super::*;
use std::{
    os::unix::fs::{FileExt, MetadataExt},
    sync::Mutex,
};
use tauri::{
    http::{Method, Request as HttpRequest, Response},
    Manager, UriSchemeContext, UriSchemeResponder, Wry,
};
const CHUNK: u64 = 4 * 1024 * 1024;
fn span(header: &str, len: u64) -> Option<(u64, u64)> {
    let (lo, hi) = header.strip_prefix("bytes=")?.split_once('-')?;
    let start = if lo.is_empty() {
        len.saturating_sub(hi.parse::<u64>().ok()?)
    } else {
        lo.parse().ok()?
    };
    let end = if hi.is_empty() || lo.is_empty() {
        len.checked_sub(1)?
    } else {
        hi.parse::<u64>().ok()?.min(len.checked_sub(1)?)
    };
    (start <= end).then(|| (start, end.min(start.saturating_add(CHUNK - 1))))
}
// A whole 512-cut edit, overlays and delivery files must survive a second
// sequential pass. Only file identities are retained, never playback rights.
const MAX_CHECKED: usize = 1024;
type Identity = (String, u64, u64, u64, i64, i64, i64, i64);
fn identity(hash: &str, meta: &fs::Metadata) -> Identity {
    (
        hash.to_owned(),
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.ctime(),
        meta.ctime_nsec(),
        meta.mtime(),
        meta.mtime_nsec(),
    )
}
static CHECKED: Mutex<std::collections::VecDeque<Identity>> =
    Mutex::new(std::collections::VecDeque::new());

pub(super) fn verified(path: &Path, hash: &str) -> Res<(fs::File, Identity)> {
    let mut known = CHECKED.lock().map_err(|_| DENIED)?;
    let file = knowledge::file(path)?;
    let meta = file.metadata().map_err(msg)?;
    let id = identity(hash, &meta);
    if !known.contains(&id) {
        if file_hash(path)? != hash
            || identity(hash, &fs::symlink_metadata(path).map_err(msg)?) != id
            || identity(hash, &file.metadata().map_err(msg)?) != id
        {
            return Err(TAMPER.into());
        }
        if known.len() >= MAX_CHECKED {
            known.pop_front();
        }
        known.push_back(id.clone());
    }
    Ok((file, id))
}

fn movie_path<'a>(
    receipt: &'a Value,
    key: &str,
    hash: &str,
    stamp: &str,
    frames: u32,
    frame: Option<u32>,
) -> Res<&'a str> {
    let prefix = match key {
        "final" => ws::SLOTS[5],
        "preview" => ws::SLOTS[3],
        _ => return Err(DENIED.into()),
    };
    let rel = string(&receipt["file"])?;
    if receipt["stamp"] != stamp
        || receipt["hash"] != hash
        || receipt["frames"] != frames
        || frame.is_some_and(|index| index >= frames)
        || !rel.starts_with(&format!("{prefix}/"))
        || !rel.ends_with(".mp4")
    {
        return Err(DENIED.into());
    }
    Ok(rel)
}

fn checked(
    backend: &Backend,
    profile: &str,
    project: &str,
    key: &str,
    hash: &str,
    frame: Option<u32>,
) -> Res<(PathBuf, fs::File, Identity)> {
    if !digest(hash) || !matches!(key, "preview" | "final") {
        return Err(DENIED.into());
    }
    let path = backend.production_scope(Some(profile), project, |db, w| {
        // Rebuild the approved ranges on every request. The plan already hashes
        // this exact timeline, so latest() need not load and hash it again.
        let doc = storage::doc(db, project, DOC)?;
        let plan = Plan::build(db, w, project, &doc["value"]["timeline"], false)?;
        let data = storage::doc(db, project, OUTPUT)?;
        let receipt = &data["value"][key];
        let rel = movie_path(receipt, key, hash, &plan.stamp, plan.edit.frames(), frame)?;
        intact(&plan.root, receipt)?;
        resolve(&plan.root, rel)
    })?;
    let (file, id) = verified(&path, hash)?;
    Ok((path, file, id))
}

// A frame-accurate still of the rendered movie also works when WebKit puts the video layer to sleep.
pub(super) fn still(
    backend: &Backend,
    profile: &str,
    project: &str,
    key: &str,
    hash: &str,
    index: u32,
    small: bool,
) -> Res<Value> {
    let (path, _file, id) = checked(backend, profile, project, key, hash, Some(index))?;
    let result = crate::asset_watcher::preview_at(&path, !small, Some(index))?;
    if identity(hash, &fs::symlink_metadata(&path).map_err(msg)?) != id {
        return Err(TAMPER.into());
    }
    Ok(json!(result))
}
fn read(backend: &Backend, request: HttpRequest<Vec<u8>>) -> Res<Response<Vec<u8>>> {
    let uri = request.uri();
    let parts = uri.path().split('/').collect::<Vec<_>>();
    if uri.host() != Some("localhost")
        || uri.query().is_some()
        || parts.len() != 5
        || !matches!(*request.method(), Method::HEAD | Method::GET)
    {
        return Err(DENIED.into());
    }
    let (profile, project, key, hash) = (parts[1], parts[2], parts[3], parts[4]);
    let (_, file, id) = checked(backend, profile, project, key, hash, None)?;
    let len = id.3;
    let mut res = Response::builder()
        .header("Content-Type", "video/mp4")
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if request.method() == Method::HEAD {
        return res.header("Content-Length", len).body(vec![]).map_err(msg);
    }
    let (start, end) = if let Some(range) = request.headers().get("Range") {
        let Some((start, end)) = span(range.to_str().map_err(msg)?, len) else {
            return res
                .status(416)
                .header("Content-Range", format!("bytes */{len}"))
                .body(vec![])
                .map_err(msg);
        };
        res = res
            .status(206)
            .header("Content-Range", format!("bytes {start}-{end}/{len}"));
        (start, end)
    } else {
        if len == 0 || len > 64 * 1024 * 1024 {
            return Err(DENIED.into());
        }
        (0, len - 1)
    };
    let mut bytes = vec![0u8; (end - start + 1) as usize];
    file.read_exact_at(&mut bytes, start).map_err(msg)?;
    if identity(hash, &file.metadata().map_err(msg)?) != id {
        return Err(TAMPER.into());
    }
    res.header("Content-Length", bytes.len())
        .body(bytes)
        .map_err(msg)
}
pub(crate) fn protocol(
    ctx: UriSchemeContext<'_, Wry>,
    req: HttpRequest<Vec<u8>>,
    res: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let main = ctx.webview_label() == "main";
    tauri::async_runtime::spawn_blocking(move || {
        let response = if main {
            app.try_state::<Backend>().and_then(|b| read(&b, req).ok())
        } else {
            None
        };
        res.respond(response.unwrap_or_else(|| {
            Response::builder()
                .status(403)
                .body(Vec::<u8>::new())
                .unwrap()
        }));
    });
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streaming_file_hash_matches_saved_digests_across_read_boundaries() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let bytes: Vec<u8> = (0..(2 * 128 * 1024 + 17)).map(|i| i as u8).collect();
        let mut at = 0;
        for end in [0, 3, 64, 128 * 1024, bytes.len()] {
            file.write_all(&bytes[at..end]).unwrap();
            assert_eq!(file_hash(file.path()).unwrap(), ws::sha(&bytes[..end]));
            at = end;
        }
    }

    #[test]
    fn verified_movie_rejects_changed_content_hash_and_links_after_a_hit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("movie.mp4");
        let hash = ws::sha(b"first");
        fs::write(&path, b"first").unwrap();
        verified(&path, &hash).unwrap();
        verified(&path, &hash).unwrap();
        assert!(verified(&path, &ws::sha(b"other")).is_err());
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.write_all_at(b"other", 0).unwrap();
        file.set_modified(std::time::UNIX_EPOCH).unwrap();
        assert!(verified(&path, &hash).is_err());
        let next = ws::sha(b"other");
        verified(&path, &next).unwrap();
        let link = dir.path().join("link.mp4");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(verified(&link, &next).is_err());
        fs::hard_link(&path, dir.path().join("copy.mp4")).unwrap();
        assert!(verified(&path, &next).is_err());
    }

    #[test]
    fn movie_requires_current_edit_receipt_and_half_open_frame_range() {
        let file = format!("{}/movie.mp4", ws::SLOTS[5]);
        let receipt = json!({"file":file, "stamp":"cut", "hash":"movie", "frames":43200});
        let check =
            |key, hash, stamp, frames, index| movie_path(&receipt, key, hash, stamp, frames, index);
        assert_eq!(
            check("final", "movie", "cut", 43200, Some(43199)).unwrap(),
            file
        );
        assert!(check("final", "movie", "cut", 43200, Some(43200)).is_err());
        assert!(check("final", "movie", "old", 43200, None).is_err());
        assert!(check("final", "other", "cut", 43200, None).is_err());
        assert!(check("final", "movie", "cut", 43199, None).is_err());
        assert!(check("preview", "movie", "cut", 43200, None).is_err());
    }

    #[test]
    fn webkit_single_ranges() {
        assert_eq!(span("bytes=0-1", 333), Some((0, 1)));
        assert_eq!(span("bytes=-15", 333), Some((318, 332)));
        assert_eq!(span("bytes=15-", 333), Some((15, 332)));
        assert_eq!(span("bytes=15-", CHUNK + 88), Some((15, CHUNK + 14)));
        for s in [
            "",
            "bytes=0-1,3-8",
            "bytes=2-1",
            "bytes=-0",
            "bytes=333-",
            "bytes=18446744073709551615-",
        ] {
            assert_eq!(span(s, 333), None)
        }
    }
}
