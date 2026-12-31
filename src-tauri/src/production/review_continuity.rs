//! Cross-scene annotations never constitute a take verdict or an end-frame receipt.
use super::*;
use serde::Serialize;
use std::collections::BTreeMap;

#[path = "review_motion.rs"]
mod motion;
#[cfg(test)]
#[path = "../../../tests/continuity.rs"]
mod tests;

const INVALID_PAIR: &str = "서로 다른 씬의 영상 테이크 두 개를 선택하세요.";
const STALE_PAIR: &str = "원본이나 비교 조건이 바뀌었습니다. 두 씬을 다시 대조하세요.";
const BAD_SETTINGS: &str = "프레임 번호와 영역, 차이 기준을 확인하세요.";
const SCHEMA: &str = "continuity/v1";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Endpoint {
    scene: String,
    version: String,
    id: String,
    hash: String,
    proof: String,
}

#[derive(Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Cue {
    Person,
    Costume,
    Space,
    Motion,
}

type Region = [usize; 4];

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    frames: [usize; 2],
    parallel: bool,
    step: usize,
    threshold: u8,
    regions: BTreeMap<Cue, [Region; 2]>,
}

impl Settings {
    fn boundary(counts: [usize; 2]) -> Self {
        Self {
            frames: [counts[0] - 1, 0],
            parallel: false,
            step: (counts[0].min(counts[1]) - 1).clamp(1, 4),
            threshold: 12,
            regions: BTreeMap::from([
                (Cue::Person, [[35, 8, 30, 30]; 2]),
                (Cue::Costume, [[30, 40, 40, 44]; 2]),
                (Cue::Space, [[0, 0, 25, 100]; 2]),
                (Cue::Motion, [[0, 0, 100, 100]; 2]),
            ]),
        }
    }

    fn validate(&self, counts: [usize; 2]) -> Res<()> {
        if self.frames.iter().zip(counts).any(|(&i, n)| i >= n)
            || !(1..=24).contains(&self.step)
            || !(1..=100).contains(&self.threshold)
            || self.regions.len() != 4
            || self.regions.values().flatten().any(|&[x, y, w, h]| {
                x >= 100 || y >= 100 || !(5..=100 - x).contains(&w) || !(5..=100 - y).contains(&h)
            })
        {
            return Err(BAD_SETTINGS.into());
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Allow,
    Recheck,
    Clear,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Open,
    Scan {
        rev: i64,
        settings: Settings,
    },
    Mark {
        rev: i64,
        run: String,
        cue: Cue,
        decision: Decision,
    },
}

struct Source {
    proof: Evidence,
    shot: Value,
}

impl Endpoint {
    fn open(&self, db: &Connection, w: &Workspace, project: &str) -> Res<Source> {
        let t = Take::get(db, w, project, &self.id)?;
        if t.kind != "video"
            || self.scene != t.scene
            || self.version != t.version
            || self.hash != t.hash
        {
            return Err(STALE_PAIR.into());
        }
        t.source(db, w, project)?;
        let root = w.locate(db, Some(project))?;
        let proof = Evidence::load(&root, metadata(db, project, &t.id)?)?;
        proof.matches(&t)?;
        if proof.meta["proof"] != self.proof {
            return Err(STALE_PAIR.into());
        }
        if t.locked {
            proof.approval(db, &root, project, &t)?;
        }
        let shot = versions::snapshot(db, w, project, &t.version)?;
        Ok(Source { proof, shot })
    }
}

impl Source {
    fn count(&self) -> usize {
        self.proof.bounds.right as usize
    }

    // Select the actual published cut, never clamp an unpaired tail to the last cut.
    fn direction(&self, frame: usize) -> Option<Value> {
        let mut local = frame;
        for (index, cut) in self.shot["cuts"].as_array()?.iter().enumerate() {
            let frames = cut["frames"].as_u64()? as usize;
            if local < frames {
                return Some(json!({
                    "index":index,"local":local,"frames":frames,"actors":cut["actors"],
                    "set":cut["set"],"action":cut["action"],"camera":cut["camera"]["move"]
                }));
            }
            local -= frames;
        }
        None
    }

    fn sample(
        &self,
        settings: &Settings,
        side: usize,
    ) -> Res<(Value, motion::Grid, Option<motion::Travel>)> {
        let proof = &self.proof;
        let strip: Vec<String> = serde_json::from_value(proof.hashes["s"].clone()).map_err(msg)?;
        let read = |i| {
            let bytes = review_scan::strip_bytes(&proof.dir, &strip, i)?;
            motion::Grid::decode(&bytes)
        };
        let image = |i| media::image(&proof.dir, "b", i, &proof.hashes);
        let frame = settings.frames[side];
        let anchor = read(frame)?;
        let backwards = side == 0 && !settings.parallel;
        let neighbor = if backwards {
            frame.checked_sub(settings.step)
        } else {
            Some(frame + settings.step).filter(|&i| i < self.count())
        };
        let mut extra = Value::Null;
        let mut movement = None;
        if let Some(i) = neighbor {
            let other = read(i)?;
            let region = settings.regions[&Cue::Motion][side];
            let (from, to) = if backwards {
                (&other, &anchor)
            } else {
                (&anchor, &other)
            };
            movement = Some(motion::travel(from, to, region)?);
            extra =
                json!({"frame":i,"image":image(i)?,"hash":proof.hashes["b"][i],"sample":strip[i]});
        }
        let fields = &self.shot["fields"];
        let view = json!({
            "frame":frame,"count":self.count(),"image":image(frame)?,"hash":proof.hashes["b"][frame],
            "sample":strip[frame],"neighbor":extra,"movement":movement,
            "refs":self.shot["refs"],"direction":self.direction(frame),
            "place":fields["place"],"costume":fields["costume"],"position":fields["position"]
        });
        Ok((view, anchor, movement))
    }
}

fn fingerprint(value: &impl Serialize) -> Res<String> {
    Ok(ws::sha(&serde_json::to_vec(value).map_err(msg)?))
}

// Every read and mark reopens both originals, manifests, samples and display frames.
// Persist only settings, numbers and decisions. Do not copy source pictures to SQLite.
pub(in crate::production) fn compare(
    db: &Connection,
    w: &Workspace,
    project: &str,
    pair: &[Endpoint; 2],
    action: &Action,
) -> Res<Value> {
    if pair[0].scene == pair[1].scene || pair[0].id == pair[1].id {
        return Err(INVALID_PAIR.into());
    }
    let left = pair[0]
        .open(db, w, project)
        .map_err(|e| format!("기준 씬 · {e}"))?;
    let right = pair[1]
        .open(db, w, project)
        .map_err(|e| format!("비교 씬 · {e}"))?;
    let counts = [left.count(), right.count()];
    let scope = fingerprint(&(SCHEMA, project, pair, &left.shot, &right.shot))?;
    let key = format!("{SCHEMA}/{scope}");
    let mut doc = storage::doc(db, project, &key)?;
    let mut rev = doc["rev"].as_i64().ok_or(STALE_PAIR)?;
    let mut state = doc["value"].take();
    if state.is_null() {
        state = json!({"settings":Settings::boundary(counts),"marks":{}});
    }
    if let Action::Scan { rev: expected, .. } | Action::Mark { rev: expected, .. } = action {
        if rev != *expected {
            return Err(STALE_PAIR.into());
        }
    }
    let prior: Settings = serde_json::from_value(state["settings"].clone()).map_err(msg)?;
    let settings = match action {
        Action::Scan { settings, .. } => settings,
        _ => &prior,
    };
    settings.validate(counts)?;
    let run = fingerprint(&(&scope, settings))?;
    let (a, first, before) = left
        .sample(settings, 0)
        .map_err(|e| format!("기준 씬 · {e}"))?;
    let (b, second, after) = right
        .sample(settings, 1)
        .map_err(|e| format!("비교 씬 · {e}"))?;
    let mut results = BTreeMap::new();
    for (&cue, &[r1, r2]) in &settings.regions {
        let score = match cue {
            Cue::Motion => before.zip(after).map(|(l, r)| motion::difference(l, r)),
            _ => Some(motion::color_difference(&first, r1, &second, r2)),
        };
        results.insert(
            cue,
            json!({"score":score,"alert":score.map(|x| x >= f64::from(settings.threshold))}),
        );
    }
    let mut marks: BTreeMap<Cue, Decision> = if let Some(saved) = state["marks"].get(&run) {
        serde_json::from_value(saved.clone()).map_err(msg)?
    } else {
        BTreeMap::new()
    };
    if let Action::Mark {
        run: expected,
        cue,
        decision,
        ..
    } = action
    {
        if expected != &run
            || (results[cue]["score"].is_null() && matches!(decision, Decision::Allow))
        {
            return Err(STALE_PAIR.into());
        }
        match decision {
            Decision::Clear => {
                marks.remove(cue);
            }
            Decision::Recheck => {
                marks.insert(*cue, Decision::Recheck);
            }
            Decision::Allow => {
                marks.insert(*cue, Decision::Allow);
            }
        }
        state["marks"][&run] = json!(marks);
    }
    if !matches!(action, Action::Open) {
        state["settings"] = json!(settings);
        state["last"] = json!({"pair":pair,"run":run,"results":results});
        rev = storage::cas(db, project, &key, &state, rev)?;
    }
    Ok(json!({"pair":pair,"run":run,"rev":rev,"settings":settings,
        "sides":[a,b],"results":results,"marks":marks}))
}
