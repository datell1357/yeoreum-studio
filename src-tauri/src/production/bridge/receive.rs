use super::*;
use std::ffi::CString;
use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};
const FAILED: &str = "작업 결과를 이동하지 못했습니다. 다운로드 위치와 원본을 확인하세요.";

fn inbox(app: &AppHandle) -> Res<PathBuf> {
    #[cfg(feature = "app-qa")]
    {
        let _ = app;
        folder(
            &knowledge::root_dir(&crate::qa::folder().map_err(msg)?)?,
            "수신함",
        )
    }
    #[cfg(not(feature = "app-qa"))]
    {
        knowledge::root_dir(&app.path().download_dir().map_err(|_| FAILED)?)
    }
}
pub(super) struct Ticket {
    pub file: String,
    ext: String,
    pub started: i64,
    pub download: Option<u64>,
    dir: PathBuf,
}
impl Ticket {
    pub fn issue(app: &AppHandle, kind: &str, ext: String) -> Res<Self> {
        if !matches!(
            (kind, ext.as_str()),
            ("video", "mp4") | ("image", "png" | "jpg" | "jpeg" | "ysimage")
        ) {
            return Err(DENIED.into());
        }
        let dir = inbox(app)?;
        let file = format!("Yeoreum-{}.{ext}", uid());
        if resolve(&dir, &file)?.try_exists().map_err(msg)? {
            return Err(FAILED.into());
        }
        Ok(Self {
            file,
            ext,
            dir,
            started: now(),
            download: None,
        })
    }
    fn completed(&self, download: u64, bytes: u64) -> Res<(PathBuf, &str)> {
        if Some(download) != self.download
            || bytes == 0
            || !(0..600_000).contains(&(now() - self.started))
        {
            return Err(DENIED.into());
        }
        let path = resolve(&self.dir, &self.file)?;
        let mut file = knowledge::file(&path)?;
        let meta = file.metadata().map_err(msg)?;
        if meta.len() != bytes
            || storage::millis(meta.created().map_err(msg)?) < self.started - 1000
        {
            return Err(FAILED.into());
        }
        for suffix in [".crdownload", ".part"] {
            if resolve(&self.dir, &format!("{}{suffix}", self.file))?
                .try_exists()
                .map_err(msg)?
            {
                return Err(FAILED.into());
            }
        }
        // Only an untyped image ticket may infer its format. Explicit names stay strict.
        let ext = if self.ext == "ysimage" {
            let mut header = [0; 8];
            file.read_exact(&mut header).map_err(msg)?;
            media::image_ext(&header)?
        } else {
            self.ext.as_str()
        };
        Ok((path, ext))
    }
}
pub(in crate::production) fn move_new(source: &Path, dest: &Path, hash: &str) -> Res<()> {
    let f = knowledge::file(source)?;
    let stat = f.metadata().map_err(msg)?;
    if dest.try_exists().map_err(msg)? || file_hash(source)? != hash {
        return Err(FAILED.into());
    }
    let from = CString::new(source.as_os_str().as_bytes()).map_err(msg)?;
    let to = CString::new(dest.as_os_str().as_bytes()).map_err(msg)?;
    // The kernel enforces no replacement even if another process wins the race.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } == 0 {
        let moved = knowledge::file(dest)?.metadata().map_err(msg)?;
        if (stat.dev(), stat.ino()) != (moved.dev(), moved.ino()) || file_hash(dest)? != hash {
            return Err(FAILED.into());
        }
        return Ok(());
    }
    if std::io::Error::last_os_error().raw_os_error() != Some(libc::EXDEV) {
        return Err(FAILED.into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(dest.parent().ok_or(DENIED)?).map_err(msg)?;
    std::io::copy(&mut f.take(stat.len()), &mut temp).map_err(msg)?;
    temp.as_file().sync_all().map_err(msg)?;
    if file_hash(temp.path())? != hash {
        return Err(FAILED.into());
    }
    let current = knowledge::file(source)?.metadata().map_err(msg)?;
    if (current.dev(), current.ino()) != (stat.dev(), stat.ino()) || file_hash(source)? != hash {
        return Err(FAILED.into());
    }
    temp.persist_noclobber(dest).map_err(|_| FAILED)?;
    if file_hash(dest)? != hash {
        return Err(FAILED.into());
    }
    fs::remove_file(source)
        .map_err(|_| "대상에 저장했지만 원래 수신 파일을 옮기지 못했습니다.".to_string())
}
pub(super) fn accept(
    app: &AppHandle,
    db: &mut Connection,
    w: &mut Workspace,
    job: &Job,
    download: u64,
    bytes: u64,
) -> Res<Value> {
    let project = &job.project;
    let ticket = job.ticket.as_ref().ok_or(DENIED)?;
    let (src, ext) = ticket.completed(download, bytes)?;
    let info = media::inspect(app, &src, ext)?;
    if job.kind != info.kind || inbox(app)? != ticket.dir {
        return Err(DENIED.into());
    }
    let video = job.kind == "video";
    let mut root = w.locate(db, Some(project))?;
    let (dir, category) = if video {
        (folder(&root, ws::SLOTS[2])?, "영상")
    } else {
        root = w.profile.assets_root.clone();
        (
            asset_folder(&w.profile, w.project(project)?, job.category)?,
            job.category,
        )
    };
    let file = format!("{}_{}_{}.{ext}", category, job.platform, &uid()[..12]);
    let path = resolve(&dir, &file)?;
    let rel = knowledge::path_text(path.strip_prefix(root).map_err(|_| DENIED)?);
    move_new(&src, &path, &info.hash)?;
    let mut imported = None;
    let result = (|| {
        if !video {
            w.count = asset_watcher::sync(db, &w.profile)?;
            asset_watcher::enrich(db, &w.profile, &rel)?;
            let r = draft::reference(db, &w.profile, &rel)?;
            if r["hash"] != info.hash {
                return Err(STALE.into());
            }
            imported = Some(r);
        }
        takes::register(db, w, project, &job.version, &rel, &info, "web_bridge")
    })();
    match result {
        Ok(mut data) => {
            data["ref"] = json!(imported);
            Ok(data)
        }
        Err(e) => {
            move_new(&path, &src, &info.hash)
                .map_err(|_| "등록이 중단됐습니다. 작품 폴더 안의 미등록 결과를 확인하세요.")?;
            if !video {
                w.count = asset_watcher::sync(db, &w.profile)?
            }
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unnamed_image_ticket_uses_only_png_or_jpeg_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let t = Ticket {
            file: "ticket.ysimage".into(),
            ext: "ysimage".into(),
            dir: tmp.path().canonicalize().unwrap(),
            started: now(),
            download: Some(42),
        };
        let path = t.dir.join(&t.file);
        fs::write(&path, b"\xff\xd8\xff\xe0\0\x10JF").unwrap();
        assert_eq!(t.completed(42, 8).unwrap().1, "jpg");
        fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();
        assert_eq!(t.completed(42, 8).unwrap().1, "png");
        fs::write(&path, b"GIF89a\0\0").unwrap();
        assert!(t.completed(42, 8).is_err());
    }

    #[test]
    fn ticket_refuses_unrelated_partial_expired_linked_and_overwrite() {
        let tmp = tempfile::Builder::new()
            .prefix("receipt-")
            .tempdir()
            .unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let file = dir.join("ticket.mp4");
        let other = dir.join("unrelated.mp4");
        let mut t = Ticket {
            file: "ticket.mp4".into(),
            ext: "mp4".into(),
            dir: dir.clone(),
            started: now(),
            download: Some(41),
        };
        fs::write(&file, b"abc").unwrap();
        fs::write(&other, b"old").unwrap();
        assert!(t.completed(42, 3).is_err());
        assert!(t.completed(41, 4).is_err());
        t.started -= 600_001;
        assert!(t.completed(41, 3).is_err());
        t.started = now();
        let part = dir.join("ticket.mp4.crdownload");
        fs::write(&part, b"partial").unwrap();
        assert!(t.completed(41, 3).is_err());
        fs::remove_file(part).unwrap();
        let hash = file_hash(&file).unwrap();
        assert!(move_new(&file, &other, &hash).is_err());
        assert_eq!(fs::read(other).unwrap(), b"old");
        let link = dir.join("link");
        fs::hard_link(&file, &link).unwrap();
        assert!(t.completed(41, 3).is_err());
        fs::remove_file(link).unwrap();
        let dst = dir.join("destination");
        move_new(&t.completed(41, 3).unwrap().0, &dst, &hash).unwrap();
        assert!(!file.exists());
        assert_eq!(file_hash(&dst).unwrap(), hash);
        std::os::unix::fs::symlink(&dst, &file).unwrap();
        assert!(t.completed(41, 3).is_err());
    }
}
