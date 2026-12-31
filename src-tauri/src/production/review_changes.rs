//! Independent of the verdict, lock and approved edit range.
use super::*;
use review::continuity;
use serde::Serialize;
#[path = "review_change_detection.rs"]
mod detection;
use detection::{Basis, Event};
#[cfg(test)]
#[path = "../../../tests/changes_storage.rs"]
mod tests;

const SETTINGS: &str = "검사 영역과 범위, 기준 프레임을 확인하세요.";
const STALE_RESULT: &str = "변화 검사 결과가 바뀌었습니다. 다시 불러오세요.";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Continuity {
        pair: Box<[continuity::Endpoint; 2]>,
        action: Box<continuity::Action>,
    },
    Load {
        id: String,
        proof: String,
    },
    Scan {
        id: String,
        proof: String,
        rev: i64,
        settings: Settings,
    },
    Mark {
        id: String,
        proof: String,
        rev: i64,
        run: String,
        frame: usize,
        decision: Decision,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Problem,
    Allow,
    FalseAlarm,
    Clear,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Category {
    Face,
    Costume,
    Background,
    Prop,
    Motion,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Source {
    Controlled,
    Human,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Labels {
    source: Source,
    ranges: Vec<[usize; 2]>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    category: Category,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    full: bool,
    region: [usize; 4],
    start: usize,
    end: usize,
    threshold: u8,
    reference: Option<usize>,
    expected: Option<usize>,
    tolerance: Option<usize>,
    labels: Option<Labels>,
}

impl Settings {
    fn validate(&self, count: usize) -> Res<Basis> {
        if !detection::valid_region(self.region)
            || self.start >= self.end
            || self.end > count
            || !(1..=100).contains(&self.threshold)
        {
            return Err(SETTINGS.into());
        }
        if let Some(labels) = &self.labels {
            let mut last = self.start;
            for &[a, b] in &labels.ranges {
                if a < last || a >= b || b > self.end {
                    return Err(
                        "정답 구간은 검사 범위 안에서 겹치지 않게 시간순으로 지정하세요.".into(),
                    );
                }
                last = b;
            }
        }
        match (
            self.category == Category::Motion,
            self.reference,
            self.expected,
            self.tolerance,
        ) {
            (false, Some(f), None, None)
                if f < count && (self.full || review_scan::tenth((f * 10 + 12) / 24) == f) =>
            {
                Ok(Basis::Reference(f))
            }
            (true, None, Some(expected), Some(tolerance))
                if (self.start..self.end).contains(&expected)
                    && tolerance < self.end - self.start =>
            {
                Ok(Basis::Motion {
                    expected,
                    tolerance,
                })
            }
            _ => Err(SETTINGS.into()),
        }
    }

    fn scan(&self, dir: &Path, strip: &[String], proof: &str) -> Res<Value> {
        let basis = self.validate(strip.len())?;
        let frames: Vec<_> = if self.full {
            (self.start..self.end).collect()
        } else {
            (0..)
                .map(review_scan::tenth)
                .take_while(|&f| f < self.end)
                .filter(|&f| f >= self.start)
                .collect()
        };
        let mut shape = None;
        let (peak, alerts) = detection::detect(&frames, basis, self.threshold, |i| {
            let data = review_scan::strip_bytes(dir, strip, i)?;
            let image = tauri::image::Image::from_bytes(&data)
                .map_err(|_| "검수 표본을 읽을 수 없습니다.")?;
            let size = (image.width() as usize, image.height() as usize);
            if *shape.get_or_insert(size) != size {
                return Err("표본의 화면 크기가 달라졌습니다.".into());
            }
            detection::crop(image.rgba(), size.0, size.1, self.region)
        })?;
        let metrics = self.labels.as_ref().map(|truth| {
            let (hits, misses, false_alarms) = detection::accuracy(&frames, &alerts, &truth.ranges);
            json!({"source":truth.source,"hits":hits,"misses":misses,"false_alarms":false_alarms})
        });
        let delta = self
            .expected
            .filter(|_| peak.score >= f64::from(self.threshold))
            .map(|f| peak.frame as i32 - f as i32);
        let reason = match basis {
            Basis::Reference(_) if alerts.is_empty() => "기준 표본과의 차이가 설정값보다 작습니다.",
            Basis::Reference(_) => "기준 표본과의 차이가 설정값 이상입니다.",
            Basis::Motion { .. } if delta.is_none() => "설정값 이상의 움직임을 찾지 못했습니다.",
            Basis::Motion { .. } if alerts.is_empty() => "가장 큰 변화가 허용 시간 안에 있습니다.",
            Basis::Motion { .. } => "가장 큰 변화가 허용 시간을 벗어났습니다.",
        };
        let event = |e: &Event| {
            json!({"start":e.start,"end":e.end,"frame":e.frame,
            "reference":e.reference,"score":(e.score * 10000.0).round() / 10000.0})
        };
        let run = ws::sha(&serde_json::to_vec(&("changes/v1", proof, self)).map_err(msg)?);
        Ok(
            json!({"settings":self,"run":run,"samples":frames.len(),"reason":reason,
            "peak":event(&peak),"delta":delta,"events":alerts.iter().map(event).collect::<Vec<_>>(),
            "marks":{},"metrics":metrics}),
        )
    }
}

fn load(db: &Connection, project: &str, key: &str) -> Res<Value> {
    let mut doc = storage::doc(db, project, key)?;
    let mut state = doc["value"].take();
    if state.is_null() {
        state = json!({"active":"face","reports":{}});
    }
    state["rev"] = doc["rev"].take();
    Ok(state)
}

fn save(db: &Connection, project: &str, key: &str, mut state: Value) -> Res<Value> {
    let rev = state
        .as_object_mut()
        .and_then(|s| s.remove("rev"))
        .and_then(|v| v.as_i64())
        .ok_or(STALE_RESULT)?;
    let saved = storage::cas(db, project, key, &state, rev)?;
    state["rev"] = json!(saved);
    Ok(state)
}

fn update(state: &mut Value, mut report: Value) -> Res<()> {
    let category = string(&report["settings"]["category"])?.to_owned();
    let old = &mut state["reports"][&category];
    if old["run"] == report["run"] {
        report["marks"] = old["marks"].take();
    }
    *old = report;
    state["active"] = json!(category);
    Ok(())
}

fn mark(
    state: &mut Value,
    run: &str,
    frame: usize,
    decision: &Decision,
    dir: &Path,
    strip: &[String],
) -> Res<()> {
    let reports = state["reports"].as_object_mut().ok_or(STALE_RESULT)?;
    let (category, report) = reports
        .iter_mut()
        .find(|(_, r)| r["run"] == run)
        .ok_or(STALE_RESULT)?;
    let events = items(&report["events"])?;
    let selected = if events.is_empty() {
        &report["peak"]
    } else {
        events
            .iter()
            .find(|e| e["frame"] == frame)
            .ok_or(STALE_RESULT)?
    };
    if selected["frame"] != frame {
        return Err(STALE_RESULT.into());
    }
    let reference = selected["reference"].as_u64().ok_or(STALE_RESULT)? as usize;
    for i in [reference, frame] {
        review_scan::strip_bytes(dir, strip, i)?;
    }
    let marks = report["marks"].as_object_mut().ok_or(STALE_RESULT)?;
    if matches!(decision, Decision::Clear) {
        marks.remove(&frame.to_string());
    } else {
        marks.insert(frame.to_string(), json!(decision));
    }
    let active = json!(category);
    state["active"] = active;
    Ok(())
}

impl Backend {
    pub(super) fn changes(
        &self,
        _app: &AppHandle,
        profile: &str,
        project: &str,
        request: Request,
    ) -> Res<Value> {
        let (id, proof) = match &request {
            Request::Continuity { pair, action } => {
                return self.production_scope(Some(profile), project, |db, w| {
                    continuity::compare(db, w, project, pair, action)
                })
            }
            Request::Load { id, proof }
            | Request::Scan { id, proof, .. }
            | Request::Mark { id, proof, .. } => (id, proof),
        };
        // The proof binds the take, source, version, preview and every strip digest.
        let key = format!("changes/v1/{id}/{proof}");
        let open = |db: &Connection, w: &Workspace| review::change_strip(db, w, project, id, proof);
        match &request {
            Request::Continuity { .. } => unreachable!(),
            Request::Load { .. } => self.production_scope(Some(profile), project, |db, w| {
                open(db, w)?;
                load(db, project, &key)
            }),
            Request::Scan { rev, settings, .. } => {
                let _guard = self
                    .producer
                    .try_lock()
                    .map_err(|_| "진행 중인 추출 또는 생성 작업을 기다리세요.")?;
                let (dir, strip) =
                    self.production_scope(Some(profile), project, |db, w| open(db, w))?;
                // Decode without holding the workspace lock. Recheck scope and evidence on commit.
                let report = settings.scan(&dir, &strip, proof)?;
                self.production_scope(Some(profile), project, |db, w| {
                    let mut state = load(db, project, &key)?;
                    if state["rev"] != *rev || open(db, w)?.0 != dir {
                        return Err(STALE_RESULT.into());
                    }
                    update(&mut state, report)?;
                    save(db, project, &key, state)
                })
            }
            Request::Mark {
                rev,
                run,
                frame,
                decision,
                ..
            } => self.production_scope(Some(profile), project, |db, w| {
                let (dir, strip) = open(db, w)?;
                let mut state = load(db, project, &key)?;
                if state["rev"] != *rev {
                    return Err(STALE_RESULT.into());
                }
                mark(&mut state, run, *frame, decision, &dir, &strip)?;
                save(db, project, &key, state)
            }),
        }
    }
}
