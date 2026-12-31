//! Project-scoped operations for sheets, staging and prompt versions.
pub mod bridge;
mod connectors;
mod draft;
mod media;
mod model;
pub mod policy;
mod schedule;
mod takes;
pub mod timeline;
#[cfg(feature = "app-qa")]
pub(crate) use takes::integrity;
mod feedback;
mod localvideo;
pub mod previs;
mod review;
mod review_changes;
mod review_scan;
mod rough_cut;
mod versions;
use crate::{
    asset_watcher,
    inspection::{Check, Operation},
    knowledge::{self, resolve, DENIED},
    rule_gate::{self as gate, Exception},
    storage::{self, msg, now, uid},
    studio::{Backend, Workspace, CHANGED},
    workspace_sync::{self as ws, WorkspaceProfile},
    Res,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::AppHandle;

const DOC: &str = "production";
const INVALID: &str = "씬과 연출 데이터 형식을 확인하세요.";
const STALE: &str = "시트 원본이 변경되었거나 없습니다. 다시 연결하고 승인하세요.";
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Task {
    Load,
    Timeline {
        request: timeline::Request,
    },
    Schedule {
        request: schedule::Request,
    },
    Save {
        rev: i64,
        body: Value,
        board: Value,
    },
    Reference {
        rel: String,
    },
    Check {
        rev: i64,
        action: Operation,
        #[serde(default)]
        exceptions: Vec<Exception>,
    },
    Publish {
        rev: i64,
        #[serde(default)]
        exceptions: Vec<Exception>,
        summary: String,
    },
    ImportModel,
    Model {
        hash: String,
    },
    Begin {
        rev: i64,
    },
    BeginRough {
        rev: i64,
    },
    LatestRough,
    PlayRough {
        digest: String,
        frame: Option<u32>,
    },
    Frame {
        job: String,
        index: u32,
        color: String,
        depth: Option<String>,
    },
    Finish {
        job: String,
    },
    Cancel {
        job: String,
    },
    Reveal {
        file: String,
    },
    Still {
        file: String,
        #[serde(default)]
        frame: u32,
    },
    Bridge {
        request: bridge::Request,
    },
    Mode {
        mode: policy::Mode,
        limit: Option<String>,
        confirmed: bool,
    },
    Take {
        request: takes::Request,
    },
    LocalVideo {
        request: localvideo::Request,
    },
    Changes {
        request: review_changes::Request,
    },
    Connect {
        request: connectors::Request,
    },
}
#[cfg(feature = "app-qa")]
impl Task {
    pub fn allowed_in_qa(&self) -> bool {
        match self {
            Task::Check { action, .. } => matches!(action, Operation::Inspect),
            Task::Connect { request } => request.allowed_in_qa(),
            Task::Reveal { .. } => false,
            Task::Timeline { request } => request.allowed_in_qa(),
            _ => true,
        }
    }
}

fn active(w: &Workspace, project: &str) -> Res<()> {
    if w.profile.prefs.project.as_deref() != Some(project) {
        return Err(CHANGED.into());
    }
    w.project(project).map(|_| ())
}
fn items(v: &Value) -> Res<&[Value]> {
    v.as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| INVALID.into())
}
fn string(v: &Value) -> Res<&str> {
    v.as_str().ok_or_else(|| INVALID.into())
}
fn digest(v: &str) -> bool {
    v.len() == 64
        && v.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
// Archive members use the same streaming implementation over a bounded reader.
fn stream_hash(f: &mut impl Read, check: &impl Fn() -> Res<()>) -> Res<String> {
    let mut buf = vec![0; 128 * 1024];
    // Use the system's streaming SHA-256 in every macOS build. Only each
    // individual read is bounded by CC_LONG, not the size of the movie.
    #[cfg(target_os = "macos")]
    let hash = {
        // CommonCrypto/CommonDigest.h: CC_SHA256_CTX, CC_LONG = uint32_t.
        #[repr(C)]
        #[derive(Default)]
        struct Context {
            count: [u32; 2],
            hash: [u32; 8],
            wbuf: [u32; 16],
        }
        extern "C" {
            fn CC_SHA256_Init(ctx: *mut Context) -> libc::c_int;
            fn CC_SHA256_Update(
                ctx: *mut Context,
                data: *const libc::c_void,
                len: u32,
            ) -> libc::c_int;
            fn CC_SHA256_Final(out: *mut u8, ctx: *mut Context) -> libc::c_int;
        }
        let mut ctx = Context::default();
        let mut out = [0u8; 32];
        // SAFETY: the context is exclusive, each call consumes only the bytes
        // just read, and Final writes exactly CC_SHA256_DIGEST_LENGTH bytes.
        unsafe {
            CC_SHA256_Init(&mut ctx);
            loop {
                check()?;
                let n = f.read(&mut buf).map_err(msg)?;
                if n == 0 {
                    break;
                }
                CC_SHA256_Update(&mut ctx, buf.as_ptr().cast(), n as u32);
            }
            CC_SHA256_Final(out.as_mut_ptr(), &mut ctx);
        }
        ws::hex(&out)
    };
    #[cfg(not(target_os = "macos"))]
    let hash = {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        loop {
            check()?;
            let n = f.read(&mut buf).map_err(msg)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n])
        }
        ws::hex(&hash.finalize())
    };
    Ok(hash)
}
fn file_hash(path: &Path) -> Res<String> {
    use std::os::unix::fs::MetadataExt;

    let mut f = knowledge::file(path)?;
    let before = f.metadata().map_err(msg)?;
    let hash = stream_hash(&mut f, &|| Ok(()))?;
    let after = f.metadata().map_err(msg)?;
    if before.len() != after.len()
        || before.modified().map_err(msg)? != after.modified().map_err(msg)?
        || before.ctime() != after.ctime()
        || before.ctime_nsec() != after.ctime_nsec()
        || !knowledge::regular_original(&after)
    {
        return Err(STALE.into());
    }
    Ok(hash)
}
fn read_blob(p: &Path, max: u64) -> Res<Vec<u8>> {
    let f = knowledge::file(p)?;
    if f.metadata().map_err(msg)?.len() > max {
        return Err("파일 크기 한도를 넘었습니다.".into());
    }
    let mut data = Vec::new();
    f.take(max + 1).read_to_end(&mut data).map_err(msg)?;
    if data.is_empty() || data.len() as u64 > max {
        return Err("비어 있거나 너무 큰 파일입니다.".into());
    }
    Ok(data)
}
fn folder(root: &Path, rel: &str) -> Res<PathBuf> {
    let dir = resolve(root, rel)?;
    if !dir.exists() {
        fs::create_dir(&dir).map_err(msg)?;
    }
    knowledge::root_dir(&dir)
}
fn write_new(path: &Path, bytes: &[u8]) -> Res<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(DENIED)?).map_err(msg)?;
    tmp.write_all(bytes).map_err(msg)?;
    tmp.as_file().sync_all().map_err(msg)?;
    tmp.persist_noclobber(path)
        .map_err(|_| "이름이 겹치거나 저장할 수 없는 파일입니다.")?;
    Ok(())
}
fn asset_folder(p: &WorkspaceProfile, work: &ws::Project, category: &str) -> Res<PathBuf> {
    let mut dir = p.assets_root.clone();
    for name in [&work.genre, &work.title, category] {
        if !knowledge::valid_part(name) {
            return Err(DENIED.into());
        }
        dir = folder(&dir, name)?;
    }
    Ok(dir)
}

impl Backend {
    fn production_scope<T>(
        &self,
        profile: Option<&str>,
        project: &str,
        f: impl FnOnce(&mut Connection, &mut Workspace) -> Res<T>,
    ) -> Res<T> {
        let mut s = self.lock()?;
        let (db, w) = s.active(profile)?;
        active(w, project)?;
        f(db, w)
    }
    pub fn production(
        &self,
        app: &AppHandle,
        owner: &str,
        profile: Option<&str>,
        project: &str,
        task: Task,
    ) -> Res<Value> {
        use Task::*;
        let profile = profile.ok_or(CHANGED)?;
        let scope = |profile: &str| {
            self.production_scope(Some(profile), project, |_, w| {
                Ok((w.profile.clone(), w.project(project)?.clone()))
            })
        };
        match task {
            Timeline { request } => self.timeline(app, owner, profile, project, request),
            Schedule { request } => self.schedule(profile, project, request),
            Check {
                rev,
                action,
                exceptions,
            } => {
                let (check, ctx) = self.production_scope(Some(profile), project, |db, w| {
                    let scene = draft::Scene::open(db, w, project, rev)?;
                    let check = scene.check(w, project, action, exceptions)?;
                    let ctx = w.query(db, Some(project), check.context())?;
                    Ok((check, ctx))
                })?;
                let report = self.inspect(owner, Some(profile), check)?;
                Ok(json!({"report":report,"context":ctx}))
            }
            ImportModel => {
                let (p, work) = scope(profile)?;
                let Some(path) = model::choose() else {
                    return Ok(Value::Null);
                };
                let data = model::import(&path)?;
                self.production_scope(Some(profile), project, |_, _| model::store(&p, &work, data))
            }
            Model { hash } => {
                let (p, work) = scope(profile)?;
                model::load(&p, &work, &hash)
            }
            Frame {
                job,
                index,
                color,
                depth,
            } => self.frame(profile, project, &job, index, color, depth),
            Cancel { job } => self.cancel_render(profile, project, &job),
            Finish { job } => self.finish_render(app, profile, project, &job),
            Bridge { request } => self.bridge(app, profile, project, request),
            Mode {
                mode,
                limit,
                confirmed,
            } => {
                if !confirmed {
                    return Err("실행 방식과 한도를 직접 확인하세요.".into());
                }
                let (p, intent) = self.production_scope(Some(profile), project, |db, w| {
                    if mode == policy::Mode::Auto {
                        crate::credit_budget::validate_cap(
                            db,
                            project,
                            limit
                                .as_deref()
                                .ok_or("자동 모드는 시작 전에 한도가 필요합니다.")?,
                        )?
                    }
                    Ok((w.profile.clone(), w.policy.prepare()))
                })?;
                let account = if mode == policy::Mode::Manual {
                    None
                } else {
                    connectors::account(&p)
                };
                self.production_scope(Some(profile), project, |db, w| {
                    if !w.policy.current(&intent) {
                        return Err(CHANGED.into());
                    }
                    w.policy
                        .set(db, project, mode, limit.as_deref(), confirmed, account)
                })
            }
            Take { request } => self.take(app, profile, project, request),
            Changes { request } => self.changes(app, profile, project, request),
            // Reading the two queues while opening the Tools panel must never
            // compete with a provider operation or with each other.
            LocalVideo {
                request: request @ localvideo::Request::List {},
            } => self.local_video(app, profile, project, request),
            Connect {
                request: request @ (connectors::Request::Jobs | connectors::Request::Ledger),
            } => self.connect(app, profile, project, request),
            LocalVideo { request } => {
                let _guard = self
                    .producer
                    .try_lock()
                    .map_err(|_| "이미 연결 작업을 처리 중입니다.")?;
                scope(profile)?;
                self.local_video(app, profile, project, request)
            }
            Connect { request } => {
                let _guard = self
                    .producer
                    .try_lock()
                    .map_err(|_| "이미 연결 작업을 처리 중입니다.")?;
                scope(profile)?;
                self.connect(app, profile, project, request)
            }
            task => self.production_scope(Some(profile), project, |db, w| match task {
                Load => {
                    schedule::automatic(db, w, project);
                    let mut result = draft::load(db, w, project)?;
                    result["backupFailed"] =
                        json!(w.profile.backup_dir.is_some() && schedule::failed(db, project)?);
                    Ok(result)
                }
                Save { rev, body, board } => {
                    let next = draft::save(db, w, project, rev, &body, &board)?;
                    schedule::automatic(db, w, project);
                    Ok(next)
                }
                Reference { rel } => draft::reference(db, &w.profile, &rel),
                Publish {
                    rev,
                    exceptions,
                    summary,
                } => versions::publish(db, w, project, rev, exceptions, &summary),
                Begin { rev } => self.begin_render(db, w, project, rev, false),
                BeginRough { rev } => self.begin_render(db, w, project, rev, true),
                LatestRough => rough_cut::latest(db, project),
                PlayRough { digest, frame } => rough_cut::play(db, w, project, &digest, frame),
                Still { file, frame } => previs::artifact(db, w, project, &file, Some(frame)),
                Reveal { file } => previs::artifact(db, w, project, &file, None),
                _ => Err(DENIED.into()),
            }),
        }
    }
}
