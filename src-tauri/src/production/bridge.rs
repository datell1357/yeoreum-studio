//! Per-job, short-lived loopback connection. There is deliberately no remote submit command.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{net::TcpListener, thread, time::Duration};
use tauri::Manager;
use zeroize::Zeroizing;
mod http;
mod receive;
pub(super) use receive::move_new;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Prepare {
        rev: i64,
        version: String,
        media: String,
        role: String,
        approved: bool,
        #[serde(default)]
        exceptions: Vec<Exception>,
    },
    Status,
    Cancel,
    Location,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Message {
    Pair {
        key: String,
    },
    Claim {
        key: String,
        tab: u64,
        site: String,
    },
    Filled {
        key: String,
        tab: u64,
        hashes: Vec<String>,
        text: String,
    },
    Ticket {
        key: String,
        tab: u64,
        ext: String,
    },
    Started {
        key: String,
        tab: u64,
        download: u64,
    },
    Complete {
        key: String,
        tab: u64,
        download: u64,
        bytes: u64,
    },
    Stop {
        key: String,
    },
}
#[derive(Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Stage {
    Pairing,
    Connected,
    Filling,
    Waiting,
    Receiving,
    Done,
    Failed,
    Expired,
}

pub struct Job {
    id: String,
    project: String,
    rev: i64,
    version: String,
    exceptions: Vec<Exception>,
    platform: String,
    kind: String,
    category: &'static str,
    port: u16,
    expires: i64,
    stage: Stage,
    key: Zeroizing<String>,
    origin: String,
    tab: Option<u64>,
    hashes: Vec<String>,
    prompt_hash: String,
    ticket: Option<receive::Ticket>,
    result: Value,
    error: Option<String>,
}

fn new_key() -> Zeroizing<String> {
    Zeroizing::new(uuid::Uuid::new_v4().simple().to_string())
}
fn allowed(platform: &str, site: &str) -> bool {
    #[cfg(feature = "app-qa")]
    {
        let Some(port) = std::env::var("STUDIO_QA_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
        else {
            return false;
        };
        matches!(
            platform,
            "gemini" | "dreamina" | "xbrush" | "capcut" | "higgsfield"
        ) && port >= 1024
            && site == format!("http://127.0.0.1:{port}")
    }
    #[cfg(not(feature = "app-qa"))]
    {
        let spec = match platform {
            "gemini" => include_str!("../../extension/sites/gemini.json"),
            "dreamina" => include_str!("../../extension/sites/dreamina.json"),
            "higgsfield" => include_str!("../../extension/sites/higgsfield.json"),
            "capcut" => include_str!("../../extension/sites/capcut.json"),
            "xbrush" => include_str!("../../extension/sites/xbrush.json"),
            _ => return false,
        };
        site.starts_with("https://")
            && serde_json::from_str::<Value>(spec).is_ok_and(|v| v["origin"] == site)
    }
}
fn verified(db: &Connection, w: &Workspace, job: &Job) -> Res<draft::Scene> {
    let scene =
        connectors::target_version(db, w, &job.project, job.rev, &job.version, &job.platform)?;
    let check = scene.check(w, &job.project, Operation::Inspect, job.exceptions.clone())?;
    if check.input.adapter != "web_bridge" || check.input.submit || check.input.paid {
        return Err(DENIED.into());
    }
    knowledge::ensure_safe(&check.input.text)?;
    w.receipt(db, &check)?;
    Ok(scene)
}
fn payload(db: &Connection, w: &Workspace, job: &mut Job) -> Res<Value> {
    let scene = verified(db, w, job)?;
    let prompt = draft::raw(&scene.shot)?;
    let mut files = vec![];
    let mut remaining = 32_u64 << 20;
    let mut push = |path: &Path, hash: &str| -> Res<()> {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime = match ext.as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "webp" => "image/webp",
            "mp4" => "video/mp4",
            _ => return Err("참조는 PNG, JPEG, WebP, MP4 파일로 연결하세요.".into()),
        };
        let bytes = read_blob(path, remaining)?;
        if ws::sha(&bytes) != hash {
            return Err(STALE.into());
        }
        remaining -= bytes.len() as u64;
        let name = format!("reference-{:02}.{ext}", files.len() + 1);
        files.push(json!({"name":name,"mime":mime,"sha256":hash,"data":STANDARD.encode(bytes)}));
        Ok(())
    };
    for r in items(&scene.shot["refs"])? {
        let path = asset_watcher::asset_path(db, &w.profile, string(&r["rel"])?)?;
        push(&path, string(&r["hash"])?)?
    }
    let receipt = takes::report(db, &job.project, &job.version)?;
    if let (_, Some(take)) = takes::lineage(db, w, &job.project, &scene.id, &receipt)? {
        push(&take.path, &take.hash)?
    }
    job.hashes = files
        .iter()
        .map(|v| v["sha256"].as_str().unwrap_or_default().to_owned())
        .collect();
    job.prompt_hash = ws::sha(prompt.as_bytes());
    Ok(json!({"prompt":prompt,"files":files,"requires_human_submit":true}))
}
impl Job {
    fn live(&mut self) -> bool {
        if matches!(self.stage, Stage::Done | Stage::Failed | Stage::Expired) {
            return false;
        }
        if now() >= self.expires {
            self.stage = Stage::Expired;
            self.key.clear();
            return false;
        }
        true
    }
    fn view(&mut self) -> Value {
        self.live();
        let code =
            (self.stage == Stage::Pairing).then(|| format!("{}.{}", self.port, self.key.as_str()));
        json!({"state":self.stage,"code":code,"expires":self.expires,"version":self.version,"platform":self.platform,"media":self.kind,"result":self.result,"error":self.error,"requires_human_submit":true})
    }
    fn authorized(&self, key: &str, tab: u64) -> bool {
        !key.is_empty() && key == self.key.as_str() && Some(tab) == self.tab
    }
    fn advance(
        &mut self,
        app: &AppHandle,
        db: &mut Connection,
        w: &mut Workspace,
        origin: String,
        msg: Message,
    ) -> Res<Value> {
        if !self.live() || (!self.origin.is_empty() && origin != self.origin) {
            return Err(DENIED.into());
        }
        match msg {
            Message::Pair { key } if self.stage == Stage::Pairing && key == self.key.as_str() => {
                self.key = new_key();
                self.origin = origin;
                self.stage = Stage::Connected;
                return Ok(
                    json!({"access":self.key.as_str(),"platform":self.platform,"media":self.kind,"expires":self.expires}),
                );
            }
            Message::Claim { key, tab, site }
                if self.stage == Stage::Connected
                    && key == self.key.as_str()
                    && allowed(&self.platform, &site) =>
            {
                let body = match payload(db, w, self) {
                    Ok(v) => v,
                    Err(e) => {
                        self.fail(e);
                        return Err(DENIED.into());
                    }
                };
                self.tab = Some(tab);
                self.stage = Stage::Filling;
                return Ok(body);
            }
            Message::Filled {
                key,
                tab,
                hashes,
                text,
            } if self.stage == Stage::Filling
                && self.authorized(&key, tab)
                && hashes == self.hashes
                && text == self.prompt_hash =>
            {
                self.stage = Stage::Waiting;
                self.expires = now() + 30 * 60_000;
                storage::audit(
                    db,
                    &self.project,
                    "gate_checked",
                    &self.version,
                    "웹 입력 완료 · 사용자 클릭 대기",
                    &json!({"step":4,"platform":self.platform,"references":hashes.len(),"requires_human_submit":true}),
                    Some(&self.prompt_hash),
                )?;
            }
            Message::Ticket { key, tab, ext }
                if self.stage == Stage::Waiting && self.authorized(&key, tab) =>
            {
                let t = receive::Ticket::issue(app, &self.kind, ext)?;
                self.expires = t.started + 600_000;
                self.stage = Stage::Receiving;
                let response = json!({"file":t.file,"expires":self.expires,"start":t.started});
                self.ticket = Some(t);
                return Ok(response);
            }
            Message::Started { key, tab, download }
                if self.stage == Stage::Receiving && self.authorized(&key, tab) =>
            {
                let t = self.ticket.as_mut().ok_or(DENIED)?;
                if t.download.is_some() {
                    return Err(DENIED.into());
                }
                t.download = Some(download);
            }
            Message::Complete {
                key,
                tab,
                download,
                bytes,
            } if self.stage == Stage::Receiving && self.authorized(&key, tab) => {
                match receive::accept(app, db, w, self, download, bytes) {
                    Ok(v) => {
                        self.result = v;
                        self.stage = Stage::Done;
                        self.key.clear();
                    }
                    Err(e) => {
                        self.fail(e);
                        return Err(DENIED.into());
                    }
                }
            }
            Message::Stop { key } if key == self.key.as_str() && self.stage != Stage::Pairing => {
                self.fail("확장에서 중단했습니다. 대상 탭과 입력 상태를 확인하세요.".into())
            }
            _ => return Err(DENIED.into()),
        }
        Ok(json!({"ok":true,"expires":self.expires}))
    }
    fn fail(&mut self, reason: String) {
        self.stage = Stage::Failed;
        self.error = Some(reason);
        self.key.clear();
    }
}

impl Backend {
    pub(super) fn bridge(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        request: Request,
    ) -> Res<Value> {
        if let Request::Location = request {
            let dir = app.path().resource_dir().map_err(msg)?.join("extension");
            #[cfg(debug_assertions)]
            let dir = if dir.is_dir() {
                dir
            } else {
                Path::new(env!("CARGO_MANIFEST_DIR")).join("extension")
            };
            if !dir.join("manifest.json").is_file() {
                return Err("설치된 확장 폴더를 찾을 수 없습니다.".into());
            }
            return Ok(json!(dir));
        }
        self.production_scope(Some(profile), project, |db, w| match request {
            Request::Status => Ok(w
                .bridge
                .as_mut()
                .filter(|j| j.project == project)
                .map_or(Value::Null, Job::view)),
            Request::Cancel => {
                w.bridge = None;
                Ok(Value::Null)
            }
            Request::Prepare {
                rev,
                version,
                media,
                role,
                approved,
                exceptions,
            } => {
                if !approved || !matches!(media.as_str(), "video" | "image") {
                    return Err("원문과 각 파일의 외부 전달을 먼저 확인하세요.".into());
                }
                if w.bridge.as_mut().is_some_and(Job::live) {
                    return Err("진행 중인 브리지 연결을 먼저 종료하세요.".into());
                }
                let shot = draft::Scene::open(db, w, project, rev)?.shot;
                let listener = TcpListener::bind(("127.0.0.1", 0))
                    .map_err(|_| "로컬 연결을 열 수 없습니다.")?;
                listener.set_nonblocking(true).map_err(msg)?;
                let port = listener.local_addr().map_err(msg)?.port();
                let id = uid();
                let mut job = Job {
                    id: id.clone(),
                    project: project.into(),
                    rev,
                    version,
                    exceptions,
                    platform: string(&shot["platform"])?.into(),
                    kind: media,
                    category: connectors::local_category(&role)?,
                    port,
                    expires: now() + 300_000,
                    stage: Stage::Pairing,
                    key: new_key(),
                    origin: String::new(),
                    tab: None,
                    hashes: vec![],
                    prompt_hash: String::new(),
                    ticket: None,
                    result: Value::Null,
                    error: None,
                };
                verified(db, w, &job)?;
                let state = job.view();
                w.bridge = Some(job);
                let app = app.clone();
                let b = self.clone();
                let (profile, project) = (profile.to_owned(), project.to_owned());
                thread::spawn(move || {
                    while b
                        .production_scope(Some(&profile), &project, |_, w| {
                            Ok(w.bridge.as_mut().is_some_and(|j| j.id == id && j.live()))
                        })
                        .unwrap_or(false)
                    {
                        match listener.accept() {
                            Ok((stream, addr)) if addr.ip().is_loopback() => {
                                http::serve(stream, port, |origin, req| {
                                    b.production_scope(Some(&profile), &project, |db, w| {
                                        let mut j = w.bridge.take().ok_or(DENIED)?;
                                        let result = if j.id == id {
                                            j.advance(&app, db, w, origin, req)
                                        } else {
                                            Err(DENIED.into())
                                        };
                                        w.bridge = Some(j);
                                        result
                                    })
                                })
                            }
                            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                                thread::sleep(Duration::from_millis(85))
                            }
                            _ => break,
                        }
                    }
                });
                Ok(state)
            }
            _ => Err(DENIED.into()),
        })
    }
}
