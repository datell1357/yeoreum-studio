use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::process::{Command, Stdio};
use tauri::Manager;
use tempfile::TempDir;

const BUSY: &str = "프리비즈를 출력하고 있습니다.";
const BAD: &str = "프레임 번호 또는 출력 크기가 올바르지 않습니다.";
const FAILED: &str = "프리비즈 인코딩 또는 프레임 검증에 실패했습니다.";
const MISSING: &str = "앱에 포함된 영상 도구를 확인하세요.";

pub struct Render {
    job: String,
    profile: String,
    project: String,
    scene: String,
    code: String,
    rev: i64,
    stamp: String,
    dir: TempDir,
    width: u32,
    height: u32,
    frames: u32,
    keys: Vec<u32>,
    next: u32,
    rough: Option<rough_cut::Plan>,
}
fn png(text: &str, width: u32, height: u32) -> Res<Vec<u8>> {
    if text.len() > 4 * 1024 * 1024 {
        return Err(BAD.into());
    }
    let data = STANDARD.decode(text).map_err(|_| BAD)?;
    if data.len() < 45
        || !data.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || data[16..20] != width.to_be_bytes()
        || data[20..24] != height.to_be_bytes()
        || !data.ends_with(b"IEND\xaeB\x60\x82")
    {
        return Err(BAD.into());
    }
    Ok(data)
}
pub(super) fn command(app: &AppHandle, bin: &str, dir: &Path) -> Res<Command> {
    let path = app
        .path()
        .resource_dir()
        .map_err(|_| MISSING)?
        .join("media")
        .join(bin);
    #[cfg(debug_assertions)]
    let path = if path.is_file() {
        path
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("media")
            .join(bin)
    };
    if !path.is_file() || path.is_symlink() {
        return Err(MISSING.into());
    }
    let mut cmd = Command::new(path);
    cmd.current_dir(dir)
        .stdin(Stdio::null())
        .env_remove("FFREPORT");
    Ok(cmd)
}
fn info_valid(info: &Value, w: u32, h: u32, n: u32) -> bool {
    let stream = &info["streams"][0];
    let frames = |field: &str| stream[field].as_str().and_then(|v| v.parse::<u32>().ok());
    info["format"]["nb_streams"] == 1
        && stream["codec_name"] == "h264"
        && stream["pix_fmt"] == "yuv420p"
        && stream["width"] == w
        && stream["height"] == h
        && frames("nb_read_frames") == Some(n)
        && frames("nb_frames") == Some(n)
        && stream["avg_frame_rate"] == "24/1"
        && stream["r_frame_rate"] == "24/1"
        && stream["duration"]
            .as_str()
            .and_then(|d| d.parse::<f64>().ok())
            .is_some_and(|d| (d - n as f64 / 24.).abs() < 0.001)
}
impl Render {
    fn matches(&self, profile: &str, project: &str, job: &str) -> bool {
        self.profile == profile && self.project == project && self.job == job
    }
    fn record(&mut self, index: u32, color: String, depth: Option<String>) -> Res<Value> {
        if index != self.next
            || index >= self.frames
            || depth.is_some() != self.keys.contains(&index)
        {
            return Err(BAD.into());
        }
        let bytes = png(&color, self.width, self.height)?;
        if let Some(depth) = depth {
            let data = png(&depth, self.width, self.height)?;
            write_new(
                &self.dir.path().join(format!("output/depth_{index:06}.png")),
                &data,
            )?;
        }
        write_new(&self.dir.path().join(format!("f{index:06}.png")), &bytes)?;
        self.next += 1;
        Ok(json!(self.next))
    }
    fn encode(&self, app: &AppHandle) -> Res<Value> {
        if self.next != self.frames {
            return Err("일부 프레임이 누락됐습니다.".into());
        }
        let dir = self.dir.path();
        let output = command(app, "ffmpeg", dir)?
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-cpucount",
                "1",
                "-threads",
                "1",
                "-filter_threads",
                "1",
                "-framerate",
                "24",
                "-start_number",
                "0",
                "-i",
                "f%06d.png",
                "-an",
                "-vf",
                "format=yuv420p",
                "-c:v",
                "h264_videotoolbox",
                "-allow_sw",
                "1",
                "-b:v",
                "2400k",
                "-movflags",
                "+faststart",
                "-n",
                "output/preview.mp4",
            ])
            .output()
            .map_err(|_| MISSING)?;
        if !output.status.success() {
            return Err(FAILED.into());
        }
        let result=command(app,"ffprobe",dir)?.args(["-v","error","-cpucount","1","-threads","1","-count_frames","-show_entries","stream=codec_name,codec_type,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_read_frames,nb_frames,duration,time_base,start_time:format=duration,nb_streams,format_name","-of","json","output/preview.mp4"]).output().map_err(|_|MISSING)?;
        let info: Value = serde_json::from_slice(&result.stdout).map_err(|_| FAILED)?;
        if !result.status.success() || !info_valid(&info, self.width, self.height, self.frames) {
            return Err(FAILED.into());
        }
        Ok(info)
    }
    fn commit(&self, db: &mut Connection, w: &Workspace, info: Value) -> Res<Value> {
        let scene = draft::Scene::open(db, w, &self.project, self.rev)?;
        if scene.stamp != self.stamp || scene.id != self.scene {
            return Err(CHANGED.into());
        }
        let root = w.locate(db, Some(&self.project))?;
        let slot = resolve(&root, ws::SLOTS[2])?;
        if self.dir.path().parent() != Some(slot.as_path()) || self.dir.path().is_symlink() {
            return Err(CHANGED.into());
        }
        let kind = if self.rough.is_some() {
            "블록시안"
        } else {
            "프리비즈"
        };
        let name = format!("{kind}_{}_{}", self.code, &self.job[..12]);
        let dst = resolve(&slot, &name)?;
        if dst.exists() {
            return Err("같은 이름의 프리비즈가 있습니다.".into());
        }
        let output = self.dir.path().join("output");
        let hash = file_hash(&output.join("preview.mp4"))?;
        if let Some(plan) = &self.rough {
            return plan.publish(db, &self.project, &output, &dst, self.rev, &hash, &info);
        }
        let mut images = Vec::new();
        for i in &self.keys {
            let file = format!("key_{i:06}.png");
            let depth = format!("depth_{i:06}.png");
            fs::rename(
                self.dir.path().join(format!("f{i:06}.png")),
                output.join(&file),
            )
            .map_err(msg)?;
            images.push(json!({"frame":i,"file":file,"depth":depth,"sha256":file_hash(&output.join(&file))?,"depthSha256":file_hash(&output.join(&depth))?}));
        }
        let prefix = format!("{}/{name}", ws::SLOTS[2]);
        let data = json!({"scene":self.scene,"file":format!("{prefix}/preview.mp4"),"still":format!("{prefix}/key_000000.png"),"depth":format!("{prefix}/depth_000000.png"),
            "frames":self.frames,"width":self.width,"height":self.height,"fps":24,"digest":hash,"keys":self.keys,"stamp":draft::output_stamp(&scene.shot)?,"created":now(),"rev":self.rev});
        let manifest = json!({"result":data,"images":images,"probe":info,"depthMeters":[0.05,24.0],"near":"white","projection":"camera","cuts":scene.shot["cuts"]});
        write_new(
            &output.join("manifest.json"),
            &serde_json::to_vec_pretty(&manifest).map_err(msg)?,
        )?;
        let tx = db.transaction().map_err(msg)?;
        let key = format!("previs/{}", self.scene);
        let old = storage::doc(&tx, &self.project, &key)?;
        storage::cas(
            &tx,
            &self.project,
            &key,
            &data,
            old["rev"].as_i64().ok_or(CHANGED)?,
        )?;
        if tx
            .execute(
                "UPDATE scenes SET previs_clip_path=?,previs_depth_path=? WHERE id=?",
                params![string(&data["file"])?, string(&data["depth"])?, self.scene],
            )
            .map_err(msg)?
            != 1
        {
            return Err(CHANGED.into());
        }
        storage::audit(
            &tx,
            &self.project,
            "previs_staged",
            &self.scene,
            &format!("{} · 24fps 프리비즈 {}프레임", self.code, self.frames),
            &data,
            Some(&hash),
        )?;
        fs::rename(&output, &dst).map_err(msg)?;
        if let Err(e) = tx.commit() {
            // Put this job's new directory back into its private staging folder.
            if fs::rename(&dst, &output).is_err() {
                return Err(
                    "출력 기록에 실패했습니다. 03_테이크에서 미등록 출력 폴더를 확인하세요.".into(),
                );
            }
            return Err(msg(e));
        }
        Ok(data)
    }
}

impl Backend {
    pub(super) fn begin_render(
        &self,
        db: &Connection,
        w: &Workspace,
        project: &str,
        rev: i64,
        block: bool,
    ) -> Res<Value> {
        let mut pending = self.render.try_lock().map_err(|_| BUSY)?;
        if pending.is_some() {
            return Err(BUSY.into());
        }
        let scene = draft::Scene::open(db, w, project, rev)?;
        let rough = if block {
            Some(rough_cut::plan(db, w, project, &scene)?)
        } else {
            model::verify(&w.profile, w.project(project)?, &scene.shot)?;
            None
        };
        let (width, height) = match string(&scene.shot["aspect"])? {
            "9:16" => (432, 768),
            "1:1" => (512, 512),
            _ => (768, 432),
        };
        let frames = match &rough {
            Some(plan) => plan.frames,
            None => draft::frames(&scene.shot)?,
        };
        let mut at = 0u32;
        let mut keys = vec![];
        for c in items(&scene.shot["cuts"])? {
            let n = c["frames"].as_u64().ok_or(BAD)? as u32;
            keys.extend([at, at + n / 2, at + n - 1]);
            at += n;
        }
        if block {
            keys.clear();
        } else {
            keys.dedup();
        }
        let slot = folder(&w.locate(db, Some(project))?, ws::SLOTS[2])?;
        let dir = tempfile::Builder::new()
            .prefix(".ys-frames-")
            .tempdir_in(slot)
            .map_err(msg)?;
        fs::create_dir(dir.path().join("output")).map_err(msg)?;
        let job = uid();
        let response = json!({"job":job,"frames":frames,"keys":keys});
        *pending = Some(Render {
            profile: w.profile.id.clone(),
            project: project.into(),
            scene: scene.id,
            code: scene.code,
            stamp: scene.stamp,
            rev,
            dir,
            frames,
            keys,
            width,
            height,
            job,
            next: 0,
            rough,
        });
        Ok(response)
    }
    pub(super) fn frame(
        &self,
        profile: &str,
        project: &str,
        job: &str,
        index: u32,
        color: String,
        depth: Option<String>,
    ) -> Res<Value> {
        self.production_scope(Some(profile), project, |_, _| Ok(()))?;
        let mut pending = self.render.try_lock().map_err(|_| BUSY)?;
        let r = pending
            .as_mut()
            .filter(|r| r.matches(profile, project, job))
            .ok_or(CHANGED)?;
        r.record(index, color, depth)
    }
    pub(super) fn cancel_render(&self, profile: &str, project: &str, job: &str) -> Res<Value> {
        let mut pending = self.render.try_lock().map_err(|_| BUSY)?;
        if pending
            .as_ref()
            .is_some_and(|r| r.matches(profile, project, job))
        {
            *pending = None
        }
        Ok(Value::Null)
    }
    pub(super) fn finish_render(
        &self,
        app: &AppHandle,
        profile: &str,
        project: &str,
        job: &str,
    ) -> Res<Value> {
        let mut pending = self.render.try_lock().map_err(|_| BUSY)?;
        if !pending
            .as_ref()
            .is_some_and(|r| r.matches(profile, project, job))
        {
            return Err(CHANGED.into());
        }
        let r = pending.take().ok_or(CHANGED)?;
        let info = r.encode(app)?;
        self.production_scope(Some(profile), project, |db, w| r.commit(db, w, info))
    }
}

pub fn artifact(
    db: &Connection,
    w: &Workspace,
    project: &str,
    file: &str,
    frame: Option<u32>,
) -> Res<Value> {
    if let Some(n) = frame {
        let valid:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM docs d JOIN json_each(d.v,'$.keys') k
            WHERE d.project_id=?1 AND d.k LIKE 'previs/%' AND k.value=?3 AND ?2 IN(json_extract(d.v,'$.still'),json_extract(d.v,'$.depth')))",
            params![project,file,n],|r|r.get(0)).map_err(msg)?;
        if !valid {
            return Err(DENIED.into());
        }
        let stem = file.strip_suffix("000000.png").ok_or(DENIED)?;
        let path = resolve(&w.locate(db, Some(project))?, &format!("{stem}{n:06}.png"))?;
        return Ok(json!(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(read_blob(&path, 4 << 20)?)
        )));
    }
    let valid:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM docs WHERE project_id=?1 AND k LIKE 'previs/%' AND ?2 IN(json_extract(v,'$.still'),json_extract(v,'$.depth'),json_extract(v,'$.file'))) OR EXISTS(SELECT 1 FROM docs WHERE project_id=?1 AND k='rough_cut' AND ?2=json_extract(v,'$.file')) OR EXISTS(SELECT 1 FROM prompt_versions v JOIN scenes s ON v.scene_id=s.id JOIN blocks b ON b.id=s.block_id WHERE b.project_id=?1 AND json_extract(v.preflight_report_json,'$.file')=?2)",params![project,file],|r|r.get(0)).map_err(msg)?;
    if !valid {
        return Err(DENIED.into());
    }
    let path = resolve(&w.locate(db, Some(project))?, file)?;
    knowledge::file(&path)?;
    if !Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(msg)?
        .success()
    {
        return Err("Finder에서 파일을 열 수 없습니다.".into());
    }
    Ok(Value::Null)
}
