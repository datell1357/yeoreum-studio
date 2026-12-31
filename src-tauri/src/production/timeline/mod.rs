//! STEP 06. No caller supplies a path to an output, decoder, or script.
use super::*;
mod alignment;
mod audio;
mod changes;
mod edit_diff;
mod editions;
mod evidence;
mod exchange;
mod footage;
mod handoff;
mod handoff_map;
mod note_map;
mod notes;
mod plan;
mod player;
mod portable;
mod portable_archive;
mod receive;
mod relink;
mod render;
pub(super) use render::subtitle_stamp;
mod restore;
mod restore_parts;
mod retained;
mod scan;
mod voice;
use plan::Plan;
pub(super) use plan::{check_edit, validate_body};
pub(super) fn check_restore(
    db: &Connection,
    w: &Workspace,
    project: &str,
    body: &Value,
) -> Res<()> {
    if !body["timeline"].is_null() {
        Plan::build(db, w, project, &body["timeline"], true)?;
    }
    Ok(())
}
pub(crate) use player::protocol;
use std::os::unix::ffi::OsStrExt;
pub(crate) use voice::choose_model;

const OUTPUT: &str = "delivery";
const OUTDATED: &str = "현재 편집판으로 최종 영상을 먼저 출력하세요.";
const TAMPER: &str = "출력 파일이 없거나 발행한 내용과 다릅니다.";
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Catalog,
    ReceiveList,
    InspectReceived {
        name: String,
        rev: i64,
    },
    ReceiveEdit {
        name: String,
        rev: i64,
        token: String,
        approved: bool,
    },
    FootageList,
    FootageInfo {
        name: String,
    },
    FootageFrame {
        name: String,
        hash: String,
        index: u32,
    },
    RegisterFootage {
        name: String,
        hash: String,
        start: u32,
        end: u32,
        approved: bool,
    },
    RelinkFootage(relink::Selection),
    Waveform {
        id: String,
        start: u32,
        end: u32,
    },
    Latest,
    InspectPortable {
        rev: i64,
    },
    InspectExchange {
        rev: i64,
    },
    ReviewBoard {
        rev: i64,
    },
    ReviewFrame(notes::Frame),
    ReviewAdd(notes::Add),
    ReviewUpdate(notes::Update),
    RestoreOptions {
        rev: i64,
    },
    RestorePreview {
        rev: i64,
        id: i64,
        hash: String,
        stamp: String,
        scope: restore_parts::Scope,
        index: u32,
    },
    RestoreEdit {
        rev: i64,
        id: i64,
        hash: String,
        stamp: String,
        scope: restore_parts::Scope,
        result: String,
        approved: bool,
    },
    UndoRestore {
        rev: i64,
        id: i64,
        stamp: String,
        approved: bool,
    },
    ChangeCandidates {
        rev: i64,
    },
    CompareEdits(changes::RequestPair),
    CompareOutputs(changes::RequestPair),
    CompareFrame {
        rev: i64,
        current: changes::Record,
        prior: changes::Record,
        #[serde(default)]
        aligned: bool,
        index: u32,
    },
    Editions {
        rev: i64,
    },
    EditionFrame {
        rev: i64,
        id: i64,
        hash: String,
        index: u32,
    },
    Redeliver {
        rev: i64,
        id: i64,
        hash: String,
        approved: bool,
    },
    Sounds {
        query: String,
    },
    Still {
        key: String,
        hash: String,
        index: u32,
        small: bool,
    },
    Frame {
        id: String,
        index: usize,
        strip: bool,
    },
    Produce {
        rev: i64,
        action: Product,
        approved: bool,
        hash: Option<String>,
    },
    Listen {
        rev: i64,
        hash: String,
        approved: bool,
    },
    Reveal {
        key: String,
        hash: String,
    },
    Stop,
}
#[cfg(feature = "app-qa")]
impl Request {
    pub fn allowed_in_qa(&self) -> bool {
        !matches!(self, Self::Reveal { .. })
    }
}
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Product {
    Preview,
    Final,
    Exchange,
    Portable,
    Verify,
    Evidence,
}
impl Product {
    fn specs(
        self,
    ) -> (
        &'static str,
        usize,
        &'static str,
        &'static str,
        &'static str,
    ) {
        match self {
            Self::Preview => ("preview", 3, "가편집", "가편집.mp4", "timeline_exported"),
            Self::Final => ("final", 5, "최종", "최종.mp4", "timeline_exported"),
            Self::Exchange => ("exchange", 3, "외부편집", "편집.otio", "timeline_exported"),
            Self::Portable => (
                "portable",
                3,
                "이동인계",
                "발행본.otioz",
                "timeline_exported",
            ),
            Self::Verify => (
                "verify",
                5,
                "대본대조",
                "대본대조.json",
                "audio_transcribed",
            ),
            Self::Evidence => (
                "evidence",
                5,
                "제작증적",
                "저작권_소명자료.md",
                "copyright_exported",
            ),
        }
    }
}
fn current(db: &Connection, project: &str) -> Res<String> {
    Ok(ws::sha(
        storage::doc(db, project, DOC)?["value"]["timeline"]
            .to_string()
            .as_bytes(),
    ))
}
pub(super) fn latest(db: &Connection, project: &str) -> Res<Value> {
    let mut data = storage::doc(db, project, OUTPUT)?["value"].clone();
    let stamp = current(db, project)?;
    if let Some(all) = data.as_object_mut() {
        all.retain(|_, v| v["stamp"] == stamp);
        let final_hash = all
            .get("final")
            .map(|v| v["hash"].clone())
            .unwrap_or_default();
        all.retain(|k, v| {
            !matches!(k.as_str(), "listen" | "verify" | "evidence") || v["movie"] == final_hash
        });
    } else {
        return Ok(json!({}));
    }
    Ok(data)
}

// An earlier receipt alone cannot establish that the deliverable and all of its sidecars still exist.
fn intact(root: &Path, item: &Value) -> Res<Value> {
    let path = resolve(root, string(&item["file"])?)?;
    let dir = path.parent().ok_or(DENIED)?;
    let list = read_blob(&resolve(dir, "파일목록.json")?, 1 << 20)?;
    if ws::sha(&list) != item["manifest"]["hash"] {
        return Err(TAMPER.into());
    }
    let files: Value = serde_json::from_slice(&list).map_err(msg)?;
    let rows = files.as_object().ok_or(TAMPER)?;
    let name = knowledge::nfc(&path.file_name().ok_or(DENIED)?.to_string_lossy());
    if item["manifest"]["count"] != rows.len()
        || rows.get(&name).is_none_or(|r| r["sha256"] != item["hash"])
    {
        return Err(TAMPER.into());
    }
    for (name, row) in rows {
        if !knowledge::valid_part(name) {
            return Err(DENIED.into());
        }
        let (file, _) = player::verified(&resolve(dir, name)?, string(&row["sha256"])?)?;
        if row["bytes"] != file.metadata().map_err(msg)?.len() {
            return Err(TAMPER.into());
        }
    }
    Ok(files)
}

fn source_paths(plan: &Plan) -> String {
    let paths: Vec<_> = plan
        .sources
        .values()
        .map(|s| (&s.take.id, &s.rel))
        .collect();
    ws::sha(json!([plan.root, paths]).to_string().as_bytes())
}

pub(super) fn available(db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
    let mut result = latest(db, project)?;
    let entries = result.as_object_mut().ok_or(CHANGED)?;
    if !entries.is_empty() {
        let doc = storage::doc(db, project, DOC)?;
        let Ok(plan) = Plan::build(db, w, project, &doc["value"]["timeline"], false) else {
            return Ok(json!({}));
        };
        // A matching media digest keeps playback valid. Old exchange files and
        // evidence can still point to a previous location after relinking.
        let paths = source_paths(&plan);
        let legacy_ok = plan.sources.values().all(|s| {
            s.adapter != "camera" || s.take.report["name"].as_str() == Some(s.label.as_str())
        });
        for key in ["exchange", "evidence"] {
            if entries
                .get(key)
                .is_some_and(|v| match v.get("sourcePaths") {
                    Some(stamp) => stamp.as_str() != Some(paths.as_str()),
                    None => !legacy_ok,
                })
            {
                entries.remove(key);
            }
        }
        let root = plan.root;
        let mut invalid = false;
        for key in [
            "final", "preview", "verify", "exchange", "portable", "evidence",
        ] {
            if entries.get(key).is_some_and(|v| intact(&root, v).is_err()) {
                entries.remove(key);
                invalid = true;
                if key == "final" {
                    entries.remove("listen");
                    entries.remove("verify");
                }
            }
        }
        if !entries.contains_key("final")
            && entries
                .get("exchange")
                .is_some_and(|v| !v["handoff"]["screen"].is_null())
        {
            entries.remove("exchange");
            invalid = true;
        }
        if entries.get("portable").is_some_and(|v| {
            let source = &v["bundle"]["final"];
            entries
                .get("final")
                .is_none_or(|f| f["hash"] != source["hash"] || f["rev"] != source["rev"])
        }) {
            entries.remove("portable");
            invalid = true;
        }
        if invalid {
            entries.remove("evidence");
        }
    }
    Ok(result)
}
fn ready(root: &Path, data: &Value, key: &str, hash: &str) -> Res<PathBuf> {
    let receipt = &data[key];
    if !matches!(
        key,
        "final" | "preview" | "exchange" | "portable" | "evidence" | "verify"
    ) || !digest(hash)
        || receipt["hash"] != hash
    {
        return Err(OUTDATED.into());
    }
    let rel = string(&receipt["file"])?;
    if !rel.starts_with(&format!(
        "{}/",
        if matches!(key, "preview" | "exchange" | "portable") {
            ws::SLOTS[3]
        } else {
            ws::SLOTS[5]
        }
    )) {
        return Err(DENIED.into());
    }
    let path = resolve(root, rel)?;
    if file_hash(&path).map_err(|_| TAMPER)? != hash {
        return Err(TAMPER.into());
    }
    Ok(path)
}
fn publish(from: &Path, to: &Path) -> Res<()> {
    let from = std::ffi::CString::new(from.as_os_str().as_bytes()).map_err(msg)?;
    let to = std::ffi::CString::new(to.as_os_str().as_bytes()).map_err(msg)?;
    // Atomically publish the complete folder, without replacing even an empty directory.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } != 0 {
        return Err("출력 폴더 이름이 겹치거나 저장할 수 없습니다.".into());
    }
    Ok(())
}
fn save_receipt(db: &Connection, project: &str, key: &str, receipt: &Value) -> Res<()> {
    let mut data = latest(db, project)?;
    let rev = storage::doc(db, project, OUTPUT)?["rev"]
        .as_i64()
        .ok_or(CHANGED)?;
    if key == "final" {
        if !data["exchange"]["handoff"]["screen"].is_null() {
            data.as_object_mut().ok_or(CHANGED)?.remove("exchange");
        }
        for k in ["verify", "listen", "portable", "evidence"] {
            data.as_object_mut().ok_or(CHANGED)?.remove(k);
        }
    }
    if matches!(
        key,
        "verify" | "listen" | "preview" | "exchange" | "portable"
    ) {
        data.as_object_mut().ok_or(CHANGED)?.remove("evidence");
    }
    data[key] = receipt.clone();
    storage::cas(db, project, OUTPUT, &data, rev)?;
    Ok(())
}

fn listen(
    db: &mut Connection,
    w: &Workspace,
    project: &str,
    rev: i64,
    hash: &str,
    approved: bool,
) -> Res<Value> {
    if !approved {
        return Err("완성된 영상의 소리를 직접 듣고 확인하세요.".into());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(msg)?;
    let plan = Plan::load(&tx, w, project, rev)?;
    let data = latest(&tx, project)?;
    ready(&plan.root, &data, "final", hash)?;
    let receipt = json!({"stamp":plan.stamp,"movie":hash,"time":now()});
    storage::audit(
        &tx,
        project,
        "voice_confirmed",
        string(&data["final"]["file"])?,
        "최종 음성 직접 청취 확인",
        &receipt,
        Some(hash),
    )?;
    save_receipt(&tx, project, "listen", &receipt)?;
    tx.commit().map_err(msg)?;
    available(db, w, project)
}

fn manifest(dir: &Path) -> Res<Value> {
    let mut table = json!({});
    for e in fs::read_dir(dir).map_err(msg)? {
        let entry = e.map_err(msg)?;
        let name = knowledge::nfc(&entry.file_name().to_string_lossy());
        if !knowledge::valid_part(&name) {
            return Err(DENIED.into());
        }
        let path = entry.path();
        let f = knowledge::file(&path)?;
        f.sync_all().map_err(msg)?;
        table[name] = json!({"bytes":f.metadata().map_err(msg)?.len(),"sha256":file_hash(&path)?});
    }
    let bytes = serde_json::to_vec_pretty(&table).map_err(msg)?;
    write_new(&dir.join("파일목록.json"), &bytes)?;
    Ok(json!({"hash":ws::sha(&bytes),"count":table.as_object().ok_or(CHANGED)?.len()}))
}

struct Publication {
    action: Product,
    rev: i64,
    approved: bool,
    hash: Option<String>,
    edition: Option<(i64, String)>,
}

impl Backend {
    pub(super) fn timeline(
        &self,
        app: &AppHandle,
        owner: &str,
        profile: &str,
        project: &str,
        request: Request,
    ) -> Res<Value> {
        use Request::*;
        let p = Some(profile);
        match request {
            ReceiveList => self.production_scope(p, project, |db, w| receive::list(db, w, project)),
            InspectReceived { .. } | ReceiveEdit { .. } => {
                self.receive(app, owner, profile, project, request)
            }
            FootageList => {
                self.production_scope(p, project, |db, w| takes::incoming_files(db, w, project))
            }
            FootageInfo { name } => self.camera(app, profile, project, &name, None),
            FootageFrame { name, hash, index } => {
                let file = self.production_scope(p, project, |db, w| {
                    footage::frame_path(db, w, project, &name, &hash, index)
                })?;
                footage::preview(app, &file, &hash, index, true)
            }
            RegisterFootage {
                name,
                hash,
                start,
                end,
                approved,
            } => {
                if !approved {
                    return Err("촬영 원본 구간을 직접 확인하세요.".into());
                }
                self.camera(app, profile, project, &name, Some((hash, start, end)))
            }
            RelinkFootage(selection) => selection.run(self, profile, project),
            Waveform { id, start, end } => {
                let source = self.production_scope(p, project, |db, w| {
                    plan::source(db, w, project, &id, false)
                })?;
                if start < source.first || start >= end || end > source.frames {
                    return Err(DENIED.into());
                }
                audio::waveform(app, &source.take.path, start, end)
            }
            Catalog => self.production_scope(p, project, |db, w| plan::catalog(db, w, project)),
            Latest => self.production_scope(p, project, |db, w| available(db, w, project)),
            Sounds { query } => {
                self.production_scope(p, project, |db, w| plan::sound_list(db, w, &query))
            }
            Still {
                key,
                hash,
                index,
                small,
            } => player::still(self, profile, project, &key, &hash, index, small),
            Frame { id, index, strip } => {
                let s = self.production_scope(p, project, |db, w| {
                    plan::source(db, w, project, &id, false)
                })?;
                if index < s.first as usize || index >= s.frames as usize {
                    return Err(DENIED.into());
                }
                if s.adapter == "camera" {
                    let index = index as u32;
                    // Received masters have already been verified as 24 fps.
                    if s.take.report["received"].is_object() {
                        return Ok(json!(asset_watcher::preview_at(
                            &s.take.path,
                            !strip,
                            Some(index)
                        )?));
                    }
                    return footage::preview(app, &s.take.path, &s.take.hash, index, !strip);
                }
                self.production_scope(p, project, |db, w| {
                    review::cut_frame(db, w, project, &id, index, strip)
                })
            }
            Stop => self.production_scope(p, project, |_, _| {
                self.turns.stop(&format!("{owner}/edit"));
                Ok(Value::Null)
            }),
            Listen {
                rev,
                hash,
                approved,
            } => self.production_scope(p, project, |db, w| {
                listen(db, w, project, rev, &hash, approved)
            }),
            Reveal { key, hash } => {
                let path = self.production_scope(p, project, |db, w| {
                    ready(
                        &w.locate(db, Some(project))?,
                        &available(db, w, project)?,
                        &key,
                        &hash,
                    )
                })?;
                if !std::process::Command::new("/usr/bin/open")
                    .arg("-R")
                    .arg(path)
                    .status()
                    .map_err(msg)?
                    .success()
                {
                    return Err("Finder에서 열 수 없습니다.".into());
                }
                Ok(Value::Null)
            }
            RestoreOptions { rev } => {
                self.production_scope(p, project, |db, w| restore::options(db, w, project, rev))
            }
            RestorePreview {
                rev,
                id,
                hash,
                stamp,
                scope,
                index,
            } => self.production_scope(p, project, |db, w| {
                restore::Target {
                    rev,
                    id,
                    hash,
                    stamp,
                    scope,
                }
                .preview(db, w, project, index)
            }),
            RestoreEdit { .. } | UndoRestore { .. } => {
                let _guard = self
                    .producer
                    .try_lock()
                    .map_err(|_| "이미 출력 또는 검수 작업을 진행하고 있습니다.")?;
                self.production_scope(p, project, |db, w| restore::write(db, w, project, request))
            }
            InspectPortable { rev } => {
                self.production_scope(p, project, |db, w| portable::inspect(db, w, project, rev))
            }
            InspectExchange { rev } => {
                self.production_scope(p, project, |db, w| handoff::inspect(db, w, project, rev))
            }
            ReviewBoard { rev } => {
                self.production_scope(p, project, |db, w| notes::board(db, w, project, rev))
            }
            ReviewFrame(frame) => {
                self.production_scope(p, project, |db, w| frame.read(db, w, project))
            }
            ReviewAdd(_) | ReviewUpdate(_) => {
                let _guard = self
                    .producer
                    .try_lock()
                    .map_err(|_| "이미 출력 또는 검수 작업을 진행하고 있습니다.")?;
                self.production_scope(p, project, |db, w| notes::write(db, w, project, request))
            }
            ChangeCandidates { rev } => {
                self.production_scope(p, project, |db, w| changes::candidates(db, w, project, rev))
            }
            CompareEdits(pair) => {
                pair.run(self, app, owner, profile, project, changes::Read::Edits)
            }
            CompareOutputs(pair) => {
                pair.run(self, app, owner, profile, project, changes::Read::Outputs)
            }
            CompareFrame {
                rev,
                current,
                prior,
                aligned,
                index,
            } => changes::RequestPair {
                rev,
                current,
                prior,
                aligned,
            }
            .run(
                self,
                app,
                owner,
                profile,
                project,
                changes::Read::Frame(index),
            ),
            Editions { rev } => {
                self.production_scope(p, project, |db, w| editions::list(db, w, project, rev))
            }
            EditionFrame {
                rev,
                id,
                hash,
                index,
            } => {
                let (edition, plan) = self.production_scope(p, project, |db, w| {
                    let plan = Plan::load(db, w, project, rev)?;
                    let edition = editions::Edition::select(db, project, &plan, id, &hash)?;
                    Ok((edition, plan))
                })?;
                let frame = edition.frame(&plan, index)?;
                self.production_scope(p, project, |db, w| {
                    if storage::doc(db, project, DOC)?["rev"] != rev
                        || w.locate(db, Some(project))? != plan.root
                    {
                        return Err(CHANGED.into());
                    }
                    Ok(frame)
                })
            }
            Produce {
                action,
                rev,
                approved,
                hash,
            } => self.publish_edit(
                app,
                owner,
                profile,
                project,
                Publication {
                    action,
                    rev,
                    approved,
                    hash,
                    edition: None,
                },
            ),
            Redeliver {
                rev,
                id,
                hash,
                approved,
            } => self.publish_edit(
                app,
                owner,
                profile,
                project,
                Publication {
                    action: Product::Final,
                    rev,
                    approved,
                    hash: None,
                    edition: Some((id, hash)),
                },
            ),
        }
    }

    fn publish_edit(
        &self,
        app: &AppHandle,
        owner: &str,
        profile: &str,
        project: &str,
        request: Publication,
    ) -> Res<Value> {
        let p = Some(profile);
        let Publication {
            action,
            rev,
            approved,
            hash,
            edition,
        } = request;
        if !approved {
            return Err("편집판과 작업 내용을 먼저 확인하세요.".into());
        }
        let _guard = self
            .producer
            .try_lock()
            .map_err(|_| "이미 출력 또는 검수 작업을 진행하고 있습니다.")?;
        let turn = self.turns.start(&format!("{owner}/edit"))?;
        let (key, slot_index, label, filename, event) = action.specs();
        let (plan, profile_config, slot, prior, original, sheet) =
            self.production_scope(p, project, |db, w| {
                let plan = Plan::load(db, w, project, rev)?;
                plan.gate(db, w, project, &[])?;
                let sheet = match action {
                    Product::Exchange => {
                        handoff::confirm(db, project, rev, &plan, hash.as_deref())?
                    }
                    Product::Portable => {
                        portable::confirm(db, project, rev, &plan, hash.as_deref())?
                    }
                    _ => Value::Null,
                };
                let slot = folder(&plan.root, ws::SLOTS[slot_index])?;
                let original = edition
                    .map(|(id, hash)| editions::Edition::select(db, project, &plan, id, &hash))
                    .transpose()?;
                Ok((
                    plan,
                    w.profile.clone(),
                    slot,
                    available(db, w, project)?,
                    original,
                    sheet,
                ))
            })?;
        let temp = tempfile::Builder::new()
            .prefix(".edit-")
            .tempdir_in(&slot)
            .map_err(msg)?;
        let out = temp.path().join("publish");
        fs::create_dir(&out).map_err(msg)?;
        let name = format!("{label}_v{rev:03}_{}", &uid()[..10]);
        let dest = resolve(&slot, &name)?;
        let relative = format!("{}/{name}/{filename}", ws::SLOTS[slot_index]);
        let ctx = render::Job {
            app,
            dir: temp.path(),
            stop: &turn.cancelled,
        };
        let mut gaps = vec![];
        let mut subs = vec![];
        let retained = if action == Product::Final && original.is_none() {
            retained::select(&plan)
        } else {
            None
        };
        let mut info = match action {
            Product::Final if original.is_some() => {
                let source = original.as_ref().ok_or(CHANGED)?;
                subs = source.copy_to(&ctx, &plan, &out)?;
                let movie = out.join(filename);
                player::verified(&movie, &source.hash)?;
                let mut info = render::inspect(&ctx, &plan, false, &movie)?;
                gaps = audio::movie_silence(&ctx, &movie, plan.edit.frames())?;
                info["origin"] = source.origin();
                info
            }
            Product::Final if retained.is_some() => {
                subs = render::subtitles(&plan, &out)?;
                let (info, silence) =
                    retained
                        .as_ref()
                        .ok_or(CHANGED)?
                        .export(&ctx, &plan, &out.join(filename))?;
                gaps = silence;
                info
            }
            Product::Preview | Product::Final | Product::Exchange => {
                let wav = if action == Product::Exchange {
                    out.join("편집음성.wav")
                } else {
                    ctx.dir.join("mix.wav")
                };
                gaps = audio::mix(&ctx, &plan, &wav)?;
                subs = render::subtitles(&plan, &out)?;
                self.production_scope(p, project, |db, w| plan.gate(db, w, project, &gaps))?;
                if action == Product::Exchange {
                    let screen = sheet["screen"]["hash"]
                        .as_str()
                        .map(|h| ready(&plan.root, &prior, "final", h))
                        .transpose()?;
                    exchange::write(&plan, &out, &dest, &sheet, screen.as_deref())?
                } else {
                    render::movie(
                        &ctx,
                        &plan,
                        action == Product::Preview,
                        &wav,
                        &out.join(filename),
                    )?
                }
            }
            Product::Portable => {
                let movie = ready(
                    &plan.root,
                    &prior,
                    "final",
                    string(&sheet["final"]["hash"])?,
                )?;
                subs = serde_json::from_value(sheet["languages"].clone()).map_err(msg)?;
                portable::write(
                    &ctx,
                    &plan,
                    &movie,
                    &out.join(filename),
                    &sheet,
                    &prior["final"],
                )?
            }
            Product::Verify => {
                let movie_hash = hash.as_deref().ok_or(OUTDATED)?;
                let movie = ready(&plan.root, &prior, "final", movie_hash)?;
                let mut data = voice::transcribe(&ctx, &profile_config, &movie, &plan.lines())?;
                data["movie"] = json!(movie_hash);
                data["stamp"] = json!(plan.stamp);
                write_new(
                    &out.join(filename),
                    &serde_json::to_vec_pretty(&data).map_err(msg)?,
                )?;
                data
            }
            Product::Evidence => self.production_scope(p, project, |db, w| {
                evidence::write(db, w, project, &plan, &prior, &out)
            })?,
        };
        ctx.check()?;
        let report = manifest(&out)?;
        let digest = match &original {
            Some(source) => source.hash.clone(),
            None => file_hash(&out.join(filename))?,
        };
        self.production_scope(p, project, |db, w| {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(msg)?;
            let current = Plan::load(&tx, w, project, rev)?;
            if current.stamp != plan.stamp || source_paths(&current) != source_paths(&plan)
                || current.root != plan.root || slot != resolve(&current.root, ws::SLOTS[slot_index])?
                || temp.path().is_symlink() || out.is_symlink() {
                return Err(CHANGED.into())
            }
            if action == Product::Exchange &&
                handoff::confirm(&tx,project,rev,&current,hash.as_deref())? != sheet {
                return Err(CHANGED.into())
            }
            if action == Product::Portable &&
                portable::confirm(&tx,project,rev,&current,hash.as_deref())? != sheet {
                return Err(CHANGED.into())
            }
            let uses_prior = matches!(action, Product::Evidence | Product::Verify);
            if (uses_prior || original.is_some()) && available(&tx, w, project)? != prior {
                return Err(CHANGED.into())
            }
            if uses_prior {
                if let Some(h) = prior["final"]["hash"].as_str() {
                    ready(&plan.root,&prior,"final",h)?;
                }
                info["movie"] = prior["final"]["hash"].clone();
            }
            if matches!(action,Product::Exchange | Product::Evidence) {
                info["sourcePaths"] = json!(source_paths(&plan));
            }
            let notes = current.gate(&tx, w, project, &gaps)?;
            let meta = json!({
                "file": relative, "hash": digest, "stamp": plan.stamp, "rev": rev, "time": now(),
                "frames": plan.edit.frames(), "count": plan.edit.clips.len(), "manifest": report,
                "captions": subs, "notes": notes, "maxSilence": gaps.iter().copied().fold(0.,f64::max)
            });
            info.as_object_mut().ok_or(CHANGED)?.extend(meta.as_object().ok_or(CHANGED)?.clone());
            let mut event_info = json!({
                "file": relative, "stamp": plan.stamp, "rev":rev, "manifest":report, "kind":key,
                "matched":info["matched"], "movie":info["movie"], "frames":plan.edit.frames(),
                "overlayCount":plan.edit.overlays.len(), "independentCues":plan.edit.cues.as_ref().map(Vec::len),
                "takes":plan.edit.clips.iter().map(|c|json!([c.take,c.start,c.end])).collect::<Vec<_>>()
            });
            if action == Product::Final {
                // The stamp covers the exact stored JSON, including explicit defaults.
                event_info["timeline"] = storage::doc(&tx,project,DOC)?["value"]["timeline"].take();
            }
            if action == Product::Exchange {
                event_info["handoff"] = info["handoff"].clone();
            }
            if action == Product::Portable {
                event_info["bundle"] = info["bundle"].clone();
            }
            let summary = if let Some(source) = &original {
                if digest != source.hash || report != source.manifest { return Err(TAMPER.into()) }
                source.confirm(&tx,project,&current,&out)?;
                event_info["origin"]=source.origin();
                "선택한 출력본 그대로 납품".into()
            } else if let Some(choice) = &retained {
                choice.confirm(&current, &out, &info, &subs)?;
                event_info["retained"] = info["retained"].clone();
                if info["retained"]["mode"] == "master" {
                    "인계 영상과 소리를 그대로 저장".into()
                } else {
                    "인계 영상의 소리만 다시 출력".into()
                }
            } else {
                if file_hash(&out.join(filename))? != digest { return Err(CHANGED.into()) }
                if action == Product::Verify && info["matched"] != true {
                    "대본과 다른 부분 발견".into()
                } else {
                    format!("{label} 저장")
                }
            };
            save_receipt(&tx,project,key,&info)?;
            storage::audit(&tx,project,event,&relative,&summary,&event_info,Some(&digest))?;
            ctx.check()?;
            publish(&out,&dest)?;
            if let Err(e) = tx.commit() {
                publish(&dest,&out).map_err(|_|"저장 이력이 누락됐습니다. 출력 폴더를 확인하세요.")?;
                return Err(msg(e))
            }
            available(db,w,project)
        })
    }
}
