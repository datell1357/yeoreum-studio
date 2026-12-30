//! 발행본의 검토 구간을 주 영상 원본 기준으로 현재판에서 찾는다.
use super::*;
use std::collections::HashMap;

#[derive(Hash, PartialEq, Eq)]
enum Origin<'a> {
    Take(&'a str),
    Retimed(&'a str, u32, u32, Vec<(u32, u32)>),
}

fn origin(clip: &plan::Clip) -> Origin<'_> {
    // alignment와 같이 속도가 일정하거나 고정된 양 끝만 있으면 원본 시간을 쓴다.
    if clip.len() > 2 && clip.motion.windows(2).any(|k| k[0].speed != k[1].speed) {
        let keys = clip.motion.iter().map(|k| (k.at, k.speed)).collect();
        Origin::Retimed(&clip.take, clip.start, clip.end, keys)
    } else {
        Origin::Take(&clip.take)
    }
}

fn length(edit: &plan::Edit) -> Res<u32> {
    let mut total = 0;
    for clip in &edit.clips {
        if clip.start >= clip.end || clip.end > 86_400 || clip.len() > 86_400 - total {
            return Err("원본 영상 구간과 편집 길이를 확인하세요.".into());
        }
        total += clip.len();
    }
    if total == 0 {
        return Err("비교할 영상이 없습니다.".into());
    }
    Ok(total)
}

fn cuts(edit: &plan::Edit) -> impl Iterator<Item = (u32, &plan::Clip)> {
    let mut offset = 0;
    edit.clips.iter().map(move |clip| {
        let base = offset;
        offset += clip.len();
        (base, clip)
    })
}

enum Hit {
    One(u32),
    Repeated,
}

pub(super) fn locate(
    source: &plan::Edit,
    current: &plan::Edit,
    identical: bool,
    start: u32,
    end: u32,
    index: u32,
    choice: Option<u32>,
) -> Res<Value> {
    const RANGE: &str = "검토 구간과 탐색 번호를 발행본 범위 안에서 선택하세요.";
    if source.size != current.size || source.aspect != current.aspect {
        return Err("화면 크기가 같은 출력본을 선택하세요.".into());
    }
    let source_len = length(source)?;
    let current_len = length(current)?;
    if !(start..=end).contains(&index)
        || end >= source_len
        || (identical && source_len != current_len)
    {
        return Err(RANGE.into());
    }

    let mut matches = Vec::new();
    let (mut same, mut moved, mut missing, mut repeated) = (0u32, 0u32, 0u32, 0u32);
    if identical {
        matches.push(index);
        same = end - start + 1;
    } else {
        let (base, clip) = cuts(source)
            .find(|&(base, c)| base + c.len() > index)
            .ok_or(RANGE)?;
        let target = origin(clip);
        let frame = clip.start + (index - base);

        // 시간 변환 컷은 원본 시작점도 키에 포함하므로 원본 번호가 같으면 상대 위치도 같다.
        // 탐색 프레임만 출력 순서대로 모으고 나머지는 각 원본 번호에 단일 위치 또는 반복 여부만 둔다.
        let mut hits: HashMap<Origin<'_>, HashMap<u32, Hit>> = HashMap::new();
        for (base, clip) in cuts(current) {
            let key = origin(clip);
            if key == target && (clip.start..clip.end).contains(&frame) {
                matches.push(base + (frame - clip.start));
            }
            let positions = hits.entry(key).or_default();
            for (i, raw) in (base..).zip(clip.start..clip.end) {
                positions
                    .entry(raw)
                    .and_modify(|hit| *hit = Hit::Repeated)
                    .or_insert(Hit::One(i));
            }
        }

        for (base, clip) in cuts(source) {
            let from = start.max(base);
            let until = (end + 1).min(base + clip.len());
            if from >= until {
                continue;
            }
            let positions = hits.get(&origin(clip));
            for i in from..until {
                let raw = clip.start + (i - base);
                match positions.and_then(|p| p.get(&raw)) {
                    None => missing += 1,
                    Some(Hit::Repeated) => repeated += 1,
                    Some(Hit::One(j)) if *j == i => same += 1,
                    Some(Hit::One(_)) => moved += 1,
                }
            }
        }
    }

    let selected = match choice {
        Some(i) if matches.len() > 1 && matches.binary_search(&i).is_ok() => Some(i),
        Some(_) => return Err("현재판의 반복 후보 중에서 위치를 선택하세요.".into()),
        None if matches.len() == 1 => Some(matches[0]),
        None => None,
    };
    Ok(json!({
        "index": index, "currentIndex": selected, "matches": matches,
        "counts": {"same": same, "moved": moved, "missing": missing, "repeated": repeated}
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "00000000-0000-4000-8000-000000000001";
    const B: &str = "00000000-0000-4000-8000-000000000002";

    fn clip(take: &str, start: u32, end: u32) -> plan::Clip {
        plan::Clip {
            take: take.into(),
            start,
            end,
            motion: vec![],
            fade_in: 0,
            fade_out: 0,
            audio_in: 0,
            audio_out: 0,
            script: String::new(),
            captions: Default::default(),
            volume: 100,
            sound: None,
            level: 100,
            patches: vec![],
        }
    }

    fn edit(clips: Vec<plan::Clip>) -> plan::Edit {
        plan::Edit {
            clips,
            size: 480,
            aspect: "16:9".into(),
            burn: false,
            overlays: vec![],
            cues: None,
        }
    }

    fn key(at: u32, speed: u32) -> plan::Motion {
        plan::Motion {
            at,
            speed,
            x: 0,
            y: 0,
            scale: 100,
            rotation: 0,
            opacity: 100,
        }
    }

    fn counts(same: u32, moved: u32, missing: u32, repeated: u32) -> Value {
        json!({"same":same, "moved":moved, "missing":missing, "repeated":repeated})
    }

    #[test]
    fn insert_twelve_remove_eight_and_include_both_endpoints() {
        let source = edit(vec![clip(A, 0, 164)]);
        let current = edit(vec![
            clip(A, 0, 40),
            clip(B, 0, 12),
            clip(A, 40, 100),
            clip(A, 108, 164),
        ]);
        let find = |start, end, i| locate(&source, &current, false, start, end, i, None).unwrap();
        assert_eq!(
            find(0, 163, 100),
            json!({
                "index":100, "matches":[], "currentIndex":null, "counts":counts(40,116,8,0)
            })
        );
        assert_eq!(find(99, 108, 99)["currentIndex"], 111);
        assert_eq!(
            find(99, 108, 108),
            json!({
                "index":108, "matches":[112], "currentIndex":112, "counts":counts(0,2,8,0)
            })
        );
        assert_eq!(
            find(163, 163, 163),
            json!({
                "index":163, "matches":[167], "currentIndex":167, "counts":counts(0,1,0,0)
            })
        );
    }

    #[test]
    fn reordered_pieces_and_partial_reuse_require_an_actual_candidate() {
        let source = edit(vec![clip(A, 10, 18)]);
        let current = edit(vec![
            clip(A, 10, 13),
            clip(A, 16, 18),
            clip(B, 13, 14),
            clip(A, 12, 14),
        ]);
        let find = |i, choice| locate(&source, &current, false, 0, 7, i, choice);
        assert_eq!(
            find(2, None).unwrap(),
            json!({
                "index":2, "matches":[2,6], "currentIndex":null, "counts":counts(2,3,2,1)
            })
        );
        for i in [2, 6] {
            let selected = find(2, Some(i)).unwrap();
            assert_eq!(selected["currentIndex"], i);
            assert_eq!(selected["counts"], counts(2, 3, 2, 1));
        }
        assert_eq!(find(6, None).unwrap()["currentIndex"], 3);
        for (index, choice) in [(2, 1), (2, 7), (2, u32::MAX), (0, 0), (6, 3), (4, 4)] {
            assert!(find(index, Some(choice)).is_err());
        }
    }

    #[test]
    fn only_identical_fingerprints_disambiguate_repeated_cuts() {
        let source = edit(vec![clip(A, 4, 7); 2]);
        let find = |same, choice| locate(&source, &source, same, 1, 5, 4, choice);
        assert_eq!(
            find(true, None).unwrap(),
            json!({
                "index":4, "matches":[4], "currentIndex":4, "counts":counts(5,0,0,0)
            })
        );
        assert!(find(true, Some(4)).is_err());
        assert_eq!(
            find(false, None).unwrap(),
            json!({
                "index":4, "matches":[1,4], "currentIndex":null, "counts":counts(0,0,0,5)
            })
        );
        let single = edit(vec![clip(A, 4, 7)]);
        let result = locate(&source, &single, false, 0, 5, 4, None).unwrap();
        assert_eq!(result["counts"], counts(3, 3, 0, 0));
        assert_eq!(result["currentIndex"], 1);
    }

    #[test]
    fn replacements_without_common_frames_never_fall_back_to_neighbours() {
        let source = edit(vec![clip(A, 4, 7)]);
        for replacement in [clip(B, 4, 7), clip(A, 7, 10)] {
            let current = edit(vec![replacement]);
            assert_eq!(
                locate(&source, &current, false, 0, 2, 1, None).unwrap(),
                json!({
                    "index":1, "matches":[], "currentIndex":null, "counts":counts(0,0,3,0)
                })
            );
        }
    }

    #[test]
    fn effects_sound_captions_and_unchanged_timing_preserve_the_source() {
        let source = edit(vec![clip(A, 30, 38)]);
        let mut first = clip(A, 30, 36);
        first.motion = vec![key(0, 125), key(5, 125)];
        first.motion[1].x = 20;
        first.fade_in = 2;
        first.volume = 0;
        first.captions[0] = "수정".into();
        let mut last = clip(A, 36, 38);
        last.motion = vec![key(0, 75), key(1, 150)];
        let mut current = edit(vec![first, last]);
        current.burn = true;
        let result = locate(&source, &current, false, 0, 7, 6, None).unwrap();
        assert_eq!(result["counts"], counts(8, 0, 0, 0));
        assert_eq!(result["currentIndex"], 6);
    }

    #[test]
    fn retiming_requires_the_whole_source_interval_and_every_speed_key() {
        let mut cut = clip(A, 5, 11);
        cut.motion = vec![key(0, 100), key(2, 175), key(5, 100)];
        let source = edit(vec![cut.clone()]);
        cut.motion[1].scale = 150;
        let moved = edit(vec![clip(B, 0, 2), cut.clone()]);
        let result = locate(&source, &moved, false, 0, 5, 4, None).unwrap();
        assert_eq!(result["counts"], counts(0, 6, 0, 0));
        assert_eq!(result["currentIndex"], 6);

        let mut other = vec![cut; 7];
        other[0].start = 4;
        other[1].end = 12;
        other[2].motion[1].at = 3;
        other[3].motion[1].speed = 176;
        other[4].motion.insert(2, key(3, 175));
        other[5].motion.clear();
        other[6].take = B.into();
        let result = locate(&source, &edit(other), false, 0, 5, 4, None).unwrap();
        assert_eq!(result["counts"], counts(0, 0, 6, 0));
        assert_eq!(result["matches"], json!([]));
        assert!(result["currentIndex"].is_null());
    }

    #[test]
    fn invalid_ranges_are_rejected_before_lookup_even_for_the_same_edit() {
        let source = edit(vec![clip(A, 10, 14)]);
        for identical in [true, false] {
            for (start, end, index) in
                [(2, 1, 1), (1, 2, 0), (1, 2, 3), (0, 4, 1), (0, u32::MAX, 0)]
            {
                assert!(locate(&source, &source, identical, start, end, index, None).is_err());
            }
        }
        for bad in [
            edit(vec![]),
            edit(vec![clip(A, 8, 7)]),
            edit(vec![clip(A, 0, u32::MAX)]),
        ] {
            assert!(locate(&source, &bad, false, 0, 0, 0, None).is_err());
            assert!(locate(&bad, &source, false, 0, 0, 0, None).is_err());
        }
    }

    #[test]
    fn long_repeated_track_reports_each_match_in_output_order() {
        let source = edit(vec![clip(A, 0, 144); 300]);
        let mut current = source.clone();
        current.clips.insert(150, clip(A, 37, 49));
        let result = locate(&source, &current, false, 0, 43_199, 37, Some(21_600)).unwrap();
        let mut expected: Vec<u32> = (0..150).map(|i| i * 144 + 37).collect();
        expected.push(21_600);
        expected.extend((150u32..300).map(|i| i * 144 + 12 + 37));
        assert_eq!(result["matches"], json!(expected));
        assert_eq!(result["currentIndex"], 21_600);
        assert_eq!(result["counts"], counts(0, 0, 0, 43_200));
    }
}
