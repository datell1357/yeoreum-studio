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
type Identity = (String, u64, u64, u64, i64, i64);
fn identity(hash: &str, meta: &fs::Metadata) -> Identity {
    (
        hash.to_owned(),
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.ctime(),
        meta.ctime_nsec(),
    )
}
static CHECKED: Mutex<std::collections::VecDeque<Identity>> =
    Mutex::new(std::collections::VecDeque::new());

pub(super) fn verified(path: &Path, hash: &str) -> Res<(fs::File, Identity)> {
    let file = knowledge::file(path)?;
    let meta = file.metadata().map_err(msg)?;
    let id = identity(hash, &meta);
    {
        let mut known = CHECKED.lock().map_err(|_| DENIED)?;
        if !known.contains(&id) {
            if file_hash(path)? != hash || identity(hash, &fs::metadata(path).map_err(msg)?) != id {
                return Err(TAMPER.into());
            }
            if known.len() >= 128 {
                known.pop_front();
            }
            known.push_back(id.clone());
        }
    }
    Ok((file, id))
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
        let data = latest(db, project)?;
        // Recheck the approved interval even for a previously issued 0.4 movie URL.
        let doc = storage::doc(db, project, DOC)?;
        Plan::build(db, w, project, &doc["value"]["timeline"], false)?;
        let rel = string(&data[key]["file"])?;
        if let Some(index) = frame {
            if index as u64 >= data[key]["frames"].as_u64().ok_or(DENIED)? {
                return Err(DENIED.into());
            }
        }
        let prefix = if key == "final" {
            ws::SLOTS[5]
        } else {
            ws::SLOTS[3]
        };
        if data[key]["hash"] != hash
            || !rel.starts_with(&format!("{prefix}/"))
            || !rel.ends_with(".mp4")
        {
            return Err(DENIED.into());
        }
        resolve(&w.locate(db, Some(project))?, rel)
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
    if identity(hash, &fs::metadata(&path).map_err(msg)?) != id {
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
