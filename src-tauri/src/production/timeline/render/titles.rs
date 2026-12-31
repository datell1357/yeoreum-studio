//! One absolute cue list for both SRT and the offscreen text renderer.
use super::*;
use std::{
    collections::BTreeMap,
    ffi::{c_char, CString},
    fmt::Write as _,
};

const LANGS: [&str; 3] = ["ko", "en", "ja"];
pub(super) type Title<'a> = (u32, [&'a str; 3]);

struct Line<'a> {
    start: u32,
    end: u32,
    text: &'a str,
}

// Only derive intervals from a timeline after proving it produces exactly the
// SRT bytes in the verified file list, including the absence of a language.
type Captions<'a> = (&'a plan::Edit, &'a Path, &'a [String]);

fn verified_titles<'a>(source: Captions<'a>) -> Res<Vec<Title<'a>>> {
    Ok(verified_tracks(source)?.states(0, source.0.frames()))
}

pub(in crate::production::timeline) fn check_subtitles(source: Captions<'_>) -> Res<()> {
    verified_tracks(source).map(|_| ())
}

fn verified_tracks<'a>((edit, movie, names): Captions<'a>) -> Res<Tracks<'a>> {
    let tracks = Tracks::new(edit)?;
    for (language, lines) in LANGS.iter().zip(&tracks.0) {
        let name = format!("자막.{language}.srt");
        if names.contains(&name) == lines.is_empty() {
            return Err(TAMPER.into());
        }
        if !lines.is_empty() {
            let path = resolve(movie.parent().ok_or(DENIED)?, &name)?;
            if read_blob(&path, 4 << 20)? != srt(lines).as_bytes() {
                return Err(TAMPER.into());
            }
        }
    }
    Ok(tracks)
}

pub(in crate::production::timeline) fn captions_at(edit: &plan::Edit, index: u32) -> Res<Value> {
    let tracks = Tracks::new(edit)?;
    let cues = tracks.states(index, index + 1);
    let [ko, en, ja] = cues.first().map_or([""; 3], |row| row.1);
    Ok(json!({"ko":ko,"en":en,"ja":ja}))
}

pub(in crate::production::timeline) fn compare_captions(
    current: Captions<'_>,
    prior: Captions<'_>,
    masks: &mut [u8],
) -> Res<Vec<u8>> {
    let burn = (current.0.burn, prior.0.burn);
    let a = verified_titles(current)?;
    let b = verified_titles(prior)?;
    Ok(apply_marks(&a, &b, masks, burn))
}

// Keep file subtitles independent of the visible text baked into each picture.
fn apply_marks(a: &[Title<'_>], b: &[Title<'_>], masks: &mut [u8], burn: (bool, bool)) -> Vec<u8> {
    use super::super::scan::{CURRENT_ONLY, PRIOR_ONLY};
    // Advance each subtitle clock only when its movie supplies a frame.
    let (mut left, mut right) = ([""; 3], [""; 3]);
    let (mut a, mut b) = (a.iter().peekable(), b.iter().peekable());
    let (mut i, mut j) = (0, 0);
    let mut reasons = vec![0; masks.len()];
    for (mask, reason) in masks.iter_mut().zip(&mut reasons) {
        if *mask != PRIOR_ONLY {
            if let Some((_, text)) = a.next_if(|s| s.0 == i) {
                left = *text;
            }
            i += 1;
        }
        if *mask != CURRENT_ONLY {
            if let Some((_, text)) = b.next_if(|s| s.0 == j) {
                right = *text;
            }
            j += 1;
        }
        if matches!(*mask, CURRENT_ONLY | PRIOR_ONLY) {
            continue;
        }
        let baked = |on, lines| if on { lines } else { [""; 3] };
        if baked(burn.0, left) != baked(burn.1, right) {
            *reason = 8;
        }
        for (language, (x, y)) in left.iter().zip(&right).enumerate() {
            if x != y {
                *mask |= 4 << language;
            }
        }
    }
    reasons
}

#[cfg(test)]
mod compare_tests {
    use super::*;

    #[test]
    fn different_clocks_carry_text_over_gaps_without_marking_a_missing_side() {
        let a = [(1, ["가", "", ""]), (3, ["", "", "字"])];
        let b = [(0, ["가", "", ""]), (2, ["", "A", ""])];
        let mut flags = [32, 32, 1, 64, 2];
        let baked = apply_marks(&a, &b, &mut flags, (true, true));
        assert_eq!(flags, [32, 32, 1, 64, 26]);
        assert_eq!(baked, [0, 0, 0, 0, 8]);
    }

    #[test]
    fn burn_only_changes_with_painted_text_even_when_srt_matches() {
        let a = [(1, ["", "A", ""]), (3, [""; 3])];
        let mut flags = [0; 4];
        for mode in [(true, false), (false, true)] {
            assert_eq!(apply_marks(&a, &a, &mut flags, mode), [0, 8, 8, 0]);
            assert_eq!(flags, [0; 4]);
        }
    }

    #[test]
    fn marks_half_open_language_ranges_without_losing_picture_or_audio() {
        let a = [
            (0, ["가", "A", ""]),
            (1, ["가", "A", "字"]),
            (3, ["", "A", ""]),
        ];
        let b = [
            (0, ["", "A", ""]),
            (2, ["가", "", "字"]),
            (3, ["", "A", "字"]),
        ];
        let mut flags = [1, 2, 3, 0];
        assert_eq!(apply_marks(&a, &b, &mut flags, (false, false)), [0; 4]);
        assert_eq!(flags, [5, 22, 11, 16]);
        let mut same = [0; 4];
        assert_eq!(apply_marks(&a, &a, &mut same, (true, true)), [0; 4]);
        assert_eq!(same, [0; 4]);
    }
}

#[derive(Default)]
pub(super) struct Tracks<'a>([Vec<Line<'a>>; 3]);

impl<'a> Tracks<'a> {
    pub(super) fn new(edit: &'a plan::Edit) -> Res<Self> {
        let mut tracks = Self::default();
        if let Some(cues) = &edit.cues {
            for cue in cues {
                let lang = LANGS
                    .iter()
                    .position(|&lang| lang == cue.lang)
                    .ok_or(INVALID)?;
                tracks.0[lang].push(Line {
                    start: cue.start,
                    end: cue.end,
                    text: &cue.text,
                });
            }
            for track in &mut tracks.0 {
                track.sort_unstable_by_key(|cue| cue.start);
            }
        } else {
            let mut start = 0u32;
            for clip in &edit.clips {
                let end = start.checked_add(clip.len()).ok_or(INVALID)?;
                for (track, text) in tracks.0.iter_mut().zip(&clip.captions) {
                    let text = text.trim();
                    if !text.is_empty() {
                        track.push(Line { start, end, text });
                    }
                }
                start = end;
            }
        }
        Ok(tracks)
    }

    // Record only changes to the three visible lines. Blank states explicitly
    // clear the preceding PNG. Cues spanning a cut resume on local frame zero.
    pub(super) fn states(&self, start: u32, end: u32) -> Vec<Title<'a>> {
        let mut changes = BTreeMap::<u32, [Option<&str>; 3]>::new();
        for (lang, track) in self.0.iter().enumerate() {
            let first = track.partition_point(|c| c.end <= start);
            for c in track[first..].iter().take_while(|c| c.start < end) {
                changes.entry(c.start.saturating_sub(start)).or_default()[lang] = Some(c.text);
                if c.end < end {
                    changes.entry(c.end - start).or_default()[lang] = Some("");
                }
            }
        }
        let mut visible = [""; 3];
        let mut states = Vec::with_capacity(changes.len());
        for (at, changes) in changes {
            let previous = visible;
            for (line, change) in visible.iter_mut().zip(changes) {
                if let Some(text) = change {
                    *line = text;
                }
            }
            if visible != previous {
                states.push((at, visible));
            }
        }
        states
    }
}

pub(in crate::production::timeline) fn stamp(frame: u32) -> String {
    let ms = (u64::from(frame) * 1000 + 12) / 24;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3600000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

fn srt(track: &[Line<'_>]) -> String {
    let mut s = String::new();
    for (i, c) in track.iter().enumerate() {
        write!(
            s,
            "{}\r\n{} --> {}\r\n",
            i + 1,
            stamp(c.start),
            stamp(c.end)
        )
        .expect("writing to String");
        for line in c.text.lines() {
            s.push_str(line);
            s.push_str("\r\n");
        }
        s.push_str("\r\n");
    }
    s
}

pub(super) fn write(plan: &Plan, path: &Path) -> Res<Vec<String>> {
    let tracks = Tracks::new(&plan.edit)?;
    let mut files = Vec::new();
    for (lang, track) in LANGS.into_iter().zip(tracks.0) {
        if !track.is_empty() {
            let name = format!("자막.{lang}.srt");
            write_new(&path.join(&name), srt(&track).as_bytes())?;
            files.push(name);
        }
    }
    Ok(files)
}

extern "C" {
    fn ys_caption(
        path: *const c_char,
        width: i32,
        height: i32,
        ko: *const c_char,
        en: *const c_char,
        ja: *const c_char,
    ) -> i32;
}

pub(super) fn caption(path: &Path, width: u32, height: u32, cues: &[&str; 3]) -> Res<()> {
    let p = CString::new(path.to_str().ok_or(DENIED)?).map_err(msg)?;
    let [ko, en, ja] = cues.map(CString::new);
    let (ko, en, ja) = (ko.map_err(msg)?, en.map_err(msg)?, ja.map_err(msg)?);
    let width = i32::try_from(width).map_err(msg)?;
    let height = i32::try_from(height).map_err(msg)?;
    // SAFETY: All four NUL-terminated strings live through the synchronous
    // ImageIO call. The native renderer checks the bitmap dimensions.
    let code = unsafe {
        ys_caption(
            p.as_ptr(),
            width,
            height,
            ko.as_ptr(),
            en.as_ptr(),
            ja.as_ptr(),
        )
    };
    match code {
        1 => Ok(()),
        -1 => Err("안전 영역에 비해 자막이 깁니다. 문장을 줄이거나 SRT로만 출력하세요.".into()),
        _ => Err("자막을 배치할 수 없습니다.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subtitle_time_uses_absolute_frames() {
        assert_eq!(stamp(1), "00:00:00,042");
        assert_eq!(stamp(23), "00:00:00,958");
        assert_eq!(stamp(86400), "01:00:00,000");
    }

    #[test]
    fn independent_cue_crosses_cut_and_blanks_at_exclusive_end() {
        let mut edit = super::super::tests::edit(&[48, 24, 92]);
        edit.cues = Some(
            serde_json::from_value(json!([
                {"lang":"ko","start":60,"end":80,"text":"한 구절만"}
            ]))
            .unwrap(),
        );
        let tracks = Tracks::new(&edit).unwrap();
        assert_eq!(edit.frames(), 164);
        assert_eq!(edit.clips.len(), 3);
        assert_eq!(
            srt(&tracks.0[0]),
            "1\r\n00:00:02,500 --> 00:00:03,333\r\n한 구절만\r\n\r\n"
        );
        assert!(tracks.states(0, 48).is_empty());
        assert_eq!(tracks.states(48, 72), [(12, ["한 구절만", "", ""])]);
        assert_eq!(
            tracks.states(72, 164),
            [(0, ["한 구절만", "", ""]), (8, ["", "", ""])]
        );
    }

    #[test]
    fn explicit_empty_cues_replace_all_legacy_captions() {
        let mut edit = super::super::tests::edit(&[1, 23]);
        edit.clips[1].captions[0] = "첫 줄".into();
        let old = Tracks::new(&edit).unwrap();
        assert_eq!(
            srt(&old.0[0]),
            "1\r\n00:00:00,042 --> 00:00:01,000\r\n첫 줄\r\n\r\n"
        );
        edit.cues = Some(vec![]);
        let empty = Tracks::new(&edit).unwrap();
        assert!(empty.0.iter().all(Vec::is_empty));
        assert!(empty.states(0, 24).is_empty());
    }

    #[test]
    fn contiguous_and_concurrent_cues_keep_newlines_and_separate_srt_numbers() {
        let mut edit = super::super::tests::edit(&[24]);
        edit.cues = Some(
            serde_json::from_value(json!([
                {"lang":"ko","start":12,"end":24,"text":"둘"},
                {"lang":"ja","start":11,"end":13,"text":"一"},
                {"lang":"en","start":0,"end":1,"text":"A\nB"},
                {"lang":"ko","start":0,"end":12,"text":"하나"}
            ]))
            .unwrap(),
        );
        let tracks = Tracks::new(&edit).unwrap();
        assert_eq!(
            tracks.states(0, 24),
            [
                (0, ["하나", "A\nB", ""]),
                (1, ["하나", "", ""]),
                (11, ["하나", "", "一"]),
                (12, ["둘", "", "一"]),
                (13, ["둘", "", ""])
            ]
        );
        assert_eq!(
            srt(&tracks.0[1]),
            "1\r\n00:00:00,000 --> 00:00:00,042\r\nA\r\nB\r\n\r\n"
        );
        assert!(srt(&tracks.0[0]).ends_with("2\r\n00:00:00,500 --> 00:00:01,000\r\n둘\r\n\r\n"));
    }
}
