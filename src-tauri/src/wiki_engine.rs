use crate::{
    knowledge::{self, ensure_safe, nfc, path_text, resolve, safe_lines},
    storage::{msg, Res},
    workspace_sync::{files, write_atomic},
};
use regex::Regex;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};

pub fn starter(root: &Path) -> Res<()> {
    if fs::read_dir(root).map_err(msg)?.next().is_some() {
        return Err("스타터 위키는 빈 폴더에서만 만들 수 있습니다.".into());
    }
    for dir in [
        "persona",
        "playbooks",
        "guides",
        "entities",
        "entities/캐릭터",
        "projects",
        "rules",
        "raw",
        "raw/feedback",
    ] {
        fs::create_dir(resolve(root, dir)?).map_err(msg)?;
    }
    for (path,text) in [
        ("persona/내_스타일_나침반.md","# 내 스타일 나침반\n\n작품마다 지킬 말투와 연출 원칙을 60줄 이내로 적습니다.\n\n## 표현\n\n## 피할 표현\n"),
        ("persona/승격_후보함.md","# 승격 후보함\n\n반복해서 나온 교훈 중 앞으로도 지킬 항목을 검토합니다.\n"),
        ("playbooks/제작_핵심_규칙.md","---\ntitle: 제작 핵심 규칙\npriority: core\naliases: [촬영 원칙, 영상 제작]\n---\n# 제작 핵심 규칙\n\n확정한 테이크는 덮어쓰지 않습니다.\n\n## 기획\n대본에 등장하는 인물과 장소를 먼저 정합니다. [[캐릭터_바이블]]에 인물별 특징을 적습니다.\n\n## 참조 자료\n원본 시트를 에셋 폴더에서 연결합니다. 중복 복사를 금지합니다.\n\n## 제작 전 확인\n[[모델_가이드_안내]]에서 사용할 모델의 공식 문서와 버전을 확인합니다.\n"),
        ("guides/ComfyUI_공식_경로와_사용법.md","# ComfyUI 로컬 작업\n\n공식 서버 문서 https://docs.comfy.org/development/comfyui-server/comms_routes\n\n## 작업 전\n로컬 서버의 대기열과 object_info에서 설치한 노드와 체크포인트를 확인합니다. 같은 모델 이름도 설치본에 따라 지원 범위가 다릅니다.\n\n## 결과 확인\nprompt에 접수한 작업의 ID로 history에서 완료 여부를 확인합니다. view에서 결과를 수령하고 원본과 구분해 보관합니다. 서버의 다른 작업은 중지하지 않습니다.\n"),
        ("guides/모델_가이드_안내.md","# 모델 가이드 등록\n\n사용할 모델의 공식 가이드를 이 폴더에 마크다운 문서로 보관하세요. 모델명, 버전, 원문 출처를 적습니다.\n\n## 적용 전 확인\n지원하는 참조 유형, 길이, 해상도와 제한 사항을 확인하세요.\n"),
        ("entities/캐릭터/캐릭터_바이블.md","# 캐릭터 바이블\n\n[[제작_핵심_규칙]]을 참고해 등장인물의 이름과 기준 시트를 기록합니다.\n\n## 얼굴과 의상\n\n## 말투와 행동\n\n## 회차별 변화\n"),
        ("rules/starter_rules.yaml",include_str!("../starter_rules.yaml")),
    ]{write_atomic(&resolve(root,path)?,text,None)?;}
    Ok(())
}

fn stem(word: &str) -> &str {
    if word.chars().count() < 3
        || matches!(
            word,
            "해상도"
                | "완성도"
                | "스튜디오"
                | "자료화면"
                | "구도"
                | "시나리오"
                | "가이드"
                | "콘티"
                | "캐릭터"
                | "타임라인"
                | "연기자"
                | "감독"
        )
    {
        return word;
    }
    for suffix in [
        "으로부터",
        "에서부터",
        "에게서는",
        "에게서",
        "으로는",
        "에서는",
        "입니다",
        "합니다",
        "이라고",
        "에서도",
        "까지는",
        "에게",
        "한테",
        "으로",
        "에서",
        "에는",
        "이나",
        "하고",
        "부터",
        "까지",
        "처럼",
        "보다",
        "하는",
        "한다",
        "으며",
        "하기",
        "대로",
        "와",
        "과",
        "의",
        "이",
        "가",
        "은",
        "는",
        "을",
        "를",
        "도",
        "만",
        "에",
        "로",
    ] {
        if let Some(s) = word.strip_suffix(suffix) {
            if s.chars().count() >= 2 {
                return s;
            }
        }
    }
    word
}
pub fn tokens(text: &str) -> Vec<String> {
    static PIECES: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"[가-힣]+|[a-z0-9]+(?:\.[a-z0-9]+)*|[\p{Han}\p{Hiragana}\p{Katakana}]+")
            .unwrap()
    });
    let input = nfc(text).to_lowercase();
    let mut result = Vec::new();
    for m in PIECES.find_iter(&input) {
        let word = m.as_str();
        if matches!(
            word,
            "로" | "를"
                | "은"
                | "는"
                | "에"
                | "을"
                | "이"
                | "가"
                | "의"
                | "와"
                | "과"
                | "으로"
                | "에서"
                | "도"
        ) {
            continue;
        }
        let stemmed = stem(word);
        result.push(stemmed.into());
        if stemmed != word {
            result.push(word.into())
        }
    }
    result
}
fn marked(s: &str) -> bool {
    [
        "폐기",
        "금지",
        "절대",
        "중단",
        "대체",
        "정정",
        "고정",
        "차단",
        "불가",
        "반드시",
        "무조건",
    ]
    .iter()
    .any(|w| s.contains(w))
}
fn plain(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace(['*', '\u{0060}'], "")
}
fn clip(s: &str, limit: usize) -> &str {
    let mut end = s.len().min(limit);
    while !s.is_char_boundary(end) {
        end -= 1
    }
    &s[..end]
}
fn short(s: &str, n: usize) -> String {
    plain(s).chars().take(n).collect()
}
#[derive(Default, Clone, Serialize, Debug)]
pub struct Meta {
    pub title: String,
    pub aliases: Vec<String>,
    pub category: String,
    pub priority: String,
    pub updated: String,
    pub summary: String,
    pub paths: Vec<String>,
    pub sources: Vec<String>,
    pub tags: Vec<String>,
}
#[derive(Clone, Debug)]
struct Section {
    heading: String,
    line: usize,
    body: String,
    flags: Vec<(usize, String)>,
}
#[derive(Clone, Debug)]
struct Node {
    meta: Meta,
    sections: Vec<Section>,
    links: Vec<String>,
    raw: bool,
}
fn filename(rel: &str) -> String {
    Path::new(rel)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
}
fn parse(rel: &str, raw: &str) -> Node {
    static LINK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\[\[([^\[\]#|\n]+)(?:[|#][^\]\n]*)?\]\]").unwrap());
    let text = nfc(&safe_lines(raw));
    let text = text.trim_start_matches('\u{feff}');
    let lines: Vec<_> = text.lines().collect();
    let (front, start) = if lines.first() == Some(&"---") {
        let end = lines
            .iter()
            .enumerate()
            .skip(1)
            .take(250)
            .find(|(_, s)| s.trim() == "---")
            .map(|(i, _)| i);
        end.map(|n| {
            (
                serde_yaml::from_str::<serde_yaml::Value>(&lines[1..n].join("\n"))
                    .unwrap_or_default(),
                n + 1,
            )
        })
        .unwrap_or_default()
    } else {
        (serde_yaml::Value::Null, 0)
    };
    let field = |key: &str| front[key].as_str().unwrap_or_default().to_string();
    let list = |key: &str| {
        front[key]
            .as_sequence()
            .map(|v| {
                v.iter()
                    .filter_map(|s| s.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_else(|| {
                front[key]
                    .as_str()
                    .map(|s| vec![s.into()])
                    .unwrap_or_default()
            })
    };
    let mut meta = Meta {
        title: field("title"),
        aliases: list("aliases"),
        category: field("category"),
        priority: field("priority"),
        updated: field("updated"),
        summary: field("summary"),
        paths: list("paths"),
        sources: list("sources"),
        tags: list("tags"),
    };
    let mut sections = vec![];
    let mut links = vec![];
    let mut fence: Option<(char, usize)> = None;
    let mut current = Section {
        heading: "개요".into(),
        line: start + 1,
        body: String::new(),
        flags: vec![],
    };
    let persona = rel.contains("persona/");
    for (i, raw) in
        lines
            .into_iter()
            .enumerate()
            .skip(start)
            .take(if persona { 60 } else { usize::MAX })
    {
        let line = raw.trim();
        if let Some(ch @ ('~' | '\u{0060}')) = line.chars().next() {
            let count = line.chars().take_while(|x| *x == ch).count();
            if count >= 3 {
                match fence {
                    None => fence = Some((ch, count)),
                    Some((open, n))
                        if open == ch && count >= n && line[count..].trim().is_empty() =>
                    {
                        fence = None
                    }
                    _ => {}
                }
                continue;
            }
        }
        if fence.is_some() || line.is_empty() {
            continue;
        }
        for m in LINK.captures_iter(line) {
            let name = m[1].trim().to_lowercase();
            if !links.contains(&name) {
                links.push(name)
            }
        }
        if let Some(s) = line.strip_prefix("# ") {
            if meta.title.is_empty() {
                meta.title = plain(s)
            }
            continue;
        }
        if let Some(s) = line
            .strip_prefix("## ")
            .or_else(|| line.strip_prefix("### "))
        {
            if !current.body.is_empty() {
                sections.push(current)
            }
            current = Section {
                heading: plain(s),
                line: i + 1,
                body: String::new(),
                flags: vec![],
            };
            continue;
        }
        if meta.summary.is_empty() {
            meta.summary = short(line, 160)
        }
        if marked(line) {
            current.flags.push((i + 1, short(line, 300)))
        }
        current.body.push_str(line);
        current.body.push('\n');
    }
    if !current.body.is_empty() || sections.is_empty() {
        sections.push(current)
    }
    if meta.title.is_empty() {
        meta.title = filename(rel).replace('_', " ")
    }
    Node {
        meta,
        sections,
        links,
        raw: rel.starts_with("raw/guides/"),
    }
}
#[derive(Clone, Serialize, Debug)]
pub struct Hit {
    pub rel: String,
    pub title: String,
    pub summary: String,
    pub heading: String,
    pub line: usize,
    pub excerpt: String,
    pub decision: Option<(usize, String)>,
    pub neighbors: Vec<String>,
    pub score: f64,
    pub category: String,
}
#[derive(Serialize, Clone, Debug)]
pub struct Context {
    pub l0: String,
    pub l1: String,
    pub l2: String,
    pub bounds: [usize; 3],
    pub hits: Vec<Hit>,
    pub read: Vec<String>,
}
#[derive(Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Query {
    pub text: String,
    pub project: String,
    pub status: String,
    pub sheets: Vec<String>,
    pub model: String,
    pub genre: String,
    pub guides: Vec<String>,
    pub focus: Vec<String>,
    pub skills: Vec<String>,
}
pub struct Wiki {
    root: PathBuf,
    index: Connection,
    nodes: BTreeMap<String, Node>,
    names: HashMap<String, String>,
    reverse: HashMap<String, HashSet<String>>,
}
fn eligible(rel: &str, nested: bool) -> bool {
    let rel = rel.to_lowercase();
    rel.ends_with(".md")
        && (rel.starts_with("raw/guides/")
            || rel.starts_with("raw/feedback/")
            || rel.starts_with("wiki/")
            || rel.starts_with("guides/")
            || rel.starts_with("projects/")
            || (!nested
                && !rel.starts_with("raw/")
                && !matches!(rel.as_str(), "agents.md" | "claude.md")))
}
impl Wiki {
    pub fn new(root: &Path) -> Res<Self> {
        let index = Connection::open_in_memory().map_err(msg)?;
        index.execute_batch("CREATE VIRTUAL TABLE sections USING fts5(path UNINDEXED, pos UNINDEXED, meta, heading, body, decisions, feedback, tokenize='unicode61 remove_diacritics 0');").map_err(msg)?;
        let mut wiki = Self {
            root: root.to_owned(),
            index,
            nodes: BTreeMap::new(),
            names: HashMap::new(),
            reverse: HashMap::new(),
        };
        let nested = root.join("wiki").is_dir();
        let dirs = if nested {
            vec!["wiki", "raw/feedback", "raw/guides", "guides", "projects"]
        } else {
            vec![""]
        };
        for dir in dirs {
            let dir = if dir.is_empty() {
                root.to_owned()
            } else {
                let Ok(d) = resolve(root, dir) else { continue };
                d
            };
            if !dir.is_dir() {
                continue;
            }
            for f in files(&dir, 20) {
                let rel = path_text(f.path().strip_prefix(root).map_err(msg)?);
                if eligible(&rel, nested) {
                    wiki.update(&rel)?
                }
            }
        }
        Ok(wiki)
    }
    pub fn len(&self) -> usize {
        self.nodes.len()
    }
    pub fn titles(&self) -> Vec<serde_json::Value> {
        self.nodes.iter().map(|(rel,node)|serde_json::json!({"rel":rel,"title":node.meta.title,"category":node.meta.category,"summary":node.meta.summary})).collect()
    }
    pub fn update(&mut self, rel: &str) -> Res<()> {
        let rel = nfc(rel);
        if !eligible(&rel, self.root.join("wiki").is_dir()) {
            return Ok(());
        }
        if let Some(old) = self.nodes.remove(&rel) {
            self.index
                .execute("DELETE FROM sections WHERE path=?", [&rel])
                .map_err(msg)?;
            for name in Self::names_for(&rel, &old) {
                if self.names.get(&name) == Some(&rel) {
                    self.names.remove(&name);
                }
            }
            for link in old.links {
                if let Some(set) = self.reverse.get_mut(&link) {
                    set.remove(&rel);
                }
            }
        }
        let Ok(path) = resolve(&self.root, &rel) else {
            return Ok(());
        };
        if !path.is_file() {
            return Ok(());
        }
        let raw = rel.starts_with("raw/guides/");
        let content = if raw {
            String::new()
        } else {
            let Ok(t) = knowledge::read(&path) else {
                return Ok(());
            };
            t
        };
        let node = parse(&rel, &content);
        if knowledge::sensitive(&serde_json::to_string(&node.meta).map_err(msg)?) {
            return Ok(());
        }
        let fields = format!(
            "{} {} {} {} {} {}",
            node.meta.title,
            filename(&rel),
            node.meta.aliases.join(" "),
            node.meta.tags.join(" "),
            node.meta.category,
            node.meta.summary
        );
        let meta = tokens(&fields).join(" ");
        let tx = self.index.unchecked_transaction().map_err(msg)?;
        for (pos, s) in node.sections.iter().enumerate() {
            let body = tokens(&s.body).join(" ");
            let flags = tokens(
                &s.flags
                    .iter()
                    .map(|(_, s)| s.as_str())
                    .collect::<Vec<_>>()
                    .join(" "),
            )
            .join(" ");
            let feedback = if rel.starts_with("raw/feedback/") {
                body.as_str()
            } else {
                ""
            };
            tx.execute("INSERT INTO sections(path,pos,meta,heading,body,decisions,feedback) VALUES(?,?,?,?,?,?,?)",params![rel,pos as i64,meta,tokens(&s.heading).join(" "),body,flags,feedback]).map_err(msg)?;
        }
        tx.commit().map_err(msg)?;
        for name in Self::names_for(&rel, &node) {
            self.names.insert(name, rel.clone());
        }
        for link in &node.links {
            self.reverse
                .entry(link.clone())
                .or_default()
                .insert(rel.clone());
        }
        self.nodes.insert(rel, node);
        Ok(())
    }
    fn names_for(rel: &str, node: &Node) -> Vec<String> {
        let mut names = vec![
            filename(rel).to_lowercase(),
            node.meta.title.to_lowercase(),
            rel.trim_end_matches(".md").to_lowercase(),
        ];
        names.extend(node.meta.aliases.iter().map(|a| a.to_lowercase()));
        names
    }
    fn neighbors(&self, rel: &str) -> Vec<String> {
        let Some(node) = self.nodes.get(rel) else {
            return vec![];
        };
        let mut values = node
            .links
            .iter()
            .filter_map(|s| self.names.get(s).cloned())
            .collect::<Vec<_>>();
        for name in Self::names_for(rel, node) {
            if let Some(refs) = self.reverse.get(&name) {
                values.extend(refs.iter().cloned())
            }
        }
        values.retain(|s| s != rel);
        values.sort();
        values.dedup();
        values
    }
    pub fn search(&self, query: &str) -> Res<Vec<Hit>> {
        ensure_safe(query)?;
        let terms = tokens(query).into_iter().take(16).collect::<Vec<_>>();
        if terms.is_empty() {
            return Ok(vec![]);
        }
        let expr = terms
            .iter()
            .map(|s| format!("\"{s}\"*"))
            .collect::<Vec<_>>()
            .join(" OR ");
        let mut rank = HashMap::<String, f64>::new();
        let mut evidence = HashMap::<(String, usize), f64>::new();
        for (column, weight) in [
            ("meta", 3.),
            ("heading", 2.),
            ("body", 1.),
            ("decisions", 2.5),
            ("feedback", 1.4),
        ] {
            let mut stmt = self
                .index
                .prepare_cached(
                    "SELECT path,pos FROM sections WHERE sections MATCH ? ORDER BY rank LIMIT 160",
                )
                .map_err(msg)?;
            let mut rows = stmt.query([format!("{column}: ({expr})")]).map_err(msg)?;
            let mut seen = HashSet::new();
            while let Some(row) = rows.next().map_err(msg)? {
                let rel: String = row.get(0).map_err(msg)?;
                let pos = row.get::<_, i64>(1).map_err(msg)? as usize;
                let score = weight / (60. + seen.len() as f64);
                if seen.insert(rel.clone()) {
                    *rank.entry(rel.clone()).or_default() += score
                }
                if column != "meta" {
                    *evidence.entry((rel, pos)).or_default() += score
                }
            }
        }
        let exact = crate::workspace_sync::key(query);
        let mut direct = rank.clone();
        for (rel, node) in &self.nodes {
            if !exact.is_empty()
                && Self::names_for(rel, node)
                    .iter()
                    .any(|s| crate::workspace_sync::key(s) == exact)
            {
                *direct.entry(rel.clone()).or_default() += 0.3;
                *rank.entry(rel.clone()).or_default() += 0.3;
            }
        }
        for (rel, score) in direct {
            let adj = self.neighbors(&rel);
            let amount = score * 0.22 / (adj.len().max(1) as f64).sqrt();
            for neighbor in adj {
                *rank.entry(neighbor.clone()).or_default() += amount;
                let second = self.neighbors(&neighbor);
                let hub = matches!(
                    filename(&neighbor).to_lowercase().as_str(),
                    "index" | "log" | "overview"
                ) || second.len() > 12;
                let transfer =
                    amount * (if hub { 0.015 } else { 0.25 }) / (second.len().max(1) as f64);
                for path in second {
                    if path != rel {
                        *rank.entry(path).or_default() += transfer
                    }
                }
            }
        }
        let mut ranks = rank.into_iter().collect::<Vec<_>>();
        ranks.sort_by(|(ra, a), (rb, b)| b.total_cmp(a).then_with(|| ra.cmp(rb)));
        let mut hits = vec![];
        for (rel, score) in ranks.into_iter().take(5) {
            let node = &self.nodes[&rel];
            let best = node
                .sections
                .iter()
                .enumerate()
                .max_by(|(a, _), (b, _)| {
                    let score = |pos: &usize| {
                        evidence
                            .get(&(rel.clone(), *pos))
                            .copied()
                            .unwrap_or_default()
                    };
                    score(a).total_cmp(&score(b)).then_with(|| b.cmp(a))
                })
                .unwrap()
                .1;
            let matches = |s: &str| {
                let s = s.to_lowercase();
                terms.iter().any(|w| s.contains(w))
            };
            let decision = node
                .sections
                .iter()
                .rev()
                .flat_map(|s| s.flags.iter().rev())
                .find(|(_, s)| matches(s))
                .or_else(|| best.flags.last())
                .cloned();
            let neighbors = self.neighbors(&rel).into_iter().take(5).collect();
            hits.push(Hit {
                rel,
                title: node.meta.title.clone(),
                summary: short(&node.meta.summary, 160),
                heading: best.heading.clone(),
                line: best.line,
                excerpt: short(
                    best.body
                        .lines()
                        .find(|line| matches(line))
                        .unwrap_or(&best.body),
                    220,
                ),
                decision,
                neighbors,
                score,
                category: node.meta.category.clone(),
            })
        }
        Ok(hits)
    }
    fn l0(&self, q: &Query) -> String {
        let mut parts = vec![];
        let mut add = |label: &str, text: &str, limit| {
            if !text.trim().is_empty() {
                parts.push(format!("{label} {}", clip(&plain(text), limit)))
            }
        };
        let first = |s: &str| {
            self.nodes
                .iter()
                .find(|(k, _)| k.ends_with(s))
                .map(|(_, v)| v)
        };
        if let Some(persona) =
            first("persona/사용자_페르소나.md").or_else(|| first("persona/내_스타일_나침반.md"))
        {
            add(
                "스타일",
                &persona
                    .sections
                    .iter()
                    .map(|s| s.body.as_str())
                    .collect::<Vec<_>>()
                    .join(" "),
                175,
            )
        }
        if let Some(bans) = first("폐기작_및_금기사항.md").or_else(|| first("제작_핵심_규칙.md"))
        {
            let lines = bans
                .sections
                .iter()
                .flat_map(|s| s.flags.iter().map(|(_, v)| v.as_str()))
                .take(4)
                .collect::<Vec<_>>();
            let summary = lines.join(" ");
            add(
                "금기",
                if lines.is_empty() {
                    &bans.meta.summary
                } else {
                    &summary
                },
                170,
            )
        }
        if !q.project.is_empty() {
            add("작품", &q.project, 60);
            add("현황", &safe_lines(&q.status), 105);
            if let Some((_, card)) = self.nodes.iter().find(|(k, n)| {
                k.contains("projects/")
                    && Self::names_for(k, n).iter().any(|s| {
                        crate::workspace_sync::key(s) == crate::workspace_sync::key(&q.project)
                    })
            }) {
                add(
                    "교훈",
                    card.sections
                        .iter()
                        .find(|s| s.heading.contains("교훈") || s.heading.contains("자가개선"))
                        .map_or(card.meta.summary.as_str(), |s| s.body.as_str()),
                    90,
                )
            }
            add("시트", &q.sheets.join(", "), 75);
        }
        clip(&parts.join("\n"), 750).to_owned()
    }
    fn select_l2(&self, q: &Query) -> Vec<String> {
        let mut requested = vec![];
        if let Some(first) = q.guides.first() {
            requested.push(first.clone())
        } else if !q.model.trim().is_empty() {
            let model = crate::workspace_sync::key(&q.model);
            let mut options = self
                .nodes
                .keys()
                .filter(|k| {
                    let name = crate::workspace_sync::key(&filename(k));
                    k.contains("guides/")
                        && !k.contains("/archive/")
                        && !model.is_empty()
                        && name.contains(&model)
                })
                .collect::<Vec<_>>();
            options.sort_by_key(|k| (!k.contains("official") && !k.contains("공식"), k.len()));
            if let Some(guide) = options.first() {
                requested.push((*guide).clone())
            }
        }
        if !q.focus.is_empty() {
            requested.extend(q.focus.iter().take(2).cloned())
        } else if !q.genre.is_empty() {
            for (rel, node) in &self.nodes {
                if (rel.contains("playbooks/") || rel.contains("entities/"))
                    && (node.meta.title.contains(&q.genre) || node.meta.tags.contains(&q.genre))
                {
                    requested.push(rel.clone());
                    break;
                }
            }
        }
        requested.extend(q.skills.iter().take(4).cloned());
        let mut unique = HashSet::new();
        requested.retain(|s| unique.insert(s.clone()));
        requested
    }
    fn l2(&self, q: &Query) -> Res<(String, Vec<String>)> {
        let selected = self.select_l2(q);
        let mut output = String::new();
        let mut read = Vec::new();
        let terms = tokens(&q.text);
        let each = 4000 / selected.len().max(1);
        for rel in selected {
            let meta = self
                .nodes
                .get(&rel)
                .ok_or("지정한 선독 문서를 찾을 수 없습니다.")?;
            let node = if meta.raw {
                let path = resolve(&self.root, &rel)?;
                Cow::Owned(parse(&rel, &knowledge::read(&path)?))
            } else {
                Cow::Borrowed(meta)
            };
            let mut pieces = node.sections.iter().collect::<Vec<_>>();
            let score = |s: &Section| {
                terms
                    .iter()
                    .take(16)
                    .filter(|t| s.heading.contains(*t) || s.body.contains(*t))
                    .count()
                    * 3
                    + usize::from(!s.flags.is_empty())
            };
            pieces.sort_by_key(|s| std::cmp::Reverse(score(s)));
            let mut doc = String::new();
            for s in pieces {
                if s.body.trim().is_empty() {
                    continue;
                }
                let prefix = format!("[{rel} L{}] {}\n", s.line, s.heading);
                if doc.len() + prefix.len() + 24 > each {
                    break;
                }
                doc.push_str(&prefix);
                doc.push_str(clip(s.body.trim(), each - doc.len() - 1));
                doc.push('\n');
            }
            if doc.trim().is_empty() {
                return Err("선독할 수 있는 원문이 없습니다.".into());
            }
            output.push_str(&doc);
            read.push(rel)
        }
        Ok((output, read))
    }
    pub fn context(&self, q: &Query) -> Res<Context> {
        ensure_safe(&q.text)?;
        let hits = self.search(&q.text)?;
        let l0 = self.l0(q);
        let mut l1 = String::new();
        let each = 500 / hits.len().max(1);
        for hit in &hits {
            let (line, body) = hit
                .decision
                .as_ref()
                .map_or((hit.line, &hit.excerpt), |(i, v)| (*i, v));
            let summary = format!(
                "{} L{} {} {} {} {}",
                clip(&hit.title, 30),
                line,
                clip(body, each.saturating_sub(70)),
                clip(&hit.heading, 12),
                clip(&hit.summary, 16),
                hit.neighbors
                    .first()
                    .map(|s| filename(s))
                    .unwrap_or_default()
            );
            l1.push_str(clip(&summary, each - 1));
            l1.push('\n')
        }
        let (l2, read) = self.l2(q)?;
        for text in [&l0, &l1, &l2] {
            ensure_safe(text)?
        }
        // UTF-8 bytes are a conservative upper bound for byte-fallback tokenizers.
        let bounds = [l0.len(), l1.len(), l2.len()];
        Ok(Context {
            l0,
            l1,
            l2,
            bounds,
            hits,
            read,
        })
    }
}
