//! A block preview never becomes a reviewed take or a final delivery.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

const KEY: &str = "rough_cut";
const LIMIT: &str = "한 블록은 같은 화면비의 24개 씬, 총 60초까지 시안으로 만들 수 있습니다.";

pub(super) struct Plan {
    block: Value,
    pub frames: u32,
    cues: Vec<Value>,
    captions: String,
}

fn compile(block: &Value) -> Res<Plan> {
    let scenes = items(&block["scenes"])?;
    if scenes.is_empty() || scenes.len() > 24 {
        return Err(LIMIT.into());
    }
    let mut at = 0;
    let mut captions = String::new();
    let mut cues = Vec::new();
    for scene in scenes {
        if scene["aspect"] != scenes[0]["aspect"] {
            return Err(LIMIT.into());
        }
        let end = at + draft::frames(scene)?;
        if end > 24 * 60 {
            return Err(LIMIT.into());
        }
        let line = scene["scriptLine"].as_str().unwrap_or_default();
        let title = if line.trim().is_empty() {
            string(&scene["title"])?
        } else {
            line
        };
        if title.len() > 4096 {
            return Err("시안의 장면별 대본은 4KB 이내로 줄여 주세요.".into());
        }
        let text = title.split_whitespace().collect::<Vec<_>>().join(" ");
        cues.push(json!({"start":at,"end":end,"text":text,"scene":scene["id"]}));
        captions.push_str(&format!(
            "{}\r\n{} --> {}\r\n{}\r\n\r\n",
            cues.len(),
            timeline::subtitle_stamp(at),
            timeline::subtitle_stamp(end),
            text
        ));
        at = end;
    }
    Ok(Plan {
        frames: at,
        block: block["id"].clone(),
        captions,
        cues,
    })
}

pub(super) fn plan(
    db: &Connection,
    w: &Workspace,
    project: &str,
    scene: &draft::Scene,
) -> Res<Plan> {
    let doc = storage::doc(db, project, DOC)?;
    let block = items(&doc["value"]["blocks"])?
        .iter()
        .find(|b| {
            b["scenes"]
                .as_array()
                .is_some_and(|a| a.iter().any(|s| s["id"] == scene.id))
        })
        .ok_or(CHANGED)?;
    let plan = compile(block)?;
    for shot in items(&block["scenes"])? {
        model::verify(&w.profile, w.project(project)?, shot)?;
    }
    Ok(plan)
}

impl Plan {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn publish(
        &self,
        db: &mut Connection,
        project: &str,
        output: &Path,
        dst: &Path,
        rev: i64,
        hash: &str,
        probe: &Value,
    ) -> Res<Value> {
        let name = dst.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
        let file = format!("{}/{name}/preview.mp4", ws::SLOTS[2]);
        let data = json!({"block":self.block,"file":file,"rev":rev,"digest":hash,"frames":self.frames,
            "captions":ws::sha(self.captions.as_bytes()),"cues":self.cues,"created":now()});
        write_new(&output.join("preview.srt"), self.captions.as_bytes())?;
        write_new(
            &output.join("manifest.json"),
            &serde_json::to_vec_pretty(&json!({"result":data,"probe":probe})).map_err(msg)?,
        )?;
        let tx = db.transaction().map_err(msg)?;
        let old = storage::doc(&tx, project, KEY)?;
        storage::cas(
            &tx,
            project,
            KEY,
            &data,
            old["rev"].as_i64().ok_or(CHANGED)?,
        )?;
        storage::audit(
            &tx,
            project,
            "rough_cut_saved",
            string(&self.block)?,
            "블록 영상 시안과 대본 자막 저장",
            &data,
            Some(hash),
        )?;
        fs::rename(output, dst).map_err(msg)?;
        if let Err(e) = tx.commit() {
            fs::rename(dst, output)
                .map_err(|_| "시안 기록에 실패했습니다. 03_테이크의 새 폴더를 확인하세요.")?;
            return Err(msg(e));
        }
        Ok(data)
    }
}

pub(super) fn latest(db: &Connection, project: &str) -> Res<Value> {
    Ok(storage::doc(db, project, KEY)?["value"].clone())
}

pub(super) fn play(
    db: &Connection,
    w: &Workspace,
    project: &str,
    expected: &str,
    frame: Option<u32>,
) -> Res<Value> {
    let data = latest(db, project)?;
    if !digest(expected) || data["digest"] != expected {
        return Err(CHANGED.into());
    }
    let root = w.locate(db, Some(project))?;
    let file = resolve(&root, string(&data["file"])?)?;
    if let Some(index) = frame {
        if u64::from(index) >= data["frames"].as_u64().ok_or(CHANGED)?
            || file_hash(&file)? != expected
        {
            return Err(CHANGED.into());
        }
        let still = asset_watcher::preview_at(&file, true, Some(index))?;
        if file_hash(&file)? != expected {
            return Err(CHANGED.into());
        }
        return Ok(json!(still));
    }
    let bytes = read_blob(&file, 32 << 20)?;
    let captions = read_blob(&file.with_extension("srt"), 128 << 10)?;
    if ws::sha(&bytes) != expected || data["captions"] != ws::sha(&captions) {
        return Err("시안 영상이나 대본 자막이 달라졌습니다. 다시 출력해 주세요.".into());
    }
    Ok(json!(STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scene(frames: u32) -> Value {
        json!({"id":"a","aspect":"16:9","title":"장면","request":"수정 요청","scriptLine":"  하루의\n 시작  ","cuts":[{"frames":frames}]})
    }
    #[test]
    fn captions_use_absolute_frame_boundaries() {
        let plan = compile(&json!({"scenes":[scene(25),scene(23)]})).unwrap();
        assert_eq!(plan.frames, 48);
        assert_eq!(plan.cues[1]["start"], 25);
        assert!(plan
            .captions
            .contains("00:00:01,042 --> 00:00:02,000\r\n하루의 시작"));
    }
    #[test]
    fn never_caption_a_direction_request() {
        let mut legacy = scene(24);
        legacy.as_object_mut().unwrap().remove("scriptLine");
        let plan = compile(&json!({"scenes":[legacy]})).unwrap();
        assert_eq!(plan.cues[0]["text"], "장면");
    }
    #[test]
    fn rejects_mixed_ratios_missing_and_overlong_plans() {
        let mut portrait = scene(24);
        portrait["aspect"] = json!("9:16");
        assert!(compile(&json!({"scenes":[scene(24),portrait]})).is_err());
        assert!(compile(&json!({"scenes":[scene(1440),scene(1)]})).is_err());
        assert!(compile(&json!({"scenes":[]})).is_err());
        assert!(compile(&json!({"scenes":vec![scene(1);25]})).is_err());
    }
}
