//! One approved, silent AI post-process per published input. The dispatcher owns
//! the producer lock. Network and codec work never hold the workspace lock.
use super::*;
use clip::Clip;
use serde::Serialize;

mod clip;
mod comfy;
#[cfg(test)]
mod tests;

const MODEL: &str = "realesr-general-x4v3.pth";
const SOURCE: &str = "발행한 프리비즈 또는 같은 판의 영상 테이크를 다시 확인하세요.";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Probe {},
    List {},
    Submit {
        version: String,
        take: Option<String>,
        hash: String,
        approved: bool,
    },
    Status {
        job: String,
    },
    Collect {
        job: String,
        approved: bool,
    },
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum State {
    Unknown,
    Queued,
    Running,
    Ready,
    Failed,
    Received,
}

#[derive(Serialize, Deserialize)]
struct Input {
    version: String,
    take: Option<String>,
    hash: String,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    id: String,
    code: String,
    file: String,
    hash: String,
}

#[derive(Serialize, Deserialize)]
struct Job {
    job: String,
    #[serde(flatten)]
    input: Input,
    scene: String,
    clip: Clip,
    created: i64,
    state: State,
    output: Option<String>,
    result: Option<Receipt>,
}

fn uuid(s: &str) -> bool {
    uuid::Uuid::parse_str(s).is_ok_and(|u| u.to_string() == s)
}

fn list(db: &Connection, project: &str) -> Res<Vec<Value>> {
    let mut q = db
        .prepare(
            "SELECT v FROM docs WHERE project_id=? AND k GLOB 'local_video/*' ORDER BY rowid DESC",
        )
        .map_err(msg)?;
    let rows = q
        .query_map([project], |r| r.get::<_, String>(0))
        .map_err(msg)?;
    rows.map(|r| serde_json::from_str(&r.map_err(msg)?).map_err(msg))
        .collect()
}

impl Input {
    fn existing(&self, db: &Connection, w: &Workspace, project: &str) -> Res<Option<Value>> {
        let id: Option<String> = db
            .query_row(
                "SELECT json_extract(v,'$.job') FROM docs WHERE project_id=? AND k GLOB 'local_video/*'
             AND json_extract(v,'$.version')=? AND json_extract(v,'$.take') IS ?
             AND json_extract(v,'$.state')!='failed' LIMIT 1",
                params![project, self.version, self.take],
                |r| r.get(0),
            )
            .optional()
            .map_err(msg)?;
        let Some(id) = id else { return Ok(None) };
        let (job, _) = Job::load(db, w, project, &id)?;
        if job.input.hash != self.hash
            || job.input.version != self.version
            || job.input.take != self.take
        {
            return Err(SOURCE.into());
        }
        Ok(Some(job.value()))
    }

    fn resolve(
        &self,
        db: &Connection,
        w: &Workspace,
        project: &str,
    ) -> Res<(Value, PathBuf, Clip)> {
        let shot = versions::snapshot(db, w, project, &self.version)?;
        let report = takes::report(db, project, &self.version)?;
        let preview = &report["preview"];
        if report["branch"]["kind"] == "upscale_promote" {
            return Err("화질 개선은 480p 초안입니다. 승격용 판은 사용할 수 없습니다.".into());
        }
        draft::approved(db, &w.profile, &shot)?;
        let (path, clip) = if let Some(id) = &self.take {
            let t = takes::Take::get(db, w, project, id)?;
            if t.version != self.version
                || t.kind != "video"
                || t.scene != shot["id"]
                || t.hash != self.hash
            {
                return Err(SOURCE.into());
            }
            let (width, height, duration): (u32, u32, f64) = db
                .query_row(
                    "SELECT width,height,duration_sec FROM takes WHERE id=?",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| SOURCE)?;
            let mut frames = (duration * 24.).round() as u32;
            if t.locked {
                let proof = storage::doc(db, project, &format!("proof/{id}"))?;
                let right = proof["value"]["right"].as_u64().ok_or(SOURCE)?;
                frames =
                    review::allowed_end(db, project, &t, right.try_into().map_err(|_| SOURCE)?)?;
            } else if let Some(n) = preview["frames"].as_u64() {
                frames = frames.min(n.try_into().map_err(|_| SOURCE)?);
            }
            if knowledge::file(&t.path)?.metadata().map_err(msg)?.len() > clip::MAX_SOURCE {
                return Err("입력 영상은 64MB까지 지원합니다.".into());
            }
            t.source(db, w, project)?;
            (t.path, Clip::new(width, height, frames)?)
        } else {
            let rel = preview["file"].as_str().ok_or(SOURCE)?;
            if !rel.starts_with(&format!("{}/", ws::SLOTS[2]))
                || !rel.ends_with("/preview.mp4")
                || preview["scene"] != shot["id"]
                || preview["digest"] != self.hash
                || preview["fps"] != 24
                || preview["stamp"] != draft::output_stamp(&shot)?
            {
                return Err(SOURCE.into());
            }
            let path = resolve(&w.locate(db, Some(project))?, rel)?;
            if knowledge::file(&path)?.metadata().map_err(msg)?.len() > clip::MAX_SOURCE
                || file_hash(&path)? != self.hash
            {
                return Err(SOURCE.into());
            }
            let n = |key: &str| {
                preview[key]
                    .as_u64()
                    .and_then(|v| u32::try_from(v).ok())
                    .ok_or(SOURCE)
            };
            (path, Clip::new(n("width")?, n("height")?, n("frames")?)?)
        };
        Ok((shot, path, clip))
    }
}

impl Job {
    fn load(db: &Connection, w: &Workspace, project: &str, id: &str) -> Res<(Self, i64)> {
        if !uuid(id) {
            return Err(DENIED.into());
        }
        let mut doc = storage::doc(db, project, &format!("local_video/{id}"))?;
        let job: Self = serde_json::from_value(doc["value"].take())
            .map_err(|_| "이 작품의 작업 번호를 확인하세요.")?;
        if job.job != id {
            return Err(CHANGED.into());
        }
        if job.state == State::Received {
            let result = job.result.as_ref().ok_or(CHANGED)?;
            let take = takes::Take::get(db, w, project, &result.id)?;
            if take.version != job.input.version
                || take.scene != job.scene
                || take.hash != result.hash
            {
                return Err(CHANGED.into());
            }
            take.verify()?;
        }
        Ok((job, doc["rev"].as_i64().ok_or(CHANGED)?))
    }

    fn value(&self) -> Value {
        let mut v = json!(self);
        v["model"] = json!(MODEL);
        v["kind"] = json!("ai_upscale");
        v
    }

    fn save(&self, db: &Connection, project: &str, rev: i64) -> Res<i64> {
        storage::cas(
            db,
            project,
            &format!("local_video/{}", self.job),
            &self.value(),
            rev,
        )
    }

    fn source(&self, db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
        let (shot, _, clip) = self.input.resolve(db, w, project)?;
        if self.scene != shot["id"] || self.clip != clip {
            return Err(CHANGED.into());
        }
        Ok(shot)
    }

    fn gate(&self, db: &Connection, w: &Workspace, project: &str, shot: &Value) -> Res<()> {
        let board = draft::board_for(&json!({"blocks":[{"scenes":[shot]}]}))?;
        let check = Check {
            project: project.into(),
            document: None,
            op: Operation::Inspect,
            exceptions: vec![],
            focus: vec![],
            input: gate::Input {
                step: 4,
                submit: true,
                model: MODEL.into(),
                platform: "comfyui".into(),
                adapter: "local_comfyui".into(),
                text: draft::raw(shot)?,
                genre: w.project(project)?.genre.clone(),
                blocks: shot["fields"].clone(),
                board: Some(serde_json::from_value(board).map_err(msg)?),
                assets: items(&shot["refs"])?
                    .iter()
                    .filter_map(|r| r["rel"].as_str().map(String::from))
                    .collect(),
                cuts: vec![self.clip.frames as f64 / 24.],
                options: json!({"kind":"ai_upscale","resolution":480,"draft":true,"fps":24,"segment_duration_sec": self.clip.frames as f64/24.,
                    "width":self.clip.width,"height":self.clip.height,"scale":4,"audio":false}),
                ..Default::default()
            },
        };
        let ctx = w.query(db, Some(project), check.context())?;
        let report = w.evaluate(db, &check.input, &ctx.read, &[])?;
        if report.hard > 0 || !report.rubrics.is_empty() {
            return Err("로컬 영상 보정에 필요한 규칙 검사를 통과하지 못했습니다.".into());
        }
        Ok(())
    }

    // Publish once under a deterministic name. A crash between file creation and
    // commit can resume only with the same verified bytes. Never replace a take.
    fn register(
        &mut self,
        db: &mut Connection,
        w: &mut Workspace,
        project: &str,
        rev: i64,
        bytes: &[u8],
    ) -> Res<Value> {
        if self.state != State::Ready || self.output.is_none() || self.result.is_some() {
            return Err(CHANGED.into());
        }
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(msg)?;
        self.source(&tx, w, project)?;
        let report = takes::report(&tx, project, &self.input.version)?;
        let parent = match &self.input.take {
            Some(id) => Some(id.clone()),
            None => takes::lineage(&tx, w, project, &self.scene, &report)?
                .1
                .map(|t| t.id),
        };
        let lineage = if parent.is_some() {
            "incremental_edit"
        } else {
            "fresh_root"
        };
        let hash = ws::sha(bytes);
        let file = format!("{}/AI화질개선_{}.mp4", ws::SLOTS[2], self.job);
        let path = resolve(&w.locate(&tx, Some(project))?, &file)?;
        let used:bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM takes t JOIN scenes s ON s.id=t.scene_id JOIN blocks b ON b.id=s.block_id WHERE b.project_id=? AND (t.file_rel_path=? OR t.file_sha256=?))",
            params![project,file,hash], |r|r.get(0)).map_err(msg)?;
        if used || hash == self.input.hash {
            return Err("원본과 같거나 이미 등록한 영상입니다.".into());
        }
        let n: u32 = tx
            .query_row(
                "SELECT count(*)+1 FROM takes WHERE scene_id=?",
                [&self.scene],
                |r| r.get(0),
            )
            .map_err(msg)?;
        let id = uid();
        let code = format!("T{n:03}");
        let Clip {
            width,
            height,
            frames,
        } = self.clip;
        let duration = frames as f64 / 24.;
        tx.execute("INSERT INTO takes(id,scene_id,prompt_version_id,take_code,lineage_kind,parent_take_id,adapter_kind,media_kind,file_rel_path,file_sha256,width,height,fps,duration_sec,resolution_tier)
            VALUES(?,?,?,?,?,?,'local_comfyui','video',?,?,?,?,24,?,'draft_480p')",
            params![id,self.scene,self.input.version,code,lineage,parent,file,hash,width,height,duration]).map_err(msg)?;
        let info = media::Info {
            width,
            height,
            duration,
            fps: 24.,
            hash: hash.clone(),
            kind: "video".into(),
        };
        storage::audit(
            &tx,
            project,
            "take_generated",
            &id,
            &format!("{code} · 로컬 AI 화질 개선 · 검수 대기"),
            &json!({"id":id,"code":code,"scene":self.scene,"version":self.input.version,"file":file,"source":"local_comfyui",
                "kind":"ai_upscale","model":MODEL,"job":self.job,"output":self.output,"input":self.input,"scale":4,
                "frames":frames,"parent":parent,"lineage":lineage,"info":info,"cost":0}),
            Some(&hash),
        )?;
        self.state = State::Received;
        self.result = Some(Receipt {
            id,
            code,
            file,
            hash: hash.clone(),
        });
        self.save(&tx, project, rev)?;
        if !path.exists() {
            write_new(&path, bytes)?;
        }
        if file_hash(&path)? != hash {
            return Err("같은 이름의 다른 파일이 있습니다. 원본을 확인하세요.".into());
        }
        tx.commit().map_err(msg)?;
        w.writes.mark(&path, hash);
        Ok(self.value())
    }
}

impl Backend {
    pub(super) fn local_video(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        request: Request,
    ) -> Res<Value> {
        let scope = Some(profile);
        match request {
            Request::List {} => {
                self.production_scope(scope, project, |db, _| list(db, project).map(Value::Array))
            }
            Request::Probe {} => comfy::probe(&comfy::client()?),
            Request::Submit {
                approved: false, ..
            }
            | Request::Collect {
                approved: false, ..
            } => Err("한 건을 직접 확인하세요.".into()),
            Request::Submit {
                version,
                take,
                hash,
                ..
            } => {
                let input = Input {
                    version,
                    take,
                    hash,
                };
                if !uuid(&input.version)
                    || input.take.as_deref().is_some_and(|s| !uuid(s))
                    || !digest(&input.hash)
                {
                    return Err(SOURCE.into());
                }
                if let Some(old) =
                    self.production_scope(scope, project, |db, w| input.existing(db, w, project))?
                {
                    return Ok(old);
                }
                let (shot, path, clip) =
                    self.production_scope(scope, project, |db, w| input.resolve(db, w, project))?;
                let mut job = Job {
                    job: uid(),
                    scene: string(&shot["id"])?.into(),
                    input,
                    clip,
                    created: now(),
                    state: State::Unknown,
                    output: None,
                    result: None,
                };
                self.production_scope(scope, project, |db, w| job.gate(db, w, project, &shot))?;
                let c = comfy::client()?;
                comfy::probe(&c)?;
                comfy::idle(&c)?;
                let data = clip.prepare(app, &path, &job.input.hash)?;
                self.production_scope(scope, project, |db, w| {
                    job.source(db, w, project).map(|_| ())
                })?;
                comfy::upload(&c, &job.job, &data)?;
                comfy::idle(&c)?;
                // Commit the exact prompt_id before the only POST. Restart is lookup-only.
                let rev = self.production_scope(scope, project, |db, w| {
                    let tx = db
                        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                        .map_err(msg)?;
                    if job.input.existing(&tx, w, project)?.is_some() {
                        return Err(CHANGED.into());
                    }
                    let shot = job.source(&tx, w, project)?;
                    job.gate(&tx, w, project, &shot)?;
                    let rev = job.save(&tx, project, 0)?;
                    storage::audit(
                        &tx,
                        project,
                        "gate_checked",
                        &job.job,
                        "로컬 AI 영상 보정 · 입력 확인",
                        &json!({"step":4,"model":MODEL,"input":job.input,"clip":clip}),
                        Some(&job.input.hash),
                    )?;
                    tx.commit().map_err(msg)?;
                    Ok(rev)
                })?;
                job.state = comfy::submit(&c, &job.job);
                self.production_scope(scope, project, |db, _| job.save(db, project, rev))?;
                Ok(job.value())
            }
            Request::Status { job: ref id } | Request::Collect { job: ref id, .. } => {
                let collect = matches!(request, Request::Collect { .. });
                let (mut job, mut rev) =
                    self.production_scope(scope, project, |db, w| Job::load(db, w, project, id))?;
                if matches!(job.state, State::Failed | State::Received) {
                    return Ok(job.value());
                }
                let c = comfy::client()?;
                let (state, output) = comfy::status(&c, id)?;
                if job.output.is_some() && job.output != output {
                    return Err(CHANGED.into());
                }
                if job.state != state {
                    job.state = state;
                    job.output = output;
                    rev =
                        self.production_scope(scope, project, |db, _| job.save(db, project, rev))?;
                }
                if !collect || job.state != State::Ready {
                    return Ok(job.value());
                }
                let data = comfy::download(&c, job.output.as_deref().ok_or(CHANGED)?)?;
                if data.get(4..8) != Some(b"ftyp") {
                    return Err("MP4 형식을 확인하세요.".into());
                }
                let tmp = tempfile::tempdir().map_err(msg)?;
                let path = tmp.path().join("result.mp4");
                fs::write(&path, &data).map_err(msg)?;
                job.clip.verify(app, &path)?;
                self.production_scope(scope, project, |db, w| {
                    job.register(db, w, project, rev, &data)
                })
            }
        }
    }
}
