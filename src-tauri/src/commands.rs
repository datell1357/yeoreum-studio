use crate::{
    addon_probe, agents, api, asset_watcher as assets, credit_budget, inspection,
    knowledge::{self, DENIED},
    storage::{self, msg},
    studio::{self, Backend, CHANGED},
    wiki_engine::Query,
    workspace_sync::{self as ws, NewWork, Setup},
    Res,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, State, Window};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub profile: Option<String>,
    pub action: Action,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Production {
        project: String,
        task: Box<crate::production::Task>,
    },
    Boot,
    Snapshot,
    OpenAssetViewer,
    Pick {
        kind: String,
    },
    Blank {
        parent: PathBuf,
        name: String,
    },
    Link {
        setup: Setup,
    },
    Activate {
        id: String,
    },
    Refresh,
    Create {
        input: NewWork,
    },
    Select {
        project: Option<String>,
        document: Option<String>,
    },
    Read {
        project: Option<String>,
        rel: String,
    },
    Save {
        project: Option<String>,
        rel: String,
        text: String,
        expected: Option<String>,
    },
    WikiTitles,
    Search {
        q: String,
    },
    Context {
        project: Option<String>,
        query: Query,
    },
    Assets {
        q: String,
        work: Option<String>,
        offset: usize,
    },
    Preview {
        project: Option<String>,
        source: String,
        rel: String,
        large: bool,
    },
    Favorite {
        rel: String,
        favorite: bool,
    },
    RuleToggle {
        id: String,
        enabled: bool,
    },
    RuleTemplate,
    ImportRule,
    History {
        project: String,
    },
    Budget {
        project: String,
    },
    SetBudget {
        project: String,
        limit: Option<String>,
    },
    Inspect {
        check: Box<inspection::Check>,
    },
    Probe,
    VoiceModel {
        reset: bool,
    },
    Provider {
        provider: String,
        model: String,
    },
    Executable {
        id: String,
        reset: bool,
    },
    Key {
        provider: String,
        remove: bool,
    },
    Message {
        project: Option<String>,
        question: String,
        previous: Value,
        focus: Vec<String>,
        image: Option<String>,
    },
    ChatRead {
        project: String,
    },
    ChatSave {
        project: String,
        rev: i64,
        body: Value,
    },
    Stop,
}
fn pick(kind: &str) -> Res<Option<PathBuf>> {
    let title = match kind {
        "parent" => "작업 공간을 만들 상위 폴더",
        "works" => "작품 폴더",
        "wiki" => "위키 폴더",
        "assets" => "에셋 폴더",
        _ => return Err(DENIED.into()),
    };
    #[cfg(feature = "app-qa")]
    {
        let _ = title;
        Ok(crate::qa::pick(kind))
    }
    #[cfg(not(feature = "app-qa"))]
    Ok(rfd::FileDialog::new().set_title(title).pick_folder())
}
impl Backend {
    pub fn dispatch(&self, app: &AppHandle, owner: &str, request: Request) -> Res<Value> {
        use Action::*;
        #[cfg(feature = "app-qa")]
        if !crate::qa::allowed(&request.action) {
            return Err(DENIED.into());
        }
        let profile = request.profile.as_deref();
        match request.action {
            Production { project, task } => self.production(app, owner, profile, &project, *task),
            Stop => {
                if let Some(w) = self.lock()?.workspace.as_mut() {
                    w.disarm()
                }
                self.turns.stop(owner);
                Ok(Value::Null)
            }
            Boot => {
                let mut session = self.lock()?;
                if session.workspace.is_none() {
                    if let Some(p) = ws::by_id(&session.db, None)? {
                        match self.activate(&mut session, app, p) {
                            Ok(snapshot) => return Ok(snapshot),
                            Err(error) => {
                                let mut snap = session.snapshot()?;
                                snap["error"] = json!(error);
                                return Ok(snap);
                            }
                        }
                    }
                }
                session.snapshot()
            }
            ImportRule => {
                self.lock()?.active(profile)?;
                #[cfg(feature = "app-qa")]
                let path = crate::qa::pick("rule");
                #[cfg(not(feature = "app-qa"))]
                let path = rfd::FileDialog::new()
                    .set_title("규칙 팩 가져오기")
                    .add_filter("YAML", &["yaml"])
                    .pick_file();
                let Some(path) = path else {
                    return Ok(Value::Null);
                };
                let imported = crate::rule_gate::import(&path)?;
                let mut session = self.lock()?;
                let (_, w) = session.active(profile)?;
                if w.packs.iter().any(|p| imported["id"] == p.pack_id) {
                    return Err("같은 ID의 규칙 팩이 있습니다. 기존 팩을 열어 편집하세요.".into());
                }
                Ok(imported)
            }
            Pick { kind } => {
                let Some(path) = pick(&kind)? else {
                    return Ok(Value::Null);
                };
                let path = knowledge::root_dir(&path)?;
                self.lock()?.picked.insert(path.clone());
                Ok(json!(path))
            }
            Blank { parent, name } => {
                let mut session = self.lock()?;
                if !session.picked.contains(&parent) {
                    return Err(DENIED.into());
                }
                self.turns.stop(owner);
                let p = ws::blank(&session.db, &parent, name.trim())?;
                self.activate(&mut session, app, p)
            }
            Link { setup } => {
                let mut session = self.lock()?;
                if [&setup.wiki_root, &setup.assets_root, &setup.works_root]
                    .iter()
                    .any(|path| !session.picked.contains(*path))
                {
                    return Err(DENIED.into());
                }
                self.turns.stop(owner);
                let p = ws::make_profile(&session.db, setup)?;
                self.activate(&mut session, app, p)
            }
            Activate { id } => {
                self.turns.stop(owner);
                let mut session = self.lock()?;
                let p = ws::by_id(&session.db, Some(&id))?.ok_or(CHANGED)?;
                self.activate(&mut session, app, p)
            }
            Inspect { check } => self.inspect(owner, profile, *check),
            Preview {
                project,
                source,
                rel,
                large,
            } => {
                let path = {
                    let mut s = self.lock()?;
                    let (db, w) = s.active(profile)?;
                    w.preview_path(db, project.as_deref(), &source, &rel)?
                };
                let data = assets::preview(&path, large)?;
                self.lock()?.active(profile)?;
                Ok(Value::String(data))
            }
            Probe => {
                let p = self.lock()?.active(profile)?.1.profile.clone();
                let result = addon_probe::probe(&p);
                self.lock()?.active(profile)?;
                Ok(json!(result))
            }
            VoiceModel { reset } => {
                self.lock()?.active(profile)?;
                let model = if reset {
                    None
                } else {
                    let Some(path) = crate::production::timeline::choose_model()? else {
                        return Ok(Value::Null);
                    };
                    Some(path)
                };
                let mut session = self.lock()?;
                let (db, w) = session.active(profile)?;
                let previous = std::mem::replace(&mut w.profile.prefs.whisper_model, model);
                if let Err(e) = w.persist(db) {
                    w.profile.prefs.whisper_model = previous;
                    return Err(e);
                }
                session.snapshot()
            }
            Executable { id, reset } => {
                let path = if reset {
                    None
                } else {
                    let Some(path) = rfd::FileDialog::new()
                        .set_title("공식 실행 파일 선택")
                        .pick_file()
                    else {
                        return Ok(Value::Null);
                    };
                    if !addon_probe::allowed_path(&id, &path) {
                        return Err("해당 도구의 공식 실행 파일과 실행 권한을 확인하세요.".into());
                    }
                    Some(path)
                };
                self.turns.stop(owner);
                let mut s = self.lock()?;
                let (db, w) = s.active(profile)?;
                w.disarm();
                if let Some(path) = path {
                    w.profile.prefs.bins.insert(id, path);
                } else {
                    w.profile.prefs.bins.remove(&id);
                }
                w.invalidate();
                w.persist(db)?;
                s.snapshot()
            }
            Key { provider, remove } => {
                let id = {
                    let mut s = self.lock()?;
                    let w = s.active(profile)?.1;
                    w.disarm();
                    w.profile.id.clone()
                };
                self.turns.stop(owner);
                Ok(json!(api::edit_key(app, &id, &provider, remove)?))
            }
            Message {
                project,
                question,
                previous,
                focus,
                image,
            } => {
                let turn = self.turns.start(owner)?;
                let (p, prompt, path) = {
                    let mut s = self.lock()?;
                    let (db, w) = s.active(profile)?;
                    if project != w.profile.prefs.project {
                        return Err(CHANGED.into());
                    }
                    if image
                        .as_ref()
                        .is_some_and(|rel| assets::kind(rel) != Some("image"))
                    {
                        return Err("이미지만 첨부할 수 있습니다.".into());
                    }
                    let path = image
                        .as_ref()
                        .map(|rel| assets::asset_path(db, &w.profile, rel))
                        .transpose()?;
                    let prompt = studio::chat_prompt(
                        w,
                        db,
                        project.as_deref(),
                        &question,
                        &previous,
                        focus,
                        image.as_deref(),
                    )?;
                    (w.profile.clone(), prompt, path)
                };
                let data = path.map(|path| assets::preview(&path, true)).transpose()?;
                let reply = agents::request(&p, &prompt, data.as_deref(), &turn)?;
                if self.lock()?.active(profile)?.1.profile.prefs.project != project {
                    return Err(CHANGED.into());
                }
                serde_json::from_str(&reply)
                    .map_err(|_| "구조화된 응답을 확인할 수 없습니다.".into())
            }
            action => self.local(owner, profile, action),
        }
    }
    pub fn local(&self, owner: &str, profile: Option<&str>, action: Action) -> Res<Value> {
        use Action::*;
        let mut s = self.lock()?;
        let (db, w) = s.active(profile)?;
        match action {
            Snapshot => s.snapshot(),
            OpenAssetViewer => {
                let p = w.profile.clone();
                drop(s);
                ws::open_viewer(&p)?;
                Ok(Value::Null)
            }
            Refresh => {
                w.apply(
                    db,
                    &crate::watcher::Changes {
                        rescan: true,
                        ..Default::default()
                    },
                )?;
                s.snapshot()
            }
            Create { input } => {
                self.turns.stop(owner);
                let (id, projects) = ws::create_project(db, &w.profile, &input)?;
                w.projects = projects;
                w.select(db, Some(id.clone()), Some(ws::STATUS.into()))?;
                Ok(json!({"project":id,"snapshot":s.snapshot()?}))
            }
            Select { project, document } => {
                if project != w.profile.prefs.project {
                    self.turns.stop(owner);
                }
                w.select(db, project, document)?;
                Ok(Value::Null)
            }
            Read { project, rel } => {
                let path = w.locate(db, project.as_deref())?;
                Ok(json!(ws::read_doc(&path, &rel, project.is_none())?))
            }
            Save {
                project,
                rel,
                text,
                expected,
            } => {
                let file = w.save(
                    db,
                    ws::Save {
                        project: project.as_deref(),
                        rel: &rel,
                        text: &text,
                        expected: expected.as_deref(),
                    },
                )?;
                Ok(json!({"file":file,"snapshot":s.snapshot()?}))
            }
            WikiTitles => Ok(json!(w.wiki.titles())),
            Search { q } => Ok(json!(w.wiki.search(&q)?)),
            Context { project, query } => Ok(json!(w.query(db, project.as_deref(), query)?)),
            Assets { q, work, offset } => Ok(json!(assets::search(
                db,
                &w.profile,
                &q,
                work.as_deref(),
                offset
            )?)),
            Favorite { rel, favorite } => {
                let n=db.execute("UPDATE asset_index SET favorite=? WHERE profile_id=? AND rel_path=? AND missing=0",rusqlite::params![favorite,w.profile.id,rel]).map_err(msg)?;
                if n != 1 {
                    return Err(CHANGED.into());
                }
                w.projects = ws::scan_projects(db, &w.profile)?;
                s.snapshot()
            }
            RuleToggle { id, enabled } => {
                w.toggle(db, id, enabled)?;
                s.snapshot()
            }
            RuleTemplate => Ok(json!(include_str!("../starter_rules.yaml"))),
            History { project } => {
                w.project(&project)?;
                Ok(json!(storage::history(db, &project)?))
            }
            Budget { project } => {
                w.project(&project)?;
                w.policy.view(db, &project)
            }
            SetBudget { project, limit } => {
                w.project(&project)?;
                w.disarm();
                credit_budget::set_limit(db, &project, limit.as_deref())
            }
            Provider { provider, model } => {
                agents::validate(&provider, &model)?;
                self.turns.stop(owner);
                w.disarm();
                w.profile.prefs.provider = Some(provider);
                w.profile.prefs.model = Some(model);
                w.invalidate();
                w.persist(db)?;
                s.snapshot()
            }
            ChatRead { project } => {
                w.project(&project)?;
                storage::doc(db, &project, "chat")
            }
            ChatSave { project, rev, body } => {
                w.project(&project)?;
                if !body.is_array() || body.to_string().len() > 4 * 1024 * 1024 {
                    return Err("대화 저장 범위를 초과했습니다.".into());
                }
                let previous = storage::doc(db, &project, "chat")?;
                let same = previous["value"]
                    .as_array()
                    .and_then(|xs| xs.last())
                    .is_none_or(|last| body.as_array().is_some_and(|xs| xs.contains(last)));
                let result = storage::cas(db, &project, "chat", &body, rev)?;
                if !same || body.as_array().is_some_and(Vec::is_empty) {
                    w.disarm();
                }
                Ok(json!(result))
            }
            _ => Err(DENIED.into()),
        }
    }
}
#[tauri::command]
pub async fn studio(window: Window, state: State<'_, Backend>, request: Request) -> Res<Value> {
    use tauri::Manager;
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let backend = state.inner().clone();
    let app = window.app_handle().clone();
    let owner = window.label().to_owned();
    let check = crate::self_check();
    if check && !matches!(request.action, Action::Boot) {
        return Err(DENIED.into());
    }
    let result =
        tauri::async_runtime::spawn_blocking(move || backend.dispatch(&app, &owner, request))
            .await
            .map_err(|_| "요청 처리가 중단됐습니다.")?;
    if check {
        let ok = result
            .as_ref()
            .is_ok_and(|value| value["profile"].is_null() && value["profiles"] == json!([]))
            && window.is_visible().ok() == Some(false)
            && window.is_focused().ok() == Some(false);
        println!(
            "{}",
            json!({"version":env!("CARGO_PKG_VERSION"),"boot":result.is_ok(),"isolated":ok,"visible":window.is_visible().ok(),"focus":window.is_focused().ok()})
        );
        window.app_handle().exit(if ok { 0 } else { 2 });
    }
    result
}
