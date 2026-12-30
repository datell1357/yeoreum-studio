//! 검증한 두 타임라인에서 복원 범위를 판정하고 선택한 편집 원문만 옮긴다.
use super::*;
use serde::Serialize;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    All,
    Picture,
    Sound,
    Captions,
}

pub(super) fn stats(edit: &plan::Edit) -> Value {
    let cues = match &edit.cues {
        Some(cues) => cues.len(),
        None => edit
            .clips
            .iter()
            .flat_map(|c| &c.captions)
            .filter(|text| !text.trim().is_empty())
            .count(),
    };
    json!({
        "frames": edit.frames(),
        "clips": edit.clips.len(),
        "overlays": edit.overlays.len(),
        "keys": edit.clips.iter().map(|c| c.motion.len()).sum::<usize>(),
        "patches": edit.clips.iter().map(|c| c.patches.len()).sum::<usize>(),
        "cues": cues,
        "burn": edit.burn,
    })
}

fn speed_keys(clip: &plan::Clip) -> impl Iterator<Item = (u32, u32)> + '_ {
    // 원본 정렬과 렌더러 모두 일정한 상대 속도와 양 끝만 있는 컷은 시간을 바꾸지 않는다.
    let keys = clip.motion.as_slice();
    let variable = clip.len() > 2 && keys.windows(2).any(|p| p[0].speed != p[1].speed);
    let timing = if variable { keys } else { &[] };
    timing.iter().map(|k| (k.at, k.speed))
}

pub(super) fn compatible(a: &plan::Edit, b: &plan::Edit) -> bool {
    a.clips.len() == b.clips.len()
        && a.clips.iter().zip(&b.clips).all(|(x, y)| {
            x.take == y.take
                && x.start == y.start
                && x.end == y.end
                && speed_keys(x).eq(speed_keys(y))
        })
}

type Keys = &'static [&'static str];

impl Scope {
    // 타임라인과 각 컷에서 비교할 키를 복원할 때도 그대로 쓴다.
    fn fields(self) -> (Keys, Keys) {
        match self {
            Self::All => (&[], &[]),
            Self::Picture => (&["overlays"], &["motion", "fadeIn", "fadeOut"]),
            Self::Sound => (
                &[],
                &[
                    "script", "patches", "volume", "sound", "level", "audioIn", "audioOut",
                ],
            ),
            Self::Captions => (&["cues", "burn"], &["captions"]),
        }
    }

    fn changed(self, now: &Value, then: &Value) -> bool {
        if self == Self::All {
            return now != then;
        }
        let (Some(a), Some(b)) = (now["clips"].as_array(), then["clips"].as_array()) else {
            return false;
        };
        let differs =
            |x: &Value, y: &Value, keys: Keys| keys.iter().any(|&key| x.get(key) != y.get(key));
        let (root, clip) = self.fields();
        a.len() == b.len()
            && (differs(now, then, root) || a.iter().zip(b).any(|(x, y)| differs(x, y, clip)))
    }
}

pub(super) fn available(now: &Value, then: &Value, compatible: bool) -> Vec<Scope> {
    [Scope::All, Scope::Picture, Scope::Sound, Scope::Captions]
        .into_iter()
        .filter(|&scope| (scope == Scope::All || compatible) && scope.changed(now, then))
        .collect()
}

fn copy_fields(target: &mut Value, source: &Value, keys: Keys) -> Res<()> {
    let object = target.as_object_mut().ok_or(TAMPER)?;
    for &key in keys {
        // 생략, 명시적인 null, 빈 배열을 구분해 발행 당시의 표현을 보존한다.
        if let Some(value) = source.get(key) {
            object.insert(key.into(), value.clone());
        } else {
            object.remove(key);
        }
    }
    Ok(())
}

pub(super) fn merge(now: &Value, then: &Value, compatible: bool, scope: Scope) -> Res<Value> {
    if scope != Scope::All && !compatible {
        return Err("컷 구성이나 재생 속도가 다르면 전체 편집만 복원할 수 있습니다.".into());
    }
    if !scope.changed(now, then) {
        return Err("선택한 범위에 복원할 변경 사항이 없습니다.".into());
    }
    if scope == Scope::All {
        return Ok(then.clone());
    }
    let (root, clip) = scope.fields();
    let mut result = now.clone();
    copy_fields(&mut result, then, root)?;
    let clips = result["clips"].as_array_mut().ok_or(TAMPER)?;
    for (target, source) in clips.iter_mut().zip(items(&then["clips"])?) {
        copy_fields(target, source, clip)?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Scope::{All, Captions, Picture, Sound};

    const PARTS: [Scope; 3] = [Picture, Sound, Captions];
    const A: &str = "00000000-0000-4000-8000-000000000001";
    const B: &str = "00000000-0000-4000-8000-000000000002";

    fn key(at: u32, speed: u32) -> Value {
        json!({"at":at,"speed":speed,"x":5,"y":0,"scale":110,"rotation":0,"opacity":90})
    }

    fn timeline(parts: &[Scope]) -> Value {
        let mut v = json!({
            "aspect":"16:9","size":480,"burn":false,
            "clips":[
                {"take":A,"start":2,"end":10,"script":"첫 문장","captions":["  ","one",""],
                 "volume":100,"level":80,"patches":[]},
                {"take":B,"start":0,"end":4,"script":"둘","captions":["둘","",""],
                 "volume":90,"level":60,"sound":null,"patches":[]}
            ]
        });
        if parts.contains(&Picture) {
            v["overlays"] = json!([{"take":B,"at":2,"start":0,"end":4,
                "x":0,"y":10,"scale":50,"opacity":80}]);
            v["clips"][0]["motion"] = json!([key(0, 100), key(7, 100)]);
            v["clips"][1]["motion"] = json!([key(1, 100)]);
            v["clips"][0]["fadeIn"] = json!(2);
            v["clips"][1]["fadeOut"] = json!(1);
        }
        if parts.contains(&Sound) {
            let first = &mut v["clips"][0];
            first["script"] = json!("여름");
            first["patches"] = json!([{"start":3,"end":7,"word":"여름","reading":"여름"}]);
            first["volume"] = json!(0);
            first["sound"] = json!({"rel":"추가.wav","hash":"a".repeat(64)});
            first["level"] = json!(55);
            first["audioIn"] = json!(3);
            v["clips"][1]["audioOut"] = json!(2);
        }
        if parts.contains(&Captions) {
            v["cues"] = json!([{"start":5,"end":11,"lang":"ko","text":"구간 자막"}]);
            v["clips"][1]["captions"] = json!(["두 번째", "two", "二"]);
            v["burn"] = json!(true);
        }
        v
    }

    fn edit(value: &Value) -> plan::Edit {
        serde_json::from_value(value.clone()).unwrap()
    }

    #[test]
    fn stats_count_all_clips_and_use_only_the_active_caption_track() {
        let mut v = timeline(&PARTS);
        assert_eq!(
            stats(&edit(&v)),
            json!({
                "frames":12,"clips":2,"overlays":1,"keys":3,"patches":1,"cues":1,"burn":true
            })
        );
        v["cues"] = json!([]);
        assert_eq!(stats(&edit(&v))["cues"], 0);
        v.as_object_mut().unwrap().remove("cues");
        assert_eq!(stats(&edit(&v))["cues"], 4);
    }

    #[test]
    fn partial_restore_copies_or_removes_only_the_selected_fields() {
        let plain = timeline(&[]);
        let full = timeline(&PARTS);
        assert!(compatible(&edit(&plain), &edit(&full)));
        assert_eq!(
            available(&plain, &full, true),
            [All, Picture, Sound, Captions]
        );
        for scope in PARTS {
            let selected = timeline(&[scope]);
            let remaining: Vec<_> = PARTS.into_iter().filter(|&s| s != scope).collect();
            assert_eq!(available(&plain, &selected, true), [All, scope]);
            assert_eq!(merge(&plain, &full, true, scope).unwrap(), selected);
            assert_eq!(
                merge(&full, &plain, true, scope).unwrap(),
                timeline(&remaining)
            );
            assert_eq!(merge(&selected, &plain, true, scope).unwrap(), plain);
            assert!(merge(&selected, &full, true, scope).is_err());
        }
    }

    #[test]
    fn explicit_defaults_null_and_empty_cues_are_distinct_from_absence() {
        let plain = timeline(&[]);
        for scope in PARTS {
            let mut explicit = plain.clone();
            match scope {
                Picture => explicit["clips"][0]["fadeIn"] = json!(0),
                Sound => explicit["clips"][0]["sound"] = Value::Null,
                Captions => explicit["cues"] = json!([]),
                All => unreachable!(),
            }
            assert_eq!(available(&plain, &explicit, true), [All, scope]);
            assert_eq!(merge(&plain, &explicit, true, scope).unwrap(), explicit);
            assert_eq!(merge(&explicit, &plain, true, scope).unwrap(), plain);
        }
    }

    #[test]
    fn identical_values_disable_every_scope_even_without_compatibility() {
        let now = timeline(&PARTS);
        for same_cuts in [true, false] {
            assert!(available(&now, &now, same_cuts).is_empty());
            for scope in [All, Picture, Sound, Captions] {
                assert!(merge(&now, &now, same_cuts, scope).is_err());
            }
        }
    }

    #[test]
    fn changed_take_trim_order_or_clip_count_allows_only_the_exact_publication() {
        let now = timeline(&[]);
        for change in 0..5 {
            let mut then = timeline(&PARTS);
            let clips = then["clips"].as_array_mut().unwrap();
            match change {
                0 => clips[1]["take"] = json!(A),
                1 => clips[0]["start"] = json!(1),
                2 => clips[1]["end"] = json!(5),
                3 => clips.swap(0, 1),
                _ => clips.push(timeline(&[])["clips"][1].clone()),
            }
            let same = compatible(&edit(&now), &edit(&then));
            assert!(!same);
            assert_eq!(available(&now, &then, same), [All]);
            assert_eq!(merge(&now, &then, same, All).unwrap(), then);
            for scope in PARTS {
                assert!(merge(&now, &then, same, scope).is_err());
            }
        }
    }

    #[test]
    fn variable_speed_requires_the_whole_timing_sequence_but_ignores_placement() {
        let plain = timeline(&[]);
        let mut v = plain.clone();
        v["clips"][0]["motion"] = json!([key(1, 150), key(5, 150)]);
        assert!(compatible(&edit(&plain), &edit(&v)));
        v["clips"][0]["motion"] = json!([key(0, 50), key(3, 100), key(7, 150)]);
        let a = edit(&v);
        assert!(!compatible(&a, &edit(&plain)));
        v["clips"][0]["motion"][1]["x"] = json!(25);
        assert!(compatible(&a, &edit(&v)));
        for keys in [
            json!([key(0, 50), key(4, 100), key(7, 150)]),
            json!([key(0, 50), key(3, 101), key(7, 150)]),
            json!([key(0, 50), key(7, 150)]),
        ] {
            v["clips"][0]["motion"] = keys;
            assert!(!compatible(&a, &edit(&v)));
        }
    }

    #[test]
    fn scope_uses_only_the_four_wire_names() {
        for (scope, name) in [
            (All, "all"),
            (Picture, "picture"),
            (Sound, "sound"),
            (Captions, "captions"),
        ] {
            assert_eq!(serde_json::to_value(scope).unwrap(), name);
            assert_eq!(serde_json::from_value::<Scope>(json!(name)).unwrap(), scope);
        }
        assert!(serde_json::from_value::<Scope>(json!("video")).is_err());
    }
}
