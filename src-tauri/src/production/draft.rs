use super::*;
use std::collections::HashSet;

pub const HEADINGS: [(&str, &str); 9] = [
    ("genre_look", "Genre & Look"),
    ("references", "References"),
    ("costume", "Costume"),
    ("place", "Place"),
    ("scene", "Scene"),
    ("position", "Position"),
    ("light", "Light"),
    ("action_timeline", "Action"),
    ("audio_dialogue", "Audio/Dialogue"),
];
pub fn raw(s: &Value) -> Res<String> {
    if s["mode"] == "raw" {
        let key = format!("{}/{}", string(&s["platform"])?, string(&s["model"])?);
        if let Some(text) = s["originals"][key].as_str() {
            return Ok(text.into());
        }
    }
    let mut parts = Vec::new();
    for (key, heading) in HEADINGS {
        let text = string(&s["fields"][key])?;
        if !text.trim().is_empty() {
            parts.push(format!("[{heading}]\n{text}"))
        }
    }
    Ok(parts.join("\n\n"))
}
pub fn reference(db: &Connection, p: &WorkspaceProfile, rel: &str) -> Res<Value> {
    let path = asset_watcher::asset_path(db, p, rel).map_err(|_| STALE)?;
    let id:String=db.query_row("SELECT id FROM asset_index WHERE profile_id=? AND rel_path=? AND missing=0 AND kind='image'",
        params![p.id,rel],|r|r.get(0)).map_err(|_|STALE)?;
    let hash = file_hash(&path).map_err(|_| STALE)?;
    Ok(json!({"id":id,"hash":hash,"rel":rel}))
}
fn verify(db: &Connection, p: &WorkspaceProfile, r: &Value) -> Res<()> {
    let found = reference(db, p, string(&r["rel"])?)?;
    if found["id"] != r["id"] || found["hash"] != r["hash"] {
        return Err(STALE.into());
    }
    Ok(())
}
pub fn approved(db: &Connection, p: &WorkspaceProfile, s: &Value) -> Res<()> {
    for r in items(&s["refs"])? {
        if r["approved"] != true {
            return Err("참조한 원본 시트를 확인하고 승인하세요.".into());
        }
        verify(db, p, r)?;
    }
    Ok(())
}
fn identity(v: &Value) -> Res<&str> {
    let s = string(v)?;
    if uuid::Uuid::parse_str(s).is_ok_and(|u| u.to_string() == s) {
        Ok(s)
    } else {
        Err(INVALID.into())
    }
}
fn short(v: &Value, limit: usize) -> bool {
    v.as_str()
        .is_some_and(|s| s.len() <= limit && !s.contains('\0'))
}
fn label(v: &Value) -> bool {
    short(v, 512) && v.as_str().is_some_and(|s| !s.trim().is_empty())
}
fn number(v: &Value, low: f64, high: f64) -> bool {
    v.as_f64().is_some_and(|n| (low..=high).contains(&n))
}
fn vector(v: &Value, low: f64, high: f64) -> bool {
    v.as_array()
        .is_some_and(|a| a.len() == 3 && a.iter().all(|x| number(x, low, high)))
}
fn color(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 7 && s.starts_with('#') && s.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
    })
}
pub fn frames(shot: &Value) -> Res<u32> {
    let cuts = items(&shot["cuts"])?;
    let mut n = 0;
    for c in cuts {
        n += c["frames"]
            .as_u64()
            .filter(|v| (1..=1440).contains(v))
            .ok_or("한 컷의 길이는 1프레임부터 60초까지입니다.")? as u32;
    }
    if n > 14400 || n == 0 {
        return Err("한 씬은 1프레임부터 10분까지입니다.".into());
    }
    Ok(n)
}
fn cut(c: &Value) -> Res<()> {
    let a = &c["camera"];
    let l = &c["light"];
    if !label(&c["title"])
        || !["composition", "action", "edit", "sound", "dialogue"]
            .iter()
            .all(|k| short(&c[k], 65536))
        || !["from", "to", "target", "aim"]
            .iter()
            .all(|k| vector(&a[k], -100., 100.))
        || !number(&a["lens"], 8., 300.)
        || !number(&a["roll"], -180., 180.)
        || !matches!(
            string(&a["move"])?,
            "fixed" | "dolly" | "truck" | "crane" | "custom"
        )
        || !["width", "depth", "height"]
            .iter()
            .all(|k| number(&c["set"][k], 1., 60.))
        || !vector(&l["position"], -100., 100.)
        || !number(&l["intensity"], 0., 30.)
        || !color(&l["color"])
        || !short(&l["note"], 4096)
    {
        return Err("카메라·세트·조명 또는 컷 이름을 확인하세요.".into());
    }
    let mut ids = HashSet::new();
    if items(&c["actors"])?.len() > 12 || items(&c["props"])?.len() > 64 {
        return Err("한 컷은 배우 12명, 소품 64개까지 지원합니다.".into());
    }
    for actor in items(&c["actors"])? {
        if !ids.insert(identity(&actor["id"])?)
            || !label(&actor["name"])
            || !number(&actor["height"], 0.4, 3.)
            || !vector(&actor["from"], -100., 100.)
            || !vector(&actor["to"], -100., 100.)
            || !color(&actor["color"])
            || !matches!(
                string(&actor["pose"])?,
                "stand" | "walk" | "reach" | "sit" | "run"
            )
            || ![
                "yaw",
                "head",
                "leftArm",
                "rightArm",
                "leftElbow",
                "rightElbow",
                "leftKnee",
                "rightKnee",
                "lean",
            ]
            .iter()
            .all(|k| number(&actor[k], -360., 360.))
        {
            return Err("배우 이름, 위치와 관절값을 확인하세요.".into());
        }
    }
    for obj in items(&c["props"])? {
        if !ids.insert(identity(&obj["id"])?)
            || !label(&obj["name"])
            || !color(&obj["color"])
            || !number(&obj["yaw"], -360., 360.)
            || !vector(&obj["position"], -100., 100.)
            || !vector(&obj["size"], 0.01, 60.)
            || !matches!(
                string(&obj["kind"])?,
                "box" | "chair" | "table" | "wall" | "plant" | "door" | "window" | "model"
            )
            || obj["kind"] == "model" && !digest(string(&obj["model"])?)
        {
            return Err("소품 이름, 크기와 모델 정보를 확인하세요.".into());
        }
    }
    Ok(())
}
pub(super) fn is_seedance(model: &str) -> bool {
    let name = knowledge::nfc(model)
        .to_ascii_lowercase()
        .replace([' ', '-', '_', '.'], "");
    name.contains("seedance")
        || name.contains("시댄스")
        || name.contains("시드댄스")
        || name.contains("씨댄스")
        || name.contains("씨드댄스")
}
pub(super) fn is_web(s: &Value) -> bool {
    matches!(
        s["platform"].as_str(),
        Some("higgsfield" | "capcut" | "xbrush" | "gemini")
    ) || (s["platform"] == "dreamina" && s["web"] == true)
}

fn validate(body: &Value) -> Res<()> {
    timeline::validate_body(body)?;
    let blocks = items(&body["blocks"])?;
    if body["version"] != 1 || blocks.is_empty() || blocks.len() > 99 {
        return Err(INVALID.into());
    }
    let mut ids = HashSet::new();
    let mut current = false;
    let mut count = 0;
    for b in blocks {
        let scenes = items(&b["scenes"])?;
        count += scenes.len();
        if !ids.insert(identity(&b["id"])?)
            || !label(&b["title"])
            || scenes.is_empty()
            || scenes.len() > 99
            || count > 250
        {
            return Err("블록 이름과 씬 개수를 확인하세요.".into());
        }
        for s in scenes {
            current |= s["id"] == body["current"];
            if !ids.insert(identity(&s["id"])?)
                || !label(&s["title"])
                || !label(&s["model"])
                || !matches!(string(&s["aspect"])?, "16:9" | "9:16" | "1:1")
                || !matches!(
                    string(&s["platform"])?,
                    "local"
                        | "newtake"
                        | "dreamina"
                        | "higgsfield"
                        | "capcut"
                        | "xbrush"
                        | "gemini"
                )
                || !matches!(string(&s["mode"])?, "raw" | "blocks")
                || !s["originals"].as_object().is_some_and(|o| {
                    o.len() <= 128 && o.iter().all(|(k, v)| k.len() <= 550 && short(v, 1 << 20))
                })
                || (!s["scriptLine"].is_null() && !short(&s["scriptLine"], 4096))
                || !["request", "notes", "guide", "focus"]
                    .iter()
                    .all(|k| short(&s[k], 1 << 20))
                || !HEADINGS
                    .iter()
                    .all(|(k, _)| short(&s["fields"][k], 1 << 20))
                || raw(s)?.len() > 1 << 20
            {
                return Err("씬 이름, 모델과 원문 길이를 확인하세요.".into());
            }
            let branch = &s["branch"];
            if (!branch.is_null()
                && (identity(&branch["take"]).is_err()
                    || !digest(string(&branch["hash"])?)
                    || !matches!(
                        branch["kind"].as_str(),
                        Some("fresh_root" | "incremental_edit" | "upscale_promote")
                    )
                    || branch.as_object().is_none_or(|b| b.len() != 3)))
                || (!s["web"].is_null() && !s["web"].is_boolean())
            {
                return Err("원본 테이크와 실행 경로를 확인하세요.".into());
            }
            let mut refs = HashSet::new();
            if items(&s["refs"])?.len() > 24 || items(&s["cuts"])?.len() > 120 {
                return Err("씬마다 참조 24개와 컷 120개까지 지원합니다.".into());
            }
            for r in items(&s["refs"])? {
                if !refs.insert(identity(&r["id"])?)
                    || !label(&r["name"])
                    || !digest(string(&r["hash"])?)
                    || !string(&r["rel"])?.split('/').all(knowledge::valid_part)
                    || !r["approved"].is_boolean()
                    || !number(&r["crop"]["x"], 0., 100.)
                    || !number(&r["crop"]["y"], 0., 100.)
                    || !number(&r["crop"]["zoom"], 1., 8.)
                    || !matches!(
                        string(&r["role"])?,
                        "character" | "costume" | "space" | "anchor" | "prop" | "reference"
                    )
                {
                    return Err("시트의 연결과 분류를 확인하세요.".into());
                }
            }
            frames(s)?;
            for c in items(&s["cuts"])? {
                if !ids.insert(identity(&c["id"])?) {
                    return Err(INVALID.into());
                }
                cut(c)?;
            }
        }
    }
    if !current {
        return Err(INVALID.into());
    }
    Ok(())
}

// Rebuild all role, row and edge assignments from the signed draft. A valid rectangle
// layout alone cannot detect a cross-scene link or a missing reference.
pub(super) fn board_for(body: &Value) -> Res<Value> {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    let mut y = 48;
    let mut row = 0;
    for b in items(&body["blocks"])? {
        for s in items(&b["scenes"])? {
            let scene = string(&s["id"])?;
            let mut stack = Vec::new();
            for step in 1..=2 {
                let start = stack.len();
                for r in items(&s["refs"])? {
                    if (r["role"] == "character") == (step == 1) {
                        stack.push((step, Some(string(&r["id"])?)))
                    }
                }
                if stack.len() == start {
                    stack.push((step, None))
                }
            }
            let mut tile = |step: usize, top: i32, h: i32, asset: Option<&str>| {
                let id = asset.map_or_else(
                    || format!("{scene}:{step}"),
                    |a| format!("{scene}:{step}:{a}"),
                );
                let x = [0, 0, 208, 464, 688, 896][step - 1];
                let width = [160, 160, 208, 176, 160, 160][step - 1];
                nodes.push(json!({"id":id,"scene":scene,"step":step,"column":(step-1).max(1),"row":row,"x":x,"y":top,"width":width,"height":h,"ref":asset}));
                if step < 6 {
                    edges.push([id, format!("{scene}:{}", (step + 1).max(3))])
                }
            };
            let height = stack.len() as i32 * 160 - 24;
            for (i, (step, r)) in stack.into_iter().enumerate() {
                tile(step, y + 160 * i as i32, 136, r)
            }
            for step in 3..=6 {
                tile(step, y + (height - 224) / 2, 224, None)
            }
            row += 1;
            y += height + 80;
        }
    }
    Ok(json!({"nodes":nodes,"edges":edges,"width":1056,"height":y-48}))
}
fn board_check(body: &Value, board: &Value) -> Res<gate::Board> {
    if *board != board_for(body)? {
        return Err("시트와 씬에 맞는 5열 배치를 다시 계산하세요.".into());
    }
    let graph: gate::Board = serde_json::from_value(board.clone()).map_err(msg)?;
    if !gate::geometry(&graph) {
        return Err("배치 간격과 연결 수를 확인하세요.".into());
    }
    Ok(graph)
}
fn scenes(body: &Value) -> impl Iterator<Item = &Value> {
    body["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|b| b["scenes"].as_array().into_iter().flatten())
}
fn stage_stamp(shot: &Value) -> String {
    ws::sha(json!([shot["aspect"], shot["cuts"]]).to_string().as_bytes())
}
pub(super) fn output_stamp(shot: &Value) -> Res<String> {
    let cuts = items(&shot["cuts"])?
        .iter()
        .map(|c| {
            let light = &c["light"];
            json!([
                c["frames"],
                c["camera"],
                c["set"],
                c["actors"],
                c["props"],
                light["position"],
                light["intensity"],
                light["color"]
            ])
        })
        .collect::<Vec<_>>();
    Ok(ws::sha(
        json!([shot["aspect"], cuts]).to_string().as_bytes(),
    ))
}
pub fn load(db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
    let doc = storage::doc(db, project, DOC)?;
    let mut output = Vec::new();
    if !doc["value"].is_null() {
        validate(&doc["value"])?;
        for shot in scenes(&doc["value"]) {
            let key = format!("previs/{}", string(&shot["id"])?);
            let item = storage::doc(db, project, &key)?;
            if !item["value"].is_null() {
                let mut result = item["value"].clone();
                result["fresh"] = json!(result["stamp"] == output_stamp(shot)?);
                output.push(result)
            }
        }
    }
    let versions = versions::list(db, project)?;
    Ok(
        json!({"doc":if doc["rev"]==0{Value::Null}else{doc},"versions":versions,"output":output,"delivery":timeline::available(db,w,project)?}),
    )
}
pub fn save(
    db: &mut Connection,
    w: &Workspace,
    project: &str,
    rev: i64,
    body: &Value,
    board: &Value,
) -> Res<Value> {
    let tx = db.transaction().map_err(msg)?;
    let next = write(&tx, w, project, rev, body, board)?;
    tx.commit().map_err(msg)?;
    Ok(json!(next))
}

pub(super) fn write(
    tx: &Connection,
    w: &Workspace,
    project: &str,
    rev: i64,
    body: &Value,
    board: &Value,
) -> Res<i64> {
    validate(body)?;
    board_check(body, board)?;
    let prior = storage::doc(tx, project, DOC)?;
    let next = storage::cas(tx, project, DOC, body, rev)?;
    if prior["value"]["timeline"] != body["timeline"] {
        timeline::check_edit(tx, w, project, body, next)?;
    }
    for (i, b) in items(&body["blocks"])?.iter().enumerate() {
        let id = string(&b["id"])?;
        if tx.execute("INSERT INTO blocks(id,project_id,code,title,order_index,created_at) VALUES(?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET title=excluded.title WHERE blocks.project_id=excluded.project_id AND blocks.order_index=excluded.order_index",
            params![id,project,format!("B{:02}",i+1),string(&b["title"])?,i as i64,now()]).map_err(msg)?!=1{return Err(CHANGED.into())}
        for (j, s) in items(&b["scenes"])?.iter().enumerate() {
            let scene = string(&s["id"])?;
            let refs = items(&s["refs"])?;
            let old = prior["value"]["blocks"]
                .get(i)
                .and_then(|b| b["scenes"].get(j));
            for r in refs {
                let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM asset_index WHERE profile_id=? AND id=? AND kind='image')",params![w.profile.id,string(&r["id"])?],|r|r.get(0)).map_err(msg)?;
                if !exists {
                    return Err(STALE.into());
                }
                let prior_ref = old
                    .and_then(|o| o["refs"].as_array())
                    .and_then(|a| a.iter().find(|x| x["id"] == r["id"]));
                let changed = prior_ref.is_none_or(|o| {
                    o["hash"] != r["hash"]
                        || o["role"] != r["role"]
                        || o["rel"] != r["rel"]
                        || o["approved"] != true
                });
                if r["approved"] == true && changed {
                    verify(tx, &w.profile, r)?;
                    storage::audit(
                        tx,
                        project,
                        "sheet_approved",
                        string(&r["id"])?,
                        "원본 시트와 역할 확인",
                        &json!({"scene":scene,"role":r["role"],"name":r["name"]}),
                        r["hash"].as_str(),
                    )?;
                }
            }
            let by = |role: &str| {
                refs.iter()
                    .find(|r| r["role"] == role)
                    .and_then(|r| r["id"].as_str())
            };
            if tx.execute("INSERT INTO scenes(id,block_id,code,title,order_index,location_asset_id,wide_anchor_asset_id,directing_json) VALUES(?,?,?,?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET title=excluded.title,location_asset_id=excluded.location_asset_id,wide_anchor_asset_id=excluded.wide_anchor_asset_id,directing_json=excluded.directing_json
                WHERE scenes.block_id=excluded.block_id AND scenes.order_index=excluded.order_index",
                params![scene,id,format!("S{:02}",j+1),string(&s["title"])?,j as i64,by("space"),by("anchor"),json!({"aspect":s["aspect"],"cuts":s["cuts"]}).to_string()]).map_err(msg)?!=1{return Err(CHANGED.into())}
        }
    }
    let total: i64 = tx
        .query_row(
            "SELECT count(*) FROM scenes s JOIN blocks b ON b.id=s.block_id WHERE b.project_id=?",
            [project],
            |r| r.get(0),
        )
        .map_err(msg)?;
    if total != scenes(body).count() as i64 {
        return Err("저장된 씬을 누락할 수 없습니다.".into());
    }
    tx.execute("INSERT INTO canvas_boards(id,project_id,title,layout_version,graph_json,layout_verified,updated_at) VALUES(?,?,'연출 캔버스',1,?,1,?)
        ON CONFLICT(id) DO UPDATE SET graph_json=excluded.graph_json,layout_verified=1,updated_at=excluded.updated_at WHERE canvas_boards.project_id=excluded.project_id",
        params![format!("stage-{project}"),project,board.to_string(),now()]).map_err(msg)?;
    Ok(next)
}

pub struct Scene {
    pub shot: Value,
    pub code: String,
    pub id: String,
    pub stamp: String,
    pub board: gate::Board,
    pub rev: i64,
}
impl Scene {
    pub fn open(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Self> {
        active(w, project)?;
        let doc = storage::doc(db, project, DOC)?;
        if rev <= 0 || doc["rev"] != rev {
            return Err(CHANGED.into());
        }
        let body = &doc["value"];
        validate(body)?;
        let id = string(&body["current"])?.to_owned();
        let shot = scenes(body).find(|s| s["id"] == id).ok_or(INVALID)?.clone();
        let code:String=db.query_row("SELECT b.code||'-'||s.code FROM scenes s JOIN blocks b ON b.id=s.block_id WHERE b.project_id=? AND s.id=?",params![project,id],|r|r.get(0)).map_err(msg)?;
        let layout:String=db.query_row("SELECT graph_json FROM canvas_boards WHERE project_id=? AND id=? AND layout_verified=1",params![project,format!("stage-{project}")],|r|r.get(0)).map_err(msg)?;
        let board = board_check(body, &serde_json::from_str(&layout).map_err(msg)?)?;
        let stamp = stage_stamp(&shot);
        Ok(Self {
            shot,
            id,
            code,
            stamp,
            board,
            rev,
        })
    }
    pub fn check(
        &self,
        w: &Workspace,
        project: &str,
        op: Operation,
        exceptions: Vec<Exception>,
    ) -> Res<Check> {
        let s = &self.shot;
        let refs = items(&s["refs"])?;
        let mut focus = Vec::new();
        for key in ["guide", "focus"] {
            let rel = string(&s[key])?.trim();
            if !rel.is_empty() {
                focus.push(rel.to_owned())
            }
        }
        let text = raw(s)?;
        if text.trim().is_empty() {
            return Err("촬영값을 불러오거나 원문을 작성하세요.".into());
        }
        let mut cuts = Vec::new();
        let mut silence = Vec::new();
        let mut gap = 0.;
        for c in items(&s["cuts"])? {
            let seconds = c["frames"].as_f64().ok_or(INVALID)? / 24.;
            cuts.push(seconds);
            if string(&c["sound"])?.trim().is_empty() && string(&c["dialogue"])?.trim().is_empty() {
                gap += seconds
            } else if gap > 0. {
                silence.push(gap);
                gap = 0.
            }
        }
        if gap > 0. {
            silence.push(gap)
        }
        let promoted = s["branch"]["kind"] == "upscale_promote";
        if promoted && is_seedance(string(&s["model"])?) {
            return Err("이 모델은 480p 초안만 지원합니다.".into());
        }
        let local = s["platform"] == "local";
        let input = gate::Input {
            step: 4,
            text,
            model: string(&s["model"])?.to_owned(),
            genre: w.project(project)?.genre.clone(),
            platform: if local {
                "comfyui".into()
            } else {
                string(&s["platform"])?.into()
            },
            adapter: if local {
                "local_comfyui".into()
            } else if is_web(s) {
                "web_bridge".into()
            } else {
                "mcp_cli".into()
            },
            cuts,
            silence,
            board: Some(self.board.clone()),
            blocks: s["fields"].clone(),
            assets: refs
                .iter()
                .filter_map(|r| r["rel"].as_str().map(String::from))
                .collect(),
            options: json!({"aspect":s["aspect"],"resolution":if promoted {1080}else{480},"draft":!promoted,"fps":24,"segment_duration_sec":frames(s)? as f64/24.,"refs":refs,"stage":self.stamp,"lineage":s["branch"]}),
            ..Default::default()
        };
        Ok(Check {
            project: project.into(),
            document: Some(format!("{DOC}/{}/{}", self.id, self.rev)),
            input,
            focus,
            op,
            exceptions,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn draft_only_model_names() {
        for name in ["Seedance 2.5", "SEED-ANCE 2", "시댄스 2.6", "시드 댄스"] {
            assert!(super::is_seedance(name));
        }
        assert!(!super::is_seedance("일반 영상"));
    }
    #[test]
    fn same_size_replacement_invalidates_approval_even_before_a_rescan() {
        let tmp = tempfile::Builder::new()
            .prefix("studio-sheet-")
            .tempdir()
            .unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let db = storage::open(&root.join("test.sqlite")).unwrap();
        let p = ws::blank(&db, &root, "사진 확인").unwrap();
        ws::store(&db, &p).unwrap();
        let dir = p.assets_root.join("단편").join("정류장").join("공간");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("참조.png");
        // Only content identity is under test. The preview decoder is not used.
        fs::write(&path, b"fixture-A").unwrap();
        asset_watcher::sync(&db, &p).unwrap();
        let rel = knowledge::path_text(path.strip_prefix(&p.assets_root).unwrap());
        let mut r = reference(&db, &p, &rel).unwrap();
        r["approved"] = json!(true);
        let shot = json!({"refs":[r]});
        approved(&db, &p, &shot).unwrap();
        fs::write(&path, b"fixture-B").unwrap();
        assert_eq!(approved(&db, &p, &shot).unwrap_err(), STALE);
        fs::rename(&path, dir.join("이동.png")).unwrap();
        assert_eq!(approved(&db, &p, &shot).unwrap_err(), STALE);
    }
    #[test]
    fn non_visual_edits_keep_the_clip_but_invalidate_the_gate() {
        let mut shot = json!({"aspect":"16:9","cuts":[{"frames":48,"light":{"intensity":2,"note":"빛"},"dialogue":"첫 말"}]});
        let output = output_stamp(&shot).unwrap();
        let receipt = stage_stamp(&shot);
        shot["cuts"][0]["dialogue"] = json!("다음 말");
        shot["cuts"][0]["light"]["note"] = json!("변경");
        assert_eq!(output_stamp(&shot).unwrap(), output);
        assert_ne!(stage_stamp(&shot), receipt);
        shot["cuts"][0]["light"]["intensity"] = json!(3);
        assert_ne!(output_stamp(&shot).unwrap(), output);
    }
}
