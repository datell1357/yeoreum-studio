//! 주 영상의 원본 프레임이 대응하는 위치에서만 두 판의 편집 설정을 대조한다.
use super::{plan, scan, Res};

const MOTION: u8 = 1;
const VIDEO_FADE: u8 = 2;
const OVERLAY: u8 = 4;
// 새긴 자막(8)은 render::compare_captions가 먼저 표시한다.
const VOLUME: u8 = 16;
const VOICE: u8 = 32;
const SOUND: u8 = 64;
const AUDIO_FADE: u8 = 128;
const MISMATCH: &str = "두 편집판의 프레임 수와 대조 위치가 일치하지 않습니다.";

struct Frame<'a> {
    clip: &'a plan::Clip,
    local: u32,
    at: u32,
    overlays: &'a [plan::Overlay],
}

fn frames(edit: &plan::Edit) -> impl Iterator<Item = Frame<'_>> {
    let positions = edit
        .clips
        .iter()
        .flat_map(|clip| (0..clip.len()).map(move |local| (clip, local)));
    positions.zip(0..).map(move |((clip, local), at)| Frame {
        clip,
        local,
        at,
        overlays: &edit.overlays,
    })
}

#[derive(PartialEq, Eq)]
enum Fade {
    None,
    In(u32, u32),
    Out(u32, u32),
}

#[derive(PartialEq, Eq)]
enum Voice<'a> {
    Recording(&'a str),
    Reading(&'a str),
}

impl Frame<'_> {
    // 다섯 보간값은 분모를 공유한다. 속도는 원본 정렬 단계에서 이미 반영했다.
    fn motion(&self) -> ([i64; 5], i64) {
        let values = |k: &plan::Motion| {
            [
                i64::from(k.x),
                i64::from(k.y),
                i64::from(k.scale),
                i64::from(k.rotation),
                i64::from(k.opacity),
            ]
        };
        let keys = &self.clip.motion;
        let (left, right) = keys.split_at(keys.partition_point(|k| k.at <= self.local));
        match (left.last(), right.first()) {
            (None, None) => ([0, 0, 100, 0, 100], 1),
            (Some(key), None) | (None, Some(key)) => (values(key), 1),
            (Some(a), Some(b)) => {
                let before = i64::from(self.local - a.at);
                let after = i64::from(b.at - self.local);
                let (a, b) = (values(a), values(b));
                (
                    std::array::from_fn(|i| a[i] * after + b[i] * before),
                    before + after,
                )
            }
        }
    }

    fn fade(&self, fade_in: u32, fade_out: u32) -> Fade {
        let out_start = self.clip.len() - fade_out;
        if self.local < fade_in {
            Fade::In(fade_in, self.local)
        } else if self.local >= out_start {
            Fade::Out(fade_out, self.local - out_start)
        } else {
            Fade::None
        }
    }

    fn overlay(&self) -> Option<(&str, u32, i32, i32, u32, u32)> {
        // 겹침 영상끼리 구간은 겹치지 않지만 배열 순서는 시간순이 아닐 수 있다.
        self.overlays.iter().find_map(|o| {
            let source = o.start + self.at.checked_sub(o.at)?;
            (source < o.end).then_some((o.take.as_str(), source, o.x, o.y, o.scale, o.opacity))
        })
    }

    fn patch(&self) -> Option<(Voice<'_>, u32, u32)> {
        let source = self.clip.start + self.local;
        let p = self
            .clip
            .patches
            .iter()
            .find(|p| (p.start..p.end).contains(&source))?;
        let voice = match &p.sound {
            Some(sound) => Voice::Recording(&sound.hash),
            None => Voice::Reading(p.reading.trim()),
        };
        Some((voice, p.end - p.start, source - p.start))
    }

    fn sound(&self) -> Option<(&str, u8, u32)> {
        self.clip
            .sound
            .as_ref()
            .map(|s| (s.hash.as_str(), self.clip.level, self.local))
    }

    fn differences(&self, other: &Self) -> u8 {
        let (a, b) = (self.clip, other.clip);
        let mut bits = 0;
        let (left, left_den) = self.motion();
        let (right, right_den) = other.motion();
        // 검증된 각도와 컷 길이에서 교차곱의 절댓값은 360 × 14,400² 이하다.
        if left.map(|v| v * right_den) != right.map(|v| v * left_den) {
            bits |= MOTION;
        }
        if self.fade(a.fade_in, a.fade_out) != other.fade(b.fade_in, b.fade_out) {
            bits |= VIDEO_FADE;
        }
        if self.overlay() != other.overlay() {
            bits |= OVERLAY;
        }
        if a.volume != b.volume {
            bits |= VOLUME;
        }
        if self.patch() != other.patch() {
            bits |= VOICE;
        }
        if self.sound() != other.sound() {
            bits |= SOUND;
        }
        if self.fade(a.audio_in, a.audio_out) != other.fade(b.audio_in, b.audio_out) {
            bits |= AUDIO_FADE;
        }
        bits
    }
}

/// 두 판의 시간을 독립적으로 진행하며 기존 자막 사유에 편집 사유를 더한다.
pub(super) fn mark(
    current: &plan::Edit,
    prior: &plan::Edit,
    masks: &[u8],
    reasons: &mut [u8],
) -> Res<()> {
    if masks.len() != reasons.len() {
        return Err(MISMATCH.into());
    }
    let (mut a, mut b) = (frames(current), frames(prior));
    for (&mask, reason) in masks.iter().zip(reasons) {
        match mask {
            scan::CURRENT_ONLY => {
                a.next().ok_or(MISMATCH)?;
            }
            scan::PRIOR_ONLY => {
                b.next().ok_or(MISMATCH)?;
            }
            _ => {
                let left = a.next().ok_or(MISMATCH)?;
                let right = b.next().ok_or(MISMATCH)?;
                *reason |= left.differences(&right);
            }
        }
    }
    if a.next().is_some() || b.next().is_some() {
        return Err(MISMATCH.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(ranges: &[(u32, u32)]) -> plan::Edit {
        plan::Edit {
            clips: ranges
                .iter()
                .map(|&(start, end)| plan::Clip {
                    take: "00000000-0000-4000-8000-000000000001".into(),
                    start,
                    end,
                    motion: vec![],
                    fade_in: 0,
                    fade_out: 0,
                    audio_in: 0,
                    audio_out: 0,
                    script: "여름".into(),
                    captions: Default::default(),
                    volume: 100,
                    sound: None,
                    level: 100,
                    patches: vec![],
                })
                .collect(),
            overlays: vec![],
            cues: None,
            aspect: "16:9".into(),
            size: 480,
            burn: false,
        }
    }

    fn key(at: u32, x: i32) -> plan::Motion {
        plan::Motion {
            at,
            x,
            y: 0,
            scale: 100,
            rotation: 0,
            opacity: 100,
            speed: 100,
        }
    }

    fn layer(at: u32, start: u32, end: u32) -> plan::Overlay {
        plan::Overlay {
            take: "00000000-0000-4000-8000-000000000002".into(),
            at,
            start,
            end,
            x: 5,
            y: -3,
            scale: 60,
            opacity: 70,
        }
    }

    fn patch(start: u32, end: u32) -> plan::Patch {
        plan::Patch {
            start,
            end,
            word: "여름".into(),
            reading: "여름".into(),
            sound: None,
        }
    }

    fn sound(digit: &str) -> plan::Sound {
        plan::Sound {
            rel: "소리.wav".into(),
            hash: digit.repeat(64),
        }
    }

    fn marked(current: &plan::Edit, prior: &plan::Edit, masks: &[u8]) -> Vec<u8> {
        let mut reasons = vec![0; masks.len()];
        mark(current, prior, masks, &mut reasons).unwrap();
        reasons
    }

    #[test]
    fn all_seven_reasons_accumulate_with_caption_marks() {
        let prior = edit(&[(20, 23)]);
        let mut current = prior.clone();
        let clip = &mut current.clips[0];
        clip.motion.push(key(1, -1));
        clip.fade_in = 2;
        clip.volume = 0;
        clip.patches.push(patch(20, 22));
        clip.sound = Some(sound("a"));
        clip.audio_in = 1;
        current.overlays.push(layer(0, 5, 6));
        let mut reasons = [8, 0, 8];
        mark(&current, &prior, &[0, 31, 0], &mut reasons).unwrap();
        assert_eq!(reasons, [255, 115, 89]);
    }

    #[test]
    fn motion_holds_both_ends_and_compares_fractions_across_redundant_keys() {
        let plain = edit(&[(10, 19)]);
        let mut prior = plain.clone();
        prior.clips[0].motion = vec![key(1, -1), key(7, 1)];
        let mut current = prior.clone();
        current.clips[0].motion.insert(1, key(4, 0));
        assert_eq!(marked(&current, &prior, &[0; 9]), [0; 9]);
        assert_eq!(
            marked(&current, &plain, &[0; 9]),
            [1, 1, 1, 1, 0, 1, 1, 1, 1]
        );
    }

    #[test]
    fn long_ramps_distinguish_subpixel_differences_without_rounding() {
        let mut prior = edit(&[(0, 14_400)]);
        prior.clips[0].motion = vec![
            plan::Motion {
                rotation: -360,
                ..key(0, 0)
            },
            plan::Motion {
                rotation: -359,
                ..key(14_399, 0)
            },
        ];
        let mut current = prior.clone();
        current.clips[0].motion[1].at -= 1;
        let reasons = marked(&current, &prior, &[0; 14_400]);
        assert_eq!((reasons[0], reasons[14_399]), (0, 0));
        assert!(reasons[1..14_399].iter().all(|&r| r == 1));
    }

    #[test]
    fn default_pose_and_constant_speed_are_neutral() {
        let plain = edit(&[(0, 3)]);
        let mut current = plain.clone();
        let mut k = key(1, 0);
        k.speed = 200;
        current.clips[0].motion.push(k.clone());
        assert_eq!(marked(&current, &plain, &[31; 3]), [0; 3]);
        for changed in [
            plan::Motion { y: -1, ..k },
            plan::Motion { scale: 101, ..k },
            plan::Motion { rotation: -1, ..k },
            plan::Motion { opacity: 99, ..k },
        ] {
            current.clips[0].motion[0] = changed;
            assert_eq!(marked(&current, &plain, &[0; 3]), [1; 3]);
        }
    }

    #[test]
    fn fades_compare_direction_length_and_position_only_inside_their_ranges() {
        let plain = edit(&[(0, 8)]);
        let mut prior = plain.clone();
        let c = &mut prior.clips[0];
        c.fade_in = 2;
        c.fade_out = 3;
        c.audio_in = 1;
        c.audio_out = 2;
        assert_eq!(
            marked(&prior, &plain, &[0; 8]),
            [130, 2, 0, 0, 0, 2, 130, 130]
        );
        let mut current = prior.clone();
        current.clips[0].fade_out = 2;
        current.clips[0].audio_in = 2;
        assert_eq!(
            marked(&current, &prior, &[0; 8]),
            [128, 128, 0, 0, 0, 2, 2, 2]
        );
        current = prior.clone();
        current.clips[0].start = 1;
        assert_eq!(
            marked(&current, &prior, &[64, 0, 0, 0, 0, 0, 0, 0]),
            [0, 130, 2, 0, 0, 0, 0, 0]
        );

        let mut a = edit(&[(5, 6)]);
        let mut b = a.clone();
        a.clips[0].fade_in = 1;
        b.clips[0].fade_out = 1;
        assert_eq!(marked(&a, &b, &[0]), [2]);
    }

    #[test]
    fn gaps_advance_only_the_present_clock_across_splits_and_unsorted_overlays() {
        let mut prior = edit(&[(10, 16)]);
        prior.overlays.push(layer(1, 30, 35));
        prior.clips[0].patches.push(patch(12, 14));
        let mut current = edit(&[(10, 12), (50, 52), (12, 14), (15, 16)]);
        current.clips[1].volume = 0;
        current.clips[2].patches.push(patch(12, 14));
        current.overlays = vec![layer(6, 34, 35), layer(1, 30, 31), layer(4, 31, 33)];
        let masks = [31, 1, 32, 32, 2, 4, 64, 16];
        assert_eq!(marked(&current, &prior, &masks), [0; 8]);
        current.overlays[0].opacity = 0;
        current.overlays[2] = layer(4, 30, 32);
        assert_eq!(marked(&current, &prior, &masks), [0, 0, 0, 0, 4, 4, 0, 4]);
    }

    #[test]
    fn voice_uses_trimmed_reading_or_recording_hash_and_ignores_notes_and_paths() {
        let mut prior = edit(&[(10, 16)]);
        let mut recorded = patch(14, 16);
        recorded.sound = Some(sound("a"));
        prior.clips[0].patches = vec![patch(11, 13), recorded];
        let mut current = prior.clone();
        let clip = &mut current.clips[0];
        clip.script = "여름 대본 수정".into();
        clip.patches[0].word = "대본".into();
        clip.patches[0].reading = "  여름 ".into();
        clip.patches[1].reading = "다른 설명".into();
        clip.patches[1].sound.as_mut().unwrap().rel = "변경.wav".into();
        assert_eq!(marked(&current, &prior, &[0; 6]), [0; 6]);
        current.clips[0].patches[0].reading = "겨울".into();
        current.clips[0].patches[1].sound = Some(sound("b"));
        assert_eq!(marked(&current, &prior, &[0; 6]), [0, 32, 32, 0, 32, 32]);
    }

    #[test]
    fn moving_or_extending_a_patch_marks_the_overlap_too() {
        let mut prior = edit(&[(10, 16)]);
        prior.clips[0].patches.push(patch(11, 14));
        for start in [11, 12] {
            let mut current = prior.clone();
            current.clips[0].patches[0] = patch(start, 15);
            assert_eq!(marked(&current, &prior, &[0; 6]), [0, 32, 32, 32, 32, 0]);
        }
    }

    #[test]
    fn additional_sound_uses_content_level_and_clip_playback_position() {
        let mut prior = edit(&[(10, 16)]);
        let mut current = edit(&[(10, 13), (13, 16)]);
        current.clips[1].level = 0;
        assert_eq!(marked(&current, &prior, &[0; 6]), [0; 6]);
        prior.clips[0].sound = Some(sound("a"));
        for clip in &mut current.clips {
            clip.sound = Some(plan::Sound {
                rel: "새 이름.wav".into(),
                ..sound("a")
            });
            clip.level = 100;
        }
        assert_eq!(marked(&current, &prior, &[0; 6]), [0, 0, 0, 64, 64, 64]);
        current.clips[0].level = 99;
        assert_eq!(marked(&current, &prior, &[0; 6]), [64; 6]);
        current.clips[0].level = 100;
        current.clips[0].sound = Some(sound("b"));
        assert_eq!(marked(&current, &prior, &[0; 6]), [64; 6]);
    }

    #[test]
    fn unrelated_tracks_have_no_reasons_and_incomplete_clocks_fail() {
        let mut current = edit(&[(0, 2)]);
        current.clips[0].volume = 0;
        let prior = edit(&[(2, 3)]);
        assert_eq!(marked(&current, &prior, &[64, 32, 32]), [0; 3]);
        assert!(mark(&current, &prior, &[64, 32, 32], &mut [0; 2]).is_err());
        assert!(mark(&current, &prior, &[64, 32], &mut [0; 2]).is_err());
        assert!(mark(&current, &prior, &[64, 32, 32, 32], &mut [0; 4]).is_err());
        assert!(mark(&current, &prior, &[32, 32], &mut [0; 2]).is_err());
    }
}
