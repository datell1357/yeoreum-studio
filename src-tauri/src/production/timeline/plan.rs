use super::*;
use serde::Serialize;
use std::collections::BTreeMap;

const RANGE: &str = "트림과 음성 교체 구간을 원본 프레임 안에서 확인하세요.";
const LOCK: &str = "05 검수에서 채택하고 잠근 영상을 선택하세요.";
const SOUND: &str = "소리 원본을 확인하고 다시 연결하세요.";

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Sound {
    pub rel: String,
    pub hash: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Patch {
    pub start: u32,
    pub end: u32,
    pub word: String,
    pub reading: String,
    pub sound: Option<Sound>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Cue {
    pub lang: String,
    pub start: u32,
    pub end: u32,
    pub text: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Overlay {
    pub take: String,
    pub at: u32,
    pub start: u32,
    pub end: u32,
    pub x: i32,
    pub y: i32,
    pub scale: u32,
    pub opacity: u32,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Motion {
    pub at: u32,
    pub x: i32,
    pub y: i32,
    pub scale: u32,
    pub rotation: i32,
    pub opacity: u32,
    pub speed: u32,
}
fn zero(n: &u32) -> bool {
    *n == 0
}
fn placement(x: i32, y: i32, scale: u32, opacity: u32) -> bool {
    (-100..=100).contains(&x)
        && (-100..=100).contains(&y)
        && (10..=300).contains(&scale)
        && opacity <= 100
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Clip {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub motion: Vec<Motion>,
    #[serde(default, skip_serializing_if = "zero")]
    pub fade_in: u32,
    #[serde(default, skip_serializing_if = "zero")]
    pub fade_out: u32,
    #[serde(default, skip_serializing_if = "zero")]
    pub audio_in: u32,
    #[serde(default, skip_serializing_if = "zero")]
    pub audio_out: u32,
    pub take: String,
    pub start: u32,
    pub end: u32,
    pub script: String,
    pub captions: [String; 3],
    pub volume: u8,
    pub sound: Option<Sound>,
    pub level: u8,
    pub patches: Vec<Patch>,
}
impl Clip {
    pub fn len(&self) -> u32 {
        self.end - self.start
    }
    fn sounds(&self) -> impl Iterator<Item = &Sound> {
        self.sound
            .iter()
            .chain(self.patches.iter().filter_map(|p| p.sound.as_ref()))
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cues: Option<Vec<Cue>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub overlays: Vec<Overlay>,
    pub clips: Vec<Clip>,
    pub aspect: String,
    pub size: u32,
    pub burn: bool,
}
impl Edit {
    pub fn frames(&self) -> u32 {
        self.clips.iter().map(Clip::len).sum()
    }
    pub fn dimensions(&self, preview: bool) -> (u32, u32) {
        let short = if preview { 360 } else { self.size };
        let long = (short * 8 + 4) / 9 * 2;
        match self.aspect.as_str() {
            "9:16" => (short, long),
            "16:9" => (long, short),
            _ => (short, short),
        }
    }
    pub(super) fn validate(&self) -> Res<()> {
        if !matches!(self.aspect.as_str(), "16:9" | "9:16" | "1:1")
            || !matches!(self.size, 480 | 720 | 1080)
            || self.clips.len() > 512
        {
            return Err("출력 크기와 클립 수를 확인하세요. 최대 512컷입니다.".into());
        }
        for clip in &self.clips {
            if uuid::Uuid::parse_str(&clip.take).is_err()
                || clip.end > 86_400
                || clip.start >= clip.end
                || clip.level > 150
                || clip.volume > 150
                || clip.patches.len() > 16
                || !line(&clip.script, 600)
                || clip
                    .captions
                    .iter()
                    .any(|c| !line(c, 160) || c.contains("-->"))
            {
                return Err(RANGE.into());
            }
            if clip.motion.len() > 32
                || clip.motion.windows(2).any(|p| p[0].at >= p[1].at)
                || clip.motion.iter().any(|m| {
                    m.at >= clip.len()
                        || !placement(m.x, m.y, m.scale, m.opacity)
                        || !(-360..=360).contains(&m.rotation)
                        || !(25..=400).contains(&m.speed)
                })
                || clip.fade_in.saturating_add(clip.fade_out) > clip.len()
                || clip.audio_in.saturating_add(clip.audio_out) > clip.len()
            {
                return Err("키프레임과 페이드를 컷 길이 안에서 확인하세요.".into());
            }
            for r in clip.sounds() {
                if !digest(&r.hash)
                    || !r.rel.split('/').all(knowledge::valid_part)
                    || !audio::supports_sound(&r.rel)
                {
                    return Err(SOUND.into());
                }
            }
            let mut prev = clip.start;
            for p in &clip.patches {
                if p.start < prev || p.end <= p.start || p.end > clip.end {
                    return Err(RANGE.into());
                }
                if !line(&p.word, 300)
                    || p.word.trim().is_empty()
                    || !clip.script.contains(&p.word)
                    || !line(&p.reading, 300)
                    || (p.sound.is_none() && !speakable(&p.reading))
                {
                    return Err("대본에 있는 말과 교체할 발음을 확인하세요.".into());
                }
                prev = p.end;
            }
        }
        if self.frames() > 24 * 3600 {
            return Err("한 타임라인은 60분까지 지원합니다.".into());
        }
        let frames = self.frames();
        if self.overlays.len() > 32 {
            return Err("겹침 영상은 최대 32개입니다.".into());
        }
        let mut layers: Vec<_> = self.overlays.iter().collect();
        layers.sort_by_key(|c| c.at);
        let mut stop = 0;
        for c in layers {
            if uuid::Uuid::parse_str(&c.take).is_err()
                || c.at < stop
                || c.at >= frames
                || c.end > 86_400
                || c.start >= c.end
                || c.end - c.start > frames - c.at
                || !placement(c.x, c.y, c.scale, c.opacity)
            {
                return Err("겹침 영상의 구간과 배치를 확인하세요.".into());
            }
            stop = c.at + c.end - c.start;
        }
        if let Some(cues) = &self.cues {
            if cues.len() > 4096 {
                return Err("한 편에 자막은 4,096개까지 지원합니다.".into());
            }
            let mut sorted: Vec<_> = cues.iter().collect();
            sorted.sort_by_key(|c| (&c.lang, c.start));
            let mut ends = BTreeMap::new();
            for c in sorted {
                if !matches!(c.lang.as_str(), "ko" | "en" | "ja")
                    || c.end > frames
                    || c.start >= c.end
                    || c.text.chars().count() > 160
                    || c.text.contains("-->")
                    || c.text.split('\n').count() > 2
                    || c.text
                        .split('\n')
                        .any(|l| l.trim().is_empty() || !line(l, 160))
                {
                    return Err("자막 언어와 문구, 시작과 끝 프레임을 확인하세요.".into());
                }
                if ends
                    .insert(&c.lang, c.end)
                    .is_some_and(|prev| prev > c.start)
                {
                    return Err("같은 언어의 자막이 겹칩니다.".into());
                }
            }
        }
        Ok(())
    }
}

fn line(s: &str, max: usize) -> bool {
    s.chars().count() <= max && !s.chars().any(char::is_control)
}
fn speakable(s: &str) -> bool {
    // Never pass embedded speech commands or option syntax to the local voice.
    s.chars().any(char::is_alphanumeric)
        && s.chars()
            .all(|c| c.is_alphanumeric() || " .,?!·…'’“”".contains(c))
}
fn parse(v: &Value) -> Res<Edit> {
    let edit: Edit =
        serde_json::from_value(v.clone()).map_err(|_| "타임라인 형식을 확인하세요.")?;
    edit.validate()?;
    Ok(edit)
}
pub(in crate::production) fn validate_body(body: &Value) -> Res<()> {
    if !body["timeline"].is_null() {
        parse(&body["timeline"])?;
    }
    for b in items(&body["blocks"])? {
        for s in items(&b["scenes"])? {
            let speech = &s["speech"];
            if !speech.is_null()
                && (speech.as_object().is_none_or(|obj| obj.len() != 2)
                    || !line(string(&speech["script"])?, 600)
                    || !line(string(&speech["reading"])?, 600))
            {
                return Err("대사와 읽는 법을 한 줄씩 입력하세요.".into());
            }
        }
    }
    Ok(())
}
fn first_frame(model: &str) -> u32 {
    static KLING: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
        r"(?i)(?:^|[^a-z0-9])(?:kling|클링)(?:[\s_-]*(?:ai|video|v))*[\s_-]*4[._-]5(?:$|[^0-9])"
    ).unwrap()
    });
    if KLING.is_match(model) {
        12
    } else {
        0
    }
}

pub(super) struct Source {
    pub take: takes::Take,
    pub model: String,
    pub platform: String,
    pub label: String,
    pub first: u32,
    pub frames: u32,
    pub width: u32,
    pub height: u32,
    pub rel: String,
    pub version_no: u32,
    pub adapter: String,
    pub proof: String,
}
pub(super) fn source(
    db: &Connection,
    w: &Workspace,
    project: &str,
    id: &str,
    verify: bool,
) -> Res<Source> {
    if let Some(s) = footage::source(db, w, project, id)? {
        return Ok(s);
    }
    let take = takes::Take::get(db, w, project, id)?;
    if take.kind != "video" || !take.locked || take.status != "passed" {
        return Err(LOCK.into());
    }
    let mut q=db.prepare("SELECT v.target_model,v.target_platform,b.code||'-'||s.code||' '||s.title,t.width,t.height,
        t.file_rel_path,v.version_no,t.adapter_kind, json_extract(d.v,'$.right'),json_extract(d.v,'$.proof')
        FROM takes t JOIN prompt_versions v ON t.prompt_version_id=v.id JOIN scenes s ON s.id=t.scene_id
        JOIN blocks b ON b.id=s.block_id JOIN docs d ON d.project_id=b.project_id AND d.k='proof/'||t.id
        WHERE t.id=?1 AND b.project_id=?2 AND t.file_sha256=t.locked_sha256 AND t.locked_at IS NOT NULL
        AND json_extract(t.qa_scores_json,'$.proof')=json_extract(d.v,'$.proof')
        AND json_extract(d.v,'$.hash')=t.file_sha256 AND t.scene_id=v.scene_id").map_err(msg)?;
    let mut s = q
        .query_row(params![id, project], |r| {
            Ok(Source {
                take,
                model: r.get(0)?,
                platform: r.get(1)?,
                label: r.get(2)?,
                width: r.get(3)?,
                height: r.get(4)?,
                rel: r.get(5)?,
                version_no: r.get(6)?,
                adapter: r.get(7)?,
                first: 0,
                frames: r.get(8)?,
                proof: r.get(9)?,
            })
        })
        .map_err(|_| LOCK)?;
    s.first = first_frame(&s.model);
    s.frames = review::allowed_end(db, project, &s.take, s.frames)?;
    if !verify {
        player::verified(&s.take.path, &s.take.hash)?;
    }
    if verify {
        review::validate_record(db, w, project, &s.take)?;
        let frozen = versions::snapshot(db, w, project, &s.take.version)?;
        if frozen["model"] != s.model || frozen["platform"] != s.platform {
            return Err(CHANGED.into());
        }
    }
    Ok(s)
}

pub(super) fn catalog(db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
    let mut q=db.prepare("SELECT t.id FROM takes t JOIN scenes s ON s.id=t.scene_id JOIN blocks b ON b.id=s.block_id
        WHERE b.project_id=? AND t.qa_status='passed' AND t.media_kind='video' AND t.is_locked=1
        ORDER BY b.order_index,s.order_index,t.locked_at DESC,t.rowid DESC").map_err(msg)?;
    let mut ids = q
        .query_map([project], |r| r.get::<_, String>(0))
        .map_err(msg)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(msg)?;
    ids.extend(footage::ids(db, project)?);
    let mut list = vec![];
    let mut missing = vec![];
    let mut invalid = 0;
    for id in ids {
        let Ok(s) = source(db, w, project, &id, false) else {
            invalid += 1;
            if let Ok((s, rev)) = footage::missing(db, w, project, &id) {
                missing.push(json!({
                    "id":id, "name":s.label, "proof":s.proof, "linkRev":rev,
                    "first":s.first, "frames":s.frames, "hash":s.take.hash
                }));
            }
            continue;
        };
        list.push(
            json!({"id":id,"scene":s.take.scene,"label":s.label,"model":s.model,"code":s.take.code,
            "version":s.version_no,"first":s.first,"camera":s.adapter=="camera","frames":s.frames,
            "received":s.adapter=="camera" && s.take.report["received"].is_object(),
            "width":s.width,"height":s.height,"proof":s.proof,"speech":s.take.report["speech"]}),
        );
    }
    Ok(json!({"list":list,"invalid":invalid,"missing":missing,"voice":voice::status(&w.profile)}))
}
pub(super) fn sound_list(db: &Connection, w: &Workspace, query: &str) -> Res<Value> {
    knowledge::ensure_safe(query)?;
    let mut stmt=db.prepare("SELECT rel_path,sha256,duration_sec FROM asset_index WHERE profile_id=? AND kind='audio'
        AND missing=0 AND bytes>0 AND instr(lower(rel_path),?)>0 ORDER BY favorite DESC,mtime_ms DESC").map_err(msg)?;
    let mut rows = stmt
        .query(params![w.profile.id, knowledge::nfc(query).to_lowercase()])
        .map_err(msg)?;
    let mut list = Vec::new();
    while let Some(row) = rows.next().map_err(msg)? {
        let rel: String = row.get(0).map_err(msg)?;
        if !audio::supports_sound(&rel) {
            continue;
        }
        list.push(json!({
            "rel":rel,"hash":row.get::<_,Option<String>>(1).map_err(msg)?,
            "duration":row.get::<_,Option<f64>>(2).map_err(msg)?
        }));
        if list.len() == 100 {
            break;
        }
    }
    Ok(Value::Array(list))
}

pub(super) struct Plan {
    pub title: String,
    pub root: PathBuf,
    pub edit: Edit,
    pub stamp: String,
    pub sources: BTreeMap<String, Source>,
    pub sounds: BTreeMap<String, PathBuf>,
}
impl Plan {
    pub fn load(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Self> {
        let doc = storage::doc(db, project, DOC)?;
        if doc["rev"] != rev {
            return Err(CHANGED.into());
        }
        let plan = Self::build(db, w, project, &doc["value"]["timeline"], true)?;
        if plan.edit.clips.is_empty() {
            return Err("확정 영상을 조립하세요.".into());
        }
        Ok(plan)
    }
    pub(in crate::production) fn build(
        db: &Connection,
        w: &Workspace,
        project: &str,
        v: &Value,
        verify: bool,
    ) -> Res<Self> {
        let edit = parse(v)?;
        let mut sources = BTreeMap::new();
        let mut sounds = BTreeMap::new();
        for (id, start, end) in edit
            .clips
            .iter()
            .map(|c| (&c.take, c.start, c.end))
            .chain(edit.overlays.iter().map(|c| (&c.take, c.start, c.end)))
        {
            if !sources.contains_key(id) {
                sources.insert(id.clone(), source(db, w, project, id, verify)?);
            }
            let s = &sources[id];
            if s.adapter == "camera" && (start < s.first || end > s.frames) {
                return Err(
                    "촬영 원본의 확인 범위를 벗어났습니다. 06에서 구간을 확인하세요.".into(),
                );
            }
            if start < s.first {
                return Err("Kling 4.5 영상은 앞 12프레임을 제외하세요.".into());
            }
            if end > s.frames {
                return Err(format!(
                    "확인한 끝 {}프레임을 넘습니다. 05에서 끝부분을 확인하거나 06에서 줄이세요.",
                    s.frames
                ));
            }
            if draft::is_seedance(&s.model) && edit.size > 480 {
                return Err("이 모델은 480p 초안으로만 출력할 수 있습니다.".into());
            }
        }
        for c in &edit.clips {
            for a in c.sounds() {
                let path = asset_watcher::asset_path(db, &w.profile, &a.rel).map_err(|_| SOUND)?;
                player::verified(&path, &a.hash).map_err(|_| SOUND)?;
                sounds.insert(a.rel.clone(), path);
            }
        }
        let work = w.project(project)?;
        let mut title = work.title.clone();
        if let Some(code) = &work.episode_code {
            title.push(' ');
            title.push_str(code)
        }
        Ok(Self {
            root: w.locate(db, Some(project))?,
            title,
            edit,
            stamp: ws::sha(v.to_string().as_bytes()),
            sources,
            sounds,
        })
    }
    pub fn provenance(&self) -> Vec<Value> {
        self.sources.values().map(|s|json!({"take":s.take.id,"file":s.rel,"route":s.adapter,"sha256":s.take.hash,"proof":s.proof,"first":s.first,"end":s.frames})).collect()
    }
    pub fn lines(&self) -> String {
        self.edit
            .clips
            .iter()
            .map(|c| c.script.trim())
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }
    pub fn gate(
        &self,
        db: &Connection,
        w: &Workspace,
        project: &str,
        gaps: &[f64],
    ) -> Res<Vec<String>> {
        let mut notes = std::collections::BTreeSet::new();
        let board = storage::doc(db, project, DOC)?;
        let layout = draft::board_for(&board["value"])?;
        let mut offset = 0;
        let mut seen = std::collections::BTreeSet::new();
        let primary = self.edit.clips.iter().map(|c| (&c.take, c.len(), Some(c)));
        let secondary = self
            .edit
            .overlays
            .iter()
            .map(|v| (&v.take, v.end - v.start, None));
        for (id, length, clip) in primary.chain(secondary) {
            let s = &self.sources[id];
            let mut args = vec![];
            let mut assets = vec![];
            if let Some(clip) = clip {
                args.push(clip.script.as_str());
                if let Some(cues) = &self.edit.cues {
                    args.extend(
                        cues.iter()
                            .filter(|c| c.start < offset + clip.len() && c.end > offset)
                            .map(|c| c.text.as_str()),
                    );
                } else {
                    args.extend(clip.captions.iter().map(String::as_str));
                }
                offset += clip.len();
                args.extend(clip.patches.iter().map(|p| p.reading.as_str()));
                assets.extend(clip.sounds().map(|a| a.rel.clone()));
            }
            for r in items(&s.take.refs)? {
                assets.push(string(&r["rel"])?.to_string())
            }
            if !seen.insert((id, length, args.clone(), assets.clone())) {
                continue;
            }
            let input = gate::Input {
                step: 6,
                text: args.join("\n"),
                model: s.model.clone(),
                platform: s.platform.clone(),
                genre: w.project(project)?.genre.clone(),
                adapter: "local".into(),
                assets,
                options: json!({"has_audit":true,"resolution":self.edit.size,"segment_duration_sec":length as f64/24.}),
                board: Some(serde_json::from_value(layout.clone()).map_err(msg)?),
                cuts: vec![length as f64 / 24.],
                silence: gaps.to_vec(),
                ..Default::default()
            };
            let reads: Vec<String> =
                serde_json::from_value(s.take.report["read"].clone()).unwrap_or_default();
            let verdict = w.evaluate(db, &input, &reads, &[])?;
            for item in verdict.issues.iter().chain(&verdict.rubrics) {
                let note = format!("{} · {}", item.title, item.message);
                if item.severity == "hard" {
                    return Err(note);
                }
                notes.insert(note);
            }
        }
        Ok(notes.into_iter().collect())
    }
}
pub(in crate::production) fn check_edit(
    db: &Connection,
    w: &Workspace,
    project: &str,
    body: &Value,
    rev: i64,
) -> Res<()> {
    let value = &body["timeline"];
    if !value.is_null() {
        Plan::build(db, w, project, value, true)?;
    }
    storage::audit(
        db,
        project,
        "timeline_edited",
        project,
        "편집판 저장",
        &json!({"rev":rev,"clips":value["clips"].as_array().map_or(0,Vec::len)}),
        Some(&ws::sha(value.to_string().as_bytes())),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sound_choices_and_pronunciation_patches_match_the_decoder() {
        let mut edit = json!({"clips":[{"take":uid(),"start":0,"end":24,"script":"우리","captions":["","",""],"level":100,"volume":30,
            "patches":[{"start":2,"end":6,"word":"우","reading":"우"}]}],"burn":false,"aspect":"16:9","size":480});
        for ext in [
            "wav", "aiff", "mp3", "AAC", "M4A", "flac", "OGG", "ogg", "mp4",
        ] {
            let sound = json!({"rel":format!("voice.{ext}"),"hash":"a".repeat(64)});
            let supported = !matches!(ext, "ogg" | "OGG" | "mp4");
            for field in ["/clips/0/sound", "/clips/0/patches/0/sound"] {
                let parent = field.strip_suffix("/sound").unwrap();
                edit.pointer_mut(parent).unwrap()["sound"] = sound.clone();
                assert_eq!(parse(&edit).is_ok(), supported, "{field} {ext}");
                edit.pointer_mut(parent).unwrap()["sound"] = Value::Null;
            }
        }
    }
    #[test]
    fn reference_cut_is_for_45_only() {
        for model in ["Kling 4.5", "KLING-v4-5-Pro", "클링 4.5", "kling video 4.5"] {
            assert_eq!(first_frame(model), 12)
        }
        for model in ["Kling 4.51", "Kling 4.0", "4.5", "kling 14.5", "other"] {
            assert_eq!(first_frame(model), 0)
        }
    }
    #[test]
    fn time_ranges_are_independent_and_bounded() {
        let c = json!({"take":uid(),"start":0,"end":144,"volume":100,"script":"","captions":["","",""],"level":100,"patches":[]});
        let mut v = json!({"clips":vec![c.clone();300],"size":480,"aspect":"16:9","burn":true,"cues":[{"lang":"ko","start":140,"end":160,"text":"한 구절만"},{"lang":"ja","start":140,"end":160,"text":"一行"}]});
        assert_eq!(parse(&v).unwrap().frames(), 43200);
        v["cues"][1]["lang"] = json!("ko");
        assert!(parse(&v).is_err());
        v["cues"] = json!([]);
        v["clips"][0]["audioIn"] = json!(145);
        assert!(parse(&v).is_err());
        v["clips"] = json!(vec![c; 513]);
        assert!(parse(&v).is_err());
    }
    #[test]
    fn patch_commands_and_overlap_rejected() {
        let mut v = json!({"clips":[{"take":uid(),"start":1,"end":10,"script":"우리","captions":["우리","",""],"level":100,"volume":30,"patches":[{"start":2,"end":6,"word":"우","reading":"우"}]}],"burn":true,"aspect":"9:16","size":480});
        assert_eq!(parse(&v).unwrap().frames(), 9);
        for input in ["[[slnc 1000]]", "-f", "", "  ", "한\n글"] {
            assert!(!speakable(input))
        }
        let patch = v["clips"][0]["patches"][0].clone();
        v["clips"][0]["patches"].as_array_mut().unwrap().push(patch);
        assert!(parse(&v).is_err());
        v["clips"][0]["patches"][1]["start"] = json!(6);
        v["clips"][0]["patches"][1]["end"] = json!(11);
        assert!(parse(&v).is_err());
    }
}
