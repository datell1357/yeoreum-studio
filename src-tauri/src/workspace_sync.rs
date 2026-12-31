use crate::{
    knowledge::{
        self, ensure_safe, nfc, path_text, resolve, root_dir, valid_part, DENIED, MAX_FILE,
    },
    storage::{self, msg, now, uid, Res},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use walkdir::WalkDir;

pub const SLOTS: [&str; 6] = [
    "01_기획",
    "02_프롬프트",
    "03_테이크",
    "04_편집",
    "05_검수",
    "06_최종",
];
pub const STATUS: &str = "상태.md";
const SERIES: &str = "00_시리즈기획";
const CONFLICT: &str = "외부 변경이 있습니다. 두 문서를 비교하세요.";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WorkspaceProfile {
    pub id: String,
    pub name: String,
    pub wiki_root: PathBuf,
    pub wiki_mode: String,
    pub assets_root: PathBuf,
    pub asset_server_url: Option<String>,
    pub works_root: PathBuf,
    pub work_layout_preset: String,
    pub backup_dir: Option<PathBuf>,
    pub active_rule_packs: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub prefs: Preferences,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Preferences {
    pub project: Option<String>,
    pub document: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub bins: BTreeMap<String, PathBuf>,
    #[serde(default)]
    pub whisper_model: Option<PathBuf>,
    #[serde(default)]
    pub disabled_rules: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Setup {
    pub name: String,
    pub wiki_root: PathBuf,
    pub assets_root: PathBuf,
    pub works_root: PathBuf,
    pub starter: bool,
    pub asset_server_url: Option<String>,
    pub work_layout_preset: Option<String>,
}
pub fn by_id(db: &Connection, id: Option<&str>) -> Res<Option<WorkspaceProfile>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT config_json FROM profiles WHERE (id=?1 OR (?1 IS NULL AND is_active=1))",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(msg)?;
    raw.map(|s| serde_json::from_str(&s).map_err(msg))
        .transpose()
}
pub fn profiles(db: &Connection) -> Res<Vec<Value>> {
    let mut q = db
        .prepare("SELECT id,name,is_active FROM profiles ORDER BY is_active DESC,updated_at DESC")
        .map_err(msg)?;
    let rows=q.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"active":r.get::<_,bool>(2)?}))).map_err(msg)?;
    rows.collect::<Result<_, _>>().map_err(msg)
}
pub fn store(db: &Connection, p: &WorkspaceProfile) -> Res<()> {
    let body = serde_json::to_string(p).map_err(msg)?;
    let tx = db.unchecked_transaction().map_err(msg)?;
    tx.execute(
        "UPDATE profiles SET is_active=0 WHERE is_active=1 AND id<>?",
        [&p.id],
    )
    .map_err(msg)?;
    tx.execute("INSERT INTO profiles VALUES(?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,config_json=excluded.config_json,is_active=1,updated_at=excluded.updated_at",
        params![p.id,p.name,body,p.created_at,p.updated_at]).map_err(msg)?;
    tx.commit().map_err(msg)
}
pub fn check_roots(p: &WorkspaceProfile) -> Res<()> {
    let roots = [&p.wiki_root, &p.assets_root, &p.works_root];
    for (i, path) in roots.iter().enumerate() {
        let real = root_dir(path)?;
        if path_text(path) != path_text(&real)
            || roots
                .iter()
                .enumerate()
                .any(|(j, other)| i != j && real.starts_with(other))
        {
            return Err("작품, 위키, 에셋 폴더는 서로 겹치지 않게 선택하세요.".into());
        }
    }
    Ok(())
}
const VIEWER: &str = "http://127.0.0.1:4870";

pub fn open_viewer(profile: &WorkspaceProfile) -> Res<()> {
    use std::net::{SocketAddr, TcpStream};
    if profile.asset_server_url.as_deref() != Some(VIEWER) {
        return Err("이 작업 공간은 로컬 에셋 뷰어를 사용하지 않습니다.".into());
    }
    let address = SocketAddr::from(([127, 0, 0, 1], 4870));
    TcpStream::connect_timeout(&address, std::time::Duration::from_millis(450))
        .map_err(|_| "로컬 에셋 뷰어를 먼저 실행하세요.")?;
    let opened = std::process::Command::new("/usr/bin/open")
        .arg(VIEWER)
        .output();
    if !opened.is_ok_and(|o| o.status.success()) {
        return Err("로컬 에셋 뷰어를 열 수 없습니다.".into());
    }
    Ok(())
}

pub fn make_profile(db: &Connection, input: Setup) -> Res<WorkspaceProfile> {
    let name = nfc(input.name.trim());
    if !valid_part(&name) || name.chars().count() > 48 {
        return Err("작업 공간 이름을 48자 이내로 입력하세요.".into());
    }
    let preset = input
        .work_layout_preset
        .unwrap_or_else(|| "six_slot_v1".into());
    if !matches!(preset.as_str(), "six_slot_v1" | "flat_custom") {
        return Err("지원하지 않는 폴더 구조입니다.".into());
    }
    if input
        .asset_server_url
        .as_deref()
        .is_some_and(|u| u != VIEWER)
    {
        return Err("로컬 에셋 뷰어 주소를 확인하세요.".into());
    }
    let mut profile = WorkspaceProfile {
        id: uid(),
        name,
        wiki_root: root_dir(&input.wiki_root)?,
        wiki_mode: if input.starter {
            "managed_starter"
        } else {
            "linked_external"
        }
        .into(),
        assets_root: root_dir(&input.assets_root)?,
        works_root: root_dir(&input.works_root)?,
        asset_server_url: input.asset_server_url,
        work_layout_preset: preset,
        backup_dir: None,
        active_rule_packs: vec![],
        created_at: now(),
        updated_at: now(),
        prefs: Preferences::default(),
    };
    check_roots(&profile)?;
    for item in profiles(db)? {
        let p = by_id(db, item["id"].as_str())?.ok_or("작업 공간을 다시 선택하세요.")?;
        if let Some(dir) = &p.backup_dir {
            if [
                &profile.wiki_root,
                &profile.assets_root,
                &profile.works_root,
            ]
            .iter()
            .any(|r| dir.starts_with(r) || r.starts_with(dir))
            {
                return Err("백업 폴더와 겹치지 않는 작업 공간을 선택하세요.".into());
            }
        }
        if p.name == profile.name {
            return Err("같은 이름의 작업 공간이 있습니다.".into());
        }
        if p.works_root.starts_with(&profile.works_root)
            || profile.works_root.starts_with(&p.works_root)
        {
            return Err("이미 연결된 작품 폴더입니다. 기존 작업 공간으로 전환하세요.".into());
        }
    }
    if input.starter {
        crate::wiki_engine::starter(&profile.wiki_root)?;
    }
    profile.active_rule_packs = crate::rule_gate::load(&profile.wiki_root)?
        .iter()
        .filter(|p| p.enabled)
        .map(|p| p.pack_id.clone())
        .collect();
    Ok(profile)
}
pub fn blank(db: &Connection, parent: &Path, name: &str) -> Res<WorkspaceProfile> {
    let parent = root_dir(parent)?;
    if !valid_part(name) || name.trim().is_empty() || name.chars().count() > 48 {
        return Err("작업 공간 이름을 확인하세요.".into());
    }
    let base = resolve(&parent, name)?;
    if profiles(db)?.iter().any(|p| p["name"] == name) {
        return Err("같은 이름의 작업 공간이 있습니다.".into());
    }
    fs::create_dir(&base).map_err(|_| "같은 이름의 폴더가 있거나 쓸 수 없습니다.")?;
    for child in ["작품", "위키", "에셋"] {
        fs::create_dir(base.join(child)).map_err(msg)?;
    }
    make_profile(
        db,
        Setup {
            name: name.into(),
            wiki_root: base.join("위키"),
            assets_root: base.join("에셋"),
            works_root: base.join("작품"),
            starter: true,
            asset_server_url: None,
            work_layout_preset: None,
        },
    )
}
pub fn sha(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FileDoc {
    pub rel: String,
    pub text: String,
    pub hash: String,
    pub mtime: i64,
    pub readonly: bool,
}
pub fn readonly(rel: &str) -> bool {
    let lower = rel.to_lowercase();
    lower.starts_with("raw/guides/")
        || lower.ends_with("/사용자_페르소나.md")
        || lower == "사용자_페르소나.md"
        || lower.starts_with("raw/feedback/")
}
fn text_path(root: &Path, rel: &str, wiki: bool) -> Res<PathBuf> {
    let rel = nfc(rel);
    let lower = rel.to_lowercase();
    if wiki {
        if !(lower.ends_with(".md")
            || (lower.starts_with("rules/")
                && lower.ends_with(".yaml")
                && rel.matches('/').count() == 1))
        {
            return Err(DENIED.into());
        }
    } else if rel != STATUS
        && !(rel.starts_with("01_기획/") && (lower.ends_with(".md") || lower.ends_with(".txt")))
    {
        return Err(DENIED.into());
    }
    resolve(root, &rel)
}
pub fn read_doc(root: &Path, rel: &str, wiki: bool) -> Res<FileDoc> {
    let path = text_path(root, rel, wiki)?;
    let raw = knowledge::read(&path)?;
    let mtime = storage::millis(path.metadata().and_then(|m| m.modified()).map_err(msg)?);
    let text = knowledge::safe_lines(&raw);
    let protected = text != raw || (wiki && readonly(&nfc(rel)));
    Ok(FileDoc {
        rel: nfc(rel),
        text,
        hash: sha(raw.as_bytes()),
        mtime,
        readonly: protected,
    })
}
pub fn write_atomic(path: &Path, body: &str, expected: Option<&str>) -> Res<String> {
    if body.len() as u64 > MAX_FILE {
        return Err("문서 크기 제한은 8MB입니다.".into());
    }
    ensure_safe(body)?;
    let parent = path.parent().ok_or(DENIED)?;
    let mut tmp = tempfile::Builder::new()
        .prefix(".tmp.")
        .tempfile_in(parent)
        .map_err(msg)?;
    tmp.write_all(body.as_bytes()).map_err(msg)?;
    if let Some(hash) = expected {
        let raw = knowledge::read(path).map_err(|_| CONFLICT)?;
        ensure_safe(&raw)?;
        if sha(raw.as_bytes()) != hash {
            return Err(CONFLICT.into());
        }
        tmp.as_file()
            .set_permissions(path.metadata().map_err(msg)?.permissions())
            .map_err(msg)?;
    }
    tmp.as_file().sync_all().map_err(msg)?;
    if expected.is_some() {
        tmp.persist(path)
            .map_err(|_| "문서를 교체할 수 없습니다.")?;
    } else {
        tmp.persist_noclobber(path)
            .map_err(|_| "같은 이름의 파일이 있습니다.")?;
    }
    fs::File::open(parent)
        .and_then(|f| f.sync_all())
        .map_err(msg)?;
    Ok(sha(body.as_bytes()))
}
#[derive(Default)]
pub struct RecentWrites(HashMap<String, (Instant, String)>);
impl RecentWrites {
    pub fn mark(&mut self, path: &Path, hash: String) {
        self.0
            .retain(|_, (at, _)| at.elapsed() < Duration::from_secs(2));
        self.0.insert(path_text(path), (Instant::now(), hash));
    }
    pub fn is_self(&self, path: &Path) -> bool {
        self.0.get(&path_text(path)).is_some_and(|(at, hash)| {
            at.elapsed() < Duration::from_secs(2)
                && knowledge::read(path).is_ok_and(|v| sha(v.as_bytes()) == *hash)
        })
    }
}
#[derive(Copy, Clone)]
pub struct Save<'a> {
    pub project: Option<&'a str>,
    pub rel: &'a str,
    pub text: &'a str,
    pub expected: Option<&'a str>,
}
pub fn save(
    db: &Connection,
    p: &WorkspaceProfile,
    writes: &mut RecentWrites,
    doc: Save,
) -> Res<FileDoc> {
    let wiki = doc.project.is_none();
    let root = if let Some(id) = doc.project {
        project_root(db, p, id)?
    } else {
        p.wiki_root.clone()
    };
    let rel = nfc(doc.rel);
    if wiki
        && rel.starts_with("rules/")
        && rel.ends_with(".yaml")
        && rel.matches('/').count() == 1
        && doc.expected.is_none()
    {
        let dir = resolve(&root, "rules")?;
        if !dir.exists() {
            crate::rule_gate::validate_edit(&root, &rel, doc.text)?;
            fs::create_dir(dir).map_err(msg)?;
        }
    }
    let path = text_path(&root, &rel, wiki)?;
    if wiki {
        if readonly(&rel) {
            return Err("보호된 위키 원문은 변경할 수 없습니다.".into());
        }
        if rel.to_lowercase().starts_with("persona/")
            && rel.to_lowercase().ends_with("내_스타일_나침반.md")
            && doc.text.lines().count() > 60
        {
            return Err("스타일 나침반은 60줄까지 저장할 수 있습니다.".into());
        }
        if rel.to_lowercase().ends_with(".yaml") {
            crate::rule_gate::validate_edit(&root, &rel, doc.text)?;
        }
    }
    let hash = sha(doc.text.as_bytes());
    let tx = db.unchecked_transaction().map_err(msg)?;
    if let Some(id) = doc.project {
        storage::audit(
            &tx,
            id,
            "script_saved",
            &rel,
            "기획 문서 저장",
            &json!({"previous":doc.expected}),
            Some(&hash),
        )?;
        if rel == STATUS {
            tx.execute(
                "UPDATE projects SET status_md_hash=?,one_line_summary=?,updated_at=? WHERE id=?",
                params![hash, summary(doc.text), now(), id],
            )
            .map_err(msg)?;
        }
    }
    write_atomic(&path, doc.text, doc.expected)?;
    tx.commit().map_err(msg)?;
    writes.mark(&path, hash);
    read_doc(&root, &rel, wiki)
}
pub fn project_root(db: &Connection, p: &WorkspaceProfile, id: &str) -> Res<PathBuf> {
    let dir: String = db
        .query_row(
            "SELECT work_dir FROM projects WHERE id=? AND profile_id=?",
            params![id, p.id],
            |r| r.get(0),
        )
        .map_err(|_| "연결된 작품을 찾을 수 없습니다.")?;
    let rel = Path::new(&dir)
        .strip_prefix(path_text(&p.works_root))
        .map_err(|_| DENIED)?;
    let root = if rel.as_os_str().is_empty() {
        p.works_root.clone()
    } else {
        resolve(&p.works_root, &path_text(rel))?
    };
    if !root.is_dir() {
        return Err("작품 폴더를 확인하세요.".into());
    }
    root_dir(&root)
}
fn summary(body: &str) -> String {
    // Prefer the author's own description. A maintenance date rarely identifies a film.
    fn priority(label: &str) -> Option<u8> {
        let clean = label.trim().replace(' ', "");
        let kinds: &[&[&str]] = &[
            &[
                "한줄소개",
                "한줄설명",
                "로그라인",
                "시놉시스",
                "줄거리",
                "이야기",
                "작품개요",
                "한줄요약",
            ],
            &[
                "개요",
                "콘셉트",
                "컨셉",
                "제안콘셉트",
                "기획의도",
                "목표",
                "요약",
            ],
            &[
                "현재단계",
                "진행단계",
                "현재상태",
                "진행상황",
                "지금",
                "단계",
                "사용자방향",
            ],
        ];
        kinds
            .iter()
            .position(|group| group.iter().any(|k| clean.starts_with(k)))
            .map(|i| i as u8)
    }
    let mut section = None;
    let mut best = String::new();
    let mut rank = 10;
    let mut fenced = false;
    for line in body.lines().take(320) {
        let raw = line.trim();
        if raw.starts_with("\u{0060}\u{0060}\u{0060}") || raw.starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced || raw.starts_with(['|', '[', '>']) || raw.starts_with("---") {
            continue;
        }
        let line = raw
            .trim_start_matches(['#', '-', '*', ' '])
            .replace("**", "")
            .replace(['\u{2014}', '\u{0060}'], "");
        if raw.starts_with('#') {
            section = priority(&line);
            continue;
        }
        let mut score = section.unwrap_or(7);
        let mut text = line.trim();
        if let Some((name, value)) = text.split_once([':', '：']) {
            if let Some(n) = priority(name) {
                score = n;
                text = value.trim()
            }
        }
        if [
            "갱신",
            "최종 갱신",
            "최근 갱신",
            "마지막 갱신",
            "마감",
            "작성일",
            "수정일",
            "최종 수정",
            "업데이트",
            "20",
        ]
        .iter()
        .any(|s| text.starts_with(s))
        {
            let Some((_, rest)) = text.split_once(" · ").or_else(|| text.split_once(" / ")) else {
                continue;
            };
            text = rest.trim();
            score = 6;
        }
        if text.is_empty()
            || text.contains("경로")
            || text.contains("://")
            || text.contains("~/")
            || text.contains("](")
            || text.starts_with('/')
        {
            continue;
        }
        if score == 7 && text.chars().count() < 6 {
            continue;
        }
        if score < rank {
            best = text.chars().take(140).collect();
            rank = score;
            if rank == 0 {
                break;
            }
        }
    }
    best
}
pub fn label(s: &str) -> String {
    let s = nfc(s);
    s.split_once('_')
        .filter(|(prefix, _)| prefix.len() == 2 && prefix.bytes().all(|x| x.is_ascii_digit()))
        .map_or(s.as_str(), |(_, name)| name)
        .replace('_', " ")
}
pub fn key(s: &str) -> String {
    label(s)
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}
pub fn files(root: &Path, depth: usize) -> impl Iterator<Item = walkdir::DirEntry> {
    WalkDir::new(root)
        .min_depth(1)
        .max_depth(depth)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            !e.file_type().is_symlink() && valid_part(&e.file_name().to_string_lossy())
        })
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file())
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Cover {
    pub source: String,
    pub rel: String,
}
#[derive(Clone, Serialize, Debug)]
pub struct Project {
    pub id: String,
    pub title: String,
    pub genre: String,
    pub series_group: Option<String>,
    pub episode_code: Option<String>,
    pub relative: String,
    pub summary: String,
    pub updated_at: i64,
    pub covers: Vec<Cover>,
    pub final_video: Option<String>,
    pub final_count: usize,
    pub final_mtime: i64,
    pub card_count: usize,
    pub asset_count: usize,
    pub slots: [usize; 6],
    pub documents: Vec<String>,
}
fn find_roots(dir: &Path, root: &Path, depth: u8, paths: &mut Vec<PathBuf>) {
    if depth > 6 || dir.is_symlink() {
        return;
    }
    let status = dir.join(STATUS);
    if status.is_file() && !status.is_symlink() {
        paths.push(dir.to_owned());
        return;
    }
    if let Ok(items) = fs::read_dir(dir) {
        for entry in items.flatten() {
            let name = nfc(&entry.file_name().to_string_lossy());
            if !valid_part(&name)
                || name.starts_with('_')
                || name == SERIES
                || (dir != root && SLOTS.contains(&name.as_str()))
            {
                continue;
            }
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                find_roots(&entry.path(), root, depth + 1, paths)
            }
        }
    }
}
pub fn scan_projects(db: &Connection, p: &WorkspaceProfile) -> Res<Vec<Project>> {
    check_roots(p)?;
    let tx = db.unchecked_transaction().map_err(msg)?;
    let mut directories = vec![];
    find_roots(&p.works_root, &p.works_root, 0, &mut directories);
    let assets = crate::asset_watcher::by_work(db, &p.id)?;
    let mut projects = Vec::new();
    for dir in directories {
        let Ok(doc) = read_doc(&dir, STATUS, false) else {
            continue;
        };
        let relative = path_text(dir.strip_prefix(&p.works_root).map_err(|_| DENIED)?);
        let path = path_text(&dir);
        let parent = dir.parent().ok_or(DENIED)?;
        let series = parent.join(SERIES).is_dir();
        let leaf = |path: &Path| nfc(&path.file_name().unwrap_or_default().to_string_lossy());
        let episode = series.then(|| leaf(&dir));
        let group = series.then(|| label(&leaf(parent)));
        let title = group.clone().unwrap_or_else(|| label(&leaf(&dir)));
        let genre = if relative.matches('/').count() > usize::from(series) {
            label(relative.split('/').next().unwrap_or_default())
        } else {
            "미분류".into()
        };
        let mut docs = vec![STATUS.to_string()];
        let mut slots = [0usize; 6];
        let mut local = vec![];
        let mut updated = doc.mtime;
        for (i, slot) in SLOTS.iter().enumerate() {
            let sub = dir.join(slot);
            if sub.is_symlink() || !sub.is_dir() {
                continue;
            }
            for f in files(&sub, 10) {
                slots[i] += 1;
                let rel = path_text(f.path().strip_prefix(&dir).map_err(|_| DENIED)?);
                if i == 0 && text_path(&dir, &rel, false).is_ok() {
                    if let Ok(date) = f.path().metadata().and_then(|m| m.modified()) {
                        updated = updated.max(storage::millis(date));
                    }
                    docs.push(rel.clone())
                }
                if let Some(media @ ("image" | "video")) = crate::asset_watcher::kind(&rel) {
                    if let Ok(meta) = f.metadata() {
                        if meta.len() == 0 || !knowledge::regular_original(&meta) {
                            continue;
                        }
                        let quality = if media == "video" {
                            [3, 5, 1, 1, 5, 0]
                        } else {
                            [2, 5, 2, 3, 6, 2]
                        };
                        let stamp = meta.modified().map(storage::millis).unwrap_or_default();
                        local.push((quality[i], std::cmp::Reverse(stamp), rel))
                    }
                }
            }
        }
        local.sort();
        // The final belongs to this episode. A previs in 03 is not a final.
        let mut finals = local.iter().filter(|(_, _, path)| {
            path.split('/').next() == Some(SLOTS[5])
                && crate::asset_watcher::kind(path) == Some("video")
        });
        let last_final = finals.next();
        let final_count = usize::from(last_final.is_some()) + finals.count();
        let final_video = last_final.map(|(_, _, path)| path.clone());
        let final_mtime = last_final.map_or(0, |(_, stamp, _)| stamp.0);
        docs[1..].sort();
        let linked = assets.get(&key(&title));
        let mut covers = linked
            .into_iter()
            .flat_map(|a| {
                a.images.iter().take(4).map(|s| Cover {
                    source: "asset".into(),
                    rel: s.clone(),
                })
            })
            .collect::<Vec<_>>();
        let mut seen = std::collections::HashSet::new();
        for (_, _, rel) in &local {
            if covers.len() >= 4 {
                break;
            }
            let dir = rel.rsplit_once('/').map(|a| a.0).unwrap_or("");
            if seen.insert(dir) {
                covers.push(Cover {
                    source: "work".into(),
                    rel: rel.clone(),
                })
            }
        }
        for (_, _, rel) in local {
            if covers.len() >= 4 {
                break;
            }
            if !covers.iter().any(|c| c.rel == rel) {
                covers.push(Cover {
                    source: "work".into(),
                    rel,
                })
            }
        }
        let summary = summary(&doc.text);
        let id:String=tx.query_row("INSERT INTO projects(id,profile_id,title,genre,series_group,episode_code,work_dir,status_md_hash,cover_thumbs_json,one_line_summary,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(work_dir) DO UPDATE SET title=excluded.title,genre=excluded.genre,series_group=excluded.series_group,episode_code=excluded.episode_code,status_md_hash=excluded.status_md_hash,cover_thumbs_json=excluded.cover_thumbs_json,one_line_summary=excluded.one_line_summary,updated_at=excluded.updated_at WHERE projects.profile_id=excluded.profile_id RETURNING id",
        params![uid(),p.id,title,genre,group,episode,path,doc.hash,serde_json::to_string(&covers).map_err(msg)?,summary,now(),updated],|r|r.get(0)).map_err(msg)?;
        projects.push(Project {
            id,
            title,
            genre,
            series_group: group,
            episode_code: episode,
            relative,
            summary,
            updated_at: updated,
            covers,
            final_video,
            final_count,
            final_mtime,
            card_count: docs.len() - 1,
            asset_count: linked.map_or(0, |a| a.total),
            slots,
            documents: docs,
        });
    }
    tx.commit().map_err(msg)?;
    projects.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.relative.cmp(&b.relative))
    });
    Ok(projects)
}
pub fn categories(p: &WorkspaceProfile) -> Vec<String> {
    let mut v = vec![];
    if let Ok(entries) = fs::read_dir(&p.works_root) {
        for e in entries.flatten() {
            let name = nfc(&e.file_name().to_string_lossy());
            if e.file_type().is_ok_and(|t| t.is_dir())
                && valid_part(&name)
                && !name.starts_with('_')
                && !e.path().join(STATUS).exists()
                && !e.path().join(SERIES).exists()
                && !SLOTS.contains(&name.as_str())
            {
                v.push(name)
            }
        }
    }
    v.sort();
    v
}
#[derive(Deserialize)]
pub struct NewWork {
    pub title: String,
    pub summary: String,
    pub area: String,
    pub series: bool,
    pub parent: Option<String>,
}
fn numbered(dir: &Path, suffix: &str) -> Res<String> {
    let max = fs::read_dir(dir)
        .map_err(msg)?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|f| f.is_dir()))
        .filter_map(|e| {
            let n = nfc(&e.file_name().to_string_lossy());
            n.get(..2).and_then(|s| s.parse::<u32>().ok())
        })
        .max()
        .unwrap_or_default();
    if max >= 99 {
        return Err("두 자리 폴더 번호를 모두 사용했습니다.".into());
    }
    Ok(format!("{:02}{suffix}", max + 1))
}
pub fn create_project(
    db: &Connection,
    p: &WorkspaceProfile,
    input: &NewWork,
) -> Res<(String, Vec<Project>)> {
    check_roots(p)?;
    let title = nfc(input.title.trim());
    if !valid_part(&title)
        || title.chars().count() > 80
        || title.starts_with('_')
        || input.summary.chars().count() > 240
        || input.summary.contains(['\r', '\n'])
    {
        return Err("작품명과 한 줄 소개를 확인하세요.".into());
    }
    ensure_safe(&input.summary)?;
    let area = if input.area.is_empty() {
        p.works_root.clone()
    } else {
        if !categories(p).contains(&input.area) {
            return Err("작품 분류를 다시 선택하세요.".into());
        }
        resolve(&p.works_root, &input.area)?
    };
    if area.join(STATUS).exists() {
        return Err("작품 하나가 아닌 상위 폴더를 연결하세요.".into());
    }
    let base = if let Some(id) = &input.parent {
        let old = project_root(db, p, id)?;
        let parent = old.parent().ok_or(DENIED)?;
        if !parent.starts_with(&p.works_root) || !parent.join(SERIES).is_dir() {
            return Err("시리즈를 확인하세요.".into());
        }
        resolve(parent, &numbered(parent, "화")?)?
    } else {
        resolve(
            &area,
            &numbered(&area, &format!("_{}", title.replace(' ', "_")))?,
        )?
    };
    let parent = base.parent().ok_or(DENIED)?;
    let tmp = tempfile::Builder::new()
        .prefix(".tmp.")
        .tempdir_in(parent)
        .map_err(msg)?;
    let first = input.series && input.parent.is_none();
    let stage = if first {
        fs::create_dir(tmp.path().join(SERIES)).map_err(msg)?;
        let first = tmp.path().join("01화");
        fs::create_dir(&first).map_err(msg)?;
        first
    } else {
        tmp.path().to_owned()
    };
    for slot in SLOTS {
        fs::create_dir(stage.join(slot)).map_err(msg)?;
    }
    let body = format!(
        "# {title}\n\n- 한 줄 소개: {}\n- 진행 단계: 기획\n\n## 제작 메모\n\n",
        input.summary.trim()
    );
    let hash = write_atomic(&stage.join(STATUS), &body, None)?;
    // The destination must still be unused when the finished directory becomes visible.
    use std::os::unix::ffi::OsStrExt;
    let from = std::ffi::CString::new(tmp.path().as_os_str().as_bytes()).map_err(msg)?;
    let to = std::ffi::CString::new(base.as_os_str().as_bytes()).map_err(msg)?;
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } != 0 {
        return Err("작품 폴더를 만들 수 없습니다. 이름을 확인하세요.".into());
    }
    let dir = if first { base.join("01화") } else { base };
    let projects = scan_projects(db, p)?;
    let id = projects
        .iter()
        .find(|v| path_text(&p.works_root.join(&v.relative)) == path_text(&dir))
        .ok_or("새 작품을 다시 불러오세요.")?
        .id
        .clone();
    storage::audit(
        db,
        &id,
        "project_created",
        STATUS,
        "작품 기획 시작",
        &json!({"slots":6}),
        Some(&hash),
    )?;
    Ok((id, projects))
}
pub fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn descriptions_prefer_content_over_dates() {
        for (body, expected) in [
            (
                "# 작품\n갱신일: 2026-12-01\n- 현재 단계: 초안 완성\n",
                "초안 완성",
            ),
            (
                "# 제목\n**마감**: 추후\n## 이야기\n두 사람이 길을 묻는다.\n",
                "두 사람이 길을 묻는다.",
            ),
            (
                "- 현재 단계: 편집\n- 한 줄 소개: 여름밤의 작은 소리",
                "여름밤의 작은 소리",
            ),
            ("갱신: 2026-12-01 · 비교 완료", "비교 완료"),
            ("갱신일: 2026-12-01\n[원본](원본.png)", ""),
        ] {
            assert_eq!(summary(body), expected)
        }
    }
}
