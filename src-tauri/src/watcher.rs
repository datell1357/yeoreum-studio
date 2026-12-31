use crate::{
    asset_watcher as assets,
    knowledge::{path_text, valid_part},
    storage,
    workspace_sync::{RecentWrites, WorkspaceProfile},
    Res,
};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Default, Serialize, Debug)]
pub struct Changes {
    pub wiki: BTreeSet<String>,
    pub works: BTreeSet<String>,
    pub rules: bool,
    pub assets: bool,
    pub rescan: bool,
}
impl Changes {
    pub fn any(&self) -> bool {
        self.rescan || self.assets || self.rules || !self.wiki.is_empty() || !self.works.is_empty()
    }
}
pub struct Batch {
    pub paths: BTreeSet<PathBuf>,
    pub rescan: bool,
}
impl Batch {
    pub fn changes(self, p: &WorkspaceProfile, writes: &RecentWrites) -> Changes {
        let mut c = Changes {
            rescan: self.rescan,
            ..Default::default()
        };
        let roots =
            [&p.wiki_root, &p.works_root, &p.assets_root].map(|r| PathBuf::from(path_text(r)));
        for path in self.paths {
            let path = PathBuf::from(path_text(&path));
            if writes.is_self(&path) {
                continue;
            }
            for (i, root) in roots.iter().enumerate() {
                let Ok(rel) = path.strip_prefix(root) else {
                    continue;
                };
                if rel.as_os_str().is_empty() {
                    c.rescan = true;
                    break;
                }
                let rel = path_text(rel);
                if rel.split('/').any(|part| !valid_part(part)) {
                    continue;
                }
                match i {
                    0 if rel.eq_ignore_ascii_case("rules")
                        || rel.to_lowercase().starts_with("rules/") =>
                    {
                        c.rules = true
                    }
                    0 if rel.to_lowercase().ends_with(".md") => {
                        c.wiki.insert(rel);
                    }
                    0 if path.is_dir() || (!path.exists() && path.extension().is_none()) => {
                        c.rescan = true
                    }
                    1 => {
                        c.works.insert(rel);
                    }
                    2 => c.assets = true,
                    _ => {}
                }
                break;
            }
        }
        c
    }
}

pub struct Watch {
    _handle: RecommendedWatcher,
    stop: Arc<AtomicBool>,
    hashes: SyncSender<()>,
}
impl Watch {
    pub fn wake(&self) {
        let _ = self.hashes.try_send(());
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release)
    }
}
enum Signal {
    Paths(Vec<PathBuf>),
    Rescan,
}
fn batches(rx: Receiver<Signal>, stop: Arc<AtomicBool>, mut notify: impl FnMut(Batch)) {
    while let Ok(first) = rx.recv() {
        let mut batch = Batch {
            paths: BTreeSet::new(),
            rescan: false,
        };
        let mut next = first;
        let start = Instant::now();
        loop {
            if stop.load(Ordering::Acquire) {
                return;
            }
            match next {
                Signal::Paths(paths) if !batch.rescan => batch.paths.extend(paths),
                Signal::Rescan => batch.rescan = true,
                _ => {}
            }
            if batch.paths.len() > 2048 {
                batch.paths.clear();
                batch.rescan = true;
            }
            if start.elapsed() > Duration::from_secs(2) {
                break;
            }
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(v) => next = v,
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(_) => return,
            }
        }
        if !stop.load(Ordering::Acquire) {
            notify(batch)
        }
    }
}
pub fn subscribe(
    p: &WorkspaceProfile,
    dbfile: PathBuf,
    notify: impl FnMut(Batch) + Send + 'static,
    finished: impl Fn(usize, usize) + Send + 'static,
) -> Res<Watch> {
    let (tx, rx) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |e: notify::Result<Event>| {
        let s = match e {
            Ok(e) if matches!(e.kind, EventKind::Access(_)) => return,
            Ok(e) if !e.need_rescan() && !e.paths.is_empty() => Signal::Paths(e.paths),
            _ => Signal::Rescan,
        };
        let _ = tx.send(s);
    })
    .map_err(|_| "파일 변경 감시를 시작할 수 없습니다.")?;
    for path in [&p.wiki_root, &p.assets_root, &p.works_root] {
        watcher
            .watch(path, RecursiveMode::Recursive)
            .map_err(|_| "폴더 읽기 권한을 확인하세요.")?;
    }
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    thread::spawn(move || batches(rx, flag, notify));
    let (hashes, requests) = mpsc::sync_channel(1);
    let flag = stop.clone();
    let profile = p.clone();
    thread::spawn(move || {
        let Ok(db) = storage::open(&dbfile) else {
            finished(0, 1);
            return;
        };
        while requests.recv().is_ok() {
            if flag.load(Ordering::Acquire) {
                return;
            }
            let Ok(pending) = assets::pending(&db, &profile.id) else {
                finished(0, 1);
                continue;
            };
            if pending.is_empty() {
                continue;
            }
            let mut failed = 0;
            let mut done = 0;
            for rel in pending {
                if flag.load(Ordering::Acquire) {
                    return;
                }
                if assets::enrich(&db, &profile, &rel).is_err() {
                    failed += 1
                } else {
                    done += 1
                }
                if (done + failed) % 24 == 0 {
                    thread::sleep(Duration::from_millis(20))
                }
            }
            if !flag.load(Ordering::Acquire) {
                finished(done, failed)
            }
        }
    });
    Ok(Watch {
        _handle: watcher,
        stop,
        hashes,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace_sync as ws;
    #[test]
    #[ignore = "macOS FSEvents 권한이 필요한 통합 검사"]
    fn native_watch_coalesces_three_roots_and_ignores_own_writes() {
        let t = tempfile::Builder::new()
            .prefix("studio-watch-")
            .tempdir()
            .unwrap();
        let dbfile = t.path().join("studio.sqlite");
        let db = storage::open(&dbfile).unwrap();
        let p = ws::blank(&db, &t.path().canonicalize().unwrap(), "검증").unwrap();
        ws::store(&db, &p).unwrap();
        let (tx, rx) = mpsc::channel();
        let (done, complete) = mpsc::channel();
        let watch = subscribe(
            &p,
            dbfile,
            move |b| {
                let _ = tx.send(b);
            },
            move |n, e| {
                let _ = done.send((n, e));
            },
        )
        .unwrap();
        let mut writes = RecentWrites::default();
        let own = p.wiki_root.join("저장.md");
        let hash = ws::write_atomic(&own, "직접", None).unwrap();
        writes.mark(&own, hash);
        let started = Instant::now();
        for text in ["초안", "수정", "완성"] {
            std::fs::write(p.wiki_root.join("검수.md"), text).unwrap();
        }
        std::fs::write(p.works_root.join(ws::STATUS), "# 외부").unwrap();
        std::fs::write(
            p.assets_root.join("그림.png"),
            include_bytes!("../icons/icon.png"),
        )
        .unwrap();
        let mut found = [false; 3];
        while started.elapsed() < Duration::from_secs(6) && !found.iter().all(|x| *x) {
            let Ok(b) = rx.recv_timeout(Duration::from_secs(3)) else {
                break;
            };
            let c = b.changes(&p, &writes);
            assert!(!c.wiki.contains("저장.md"));
            found[0] |= c.wiki.contains("검수.md");
            found[1] |= c.works.contains(ws::STATUS);
            found[2] |= c.assets;
        }
        eprintln!(
            "측정 FSEvents {:?}, 250ms 디바운스 포함 {:?} ",
            found,
            started.elapsed()
        );
        assert_eq!(found, [true; 3]);
        assert!(started.elapsed() >= Duration::from_millis(240));
        assert_eq!(assets::sync(&db, &p).unwrap().ready, 1);
        watch.wake();
        assert_eq!(
            complete.recv_timeout(Duration::from_secs(4)).unwrap(),
            (1, 0)
        );
        assert!(assets::pending(&db, &p.id).unwrap().is_empty());
    }
}
