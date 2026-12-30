//! Align verified primary video tracks in output order, independently of their effects.
use super::{plan, Res};
use std::collections::HashMap;

/// A maximal run of matched frames or frames present in just one output.
#[derive(Debug, Clone, Copy, serde::Serialize, PartialEq, Eq)]
pub(super) struct Span {
    pub current: Option<u32>,
    pub prior: Option<u32>,
    pub length: u32,
}

#[derive(Hash, PartialEq, Eq)]
enum Source<'a> {
    Take(&'a str),
    Retimed(&'a str, u32, u32, Vec<(u32, u32)>),
}

// Intern the full source description once per cut, never a lossy digest.
type Frame = (usize, u32);

fn track<'a>(
    edit: &'a plan::Edit,
    sources: &mut HashMap<Source<'a>, usize>,
) -> Res<(Vec<Frame>, bool)> {
    let mut ranges = Vec::with_capacity(edit.clips.len());
    let mut count = 0u32;
    for clip in &edit.clips {
        if clip.start >= clip.end || clip.end > 14_400 || clip.len() > 86_400 - count {
            return Err("원본 영상 구간과 편집 길이를 확인하세요.".into());
        }
        count += clip.len();
        ranges.push((clip.take.as_str(), clip.start, clip.end));
    }
    if count == 0 {
        return Err("비교할 영상이 없습니다.".into());
    }
    // Detect reuse within this output before trimming common ends. Touching
    // half-open ranges are ordinary splits, even if one has motion keys.
    ranges.sort_unstable();
    let repeated = ranges
        .windows(2)
        .any(|p| p[0].0 == p[1].0 && p[1].1 < p[0].2);

    let mut frames = Vec::with_capacity(count as usize);
    for clip in &edit.clips {
        // Same identity cases as render::motion::speed_pts. A constant weight
        // preserves timestamps, as do the two pinned endpoints of a short cut.
        let variable = clip.len() > 2 && clip.motion.windows(2).any(|k| k[0].speed != k[1].speed);
        let (source, start) = if variable {
            let keys = clip.motion.iter().map(|k| (k.at, k.speed)).collect();
            (Source::Retimed(&clip.take, clip.start, clip.end, keys), 0)
        } else {
            (Source::Take(&clip.take), clip.start)
        };
        let next = sources.len();
        let id = *sources.entry(source).or_insert(next);
        frames.extend((start..start + clip.len()).map(|frame| (id, frame)));
    }
    Ok((frames, repeated))
}

/// LCS lengths against every prefix of the columns. Each bit of the row is
/// the increment over the preceding column. Store only nonzero mask words
/// per symbol, so even an all-distinct track needs linear space.
fn scores<'a>(
    rows: impl Iterator<Item = &'a Frame>,
    columns: impl ExactSizeIterator<Item = &'a Frame>,
) -> Vec<u32> {
    let n = columns.len();
    let mut masks: HashMap<Frame, Vec<(usize, u64)>> = HashMap::new();
    for (i, &frame) in columns.enumerate() {
        let blocks = masks.entry(frame).or_default();
        let word = i / 64;
        let bit = 1u64 << (i % 64);
        if let Some(last) = blocks.last_mut().filter(|block| block.0 == word) {
            last.1 |= bit;
        } else {
            blocks.push((word, bit));
        }
    }

    let mut row = vec![0u64; n.div_ceil(64)];
    let mut mask = vec![0u64; row.len()];
    for frame in rows {
        let Some(blocks) = masks.get(frame) else {
            continue;
        };
        for &(word, bits) in blocks {
            mask[word] = bits;
        }
        // X = row | mask, Y = (row << 1) | 1, row = X & !(X - Y).
        // Both the shift and the subtraction cross word boundaries.
        let mut shift = 1;
        let mut borrow = false;
        for (state, &bits) in row.iter_mut().zip(&mask) {
            let x = *state | bits;
            let y = (*state << 1) | shift;
            shift = *state >> 63;
            let (diff, b1) = x.overflowing_sub(y);
            let (diff, b2) = diff.overflowing_sub(u64::from(borrow));
            borrow = b1 || b2;
            *state = x & !diff;
        }
        for &(word, _) in blocks {
            mask[word] = 0;
        }
    }
    let mut lengths = Vec::with_capacity(n + 1);
    lengths.push(0);
    let mut length = 0;
    for i in 0..n {
        length += ((row[i / 64] >> (i % 64)) & 1) as u32;
        lengths.push(length);
    }
    lengths
}

// Hirschberg split. Prefer the largest prior prefix on ties. Returning the
// split alone releases both rows before descending into either half.
fn split(left: &[Frame], right: &[Frame], prior: &[Frame]) -> Option<usize> {
    let front = scores(left.iter(), prior.iter());
    let back = scores(right.iter().rev(), prior.iter().rev());
    front
        .into_iter()
        .zip(back.into_iter().rev())
        .enumerate()
        .map(|(i, (a, b))| (a + b, i))
        .max()
        .filter(|&(length, _)| length > 0)
        .map(|(_, i)| i)
}

#[derive(Default)]
struct Alignment {
    spans: Vec<Span>,
    current: usize,
    prior: usize,
}

impl Alignment {
    // Emit gaps only between actual matches, never at artificial split points.
    fn advance(&mut self, current: usize, prior: usize, length: usize) {
        if prior > self.prior {
            self.spans.push(Span {
                current: None,
                prior: Some(self.prior as u32),
                length: (prior - self.prior) as u32,
            });
        }
        if current > self.current {
            self.spans.push(Span {
                current: Some(self.current as u32),
                prior: None,
                length: (current - self.current) as u32,
            });
        }
        if length > 0 {
            if let Some(last) = self
                .spans
                .last_mut()
                .filter(|s| s.current.is_some() && s.prior.is_some())
            {
                last.length += length as u32;
            } else {
                self.spans.push(Span {
                    current: Some(current as u32),
                    prior: Some(prior as u32),
                    length: length as u32,
                });
            }
        }
        self.current = current + length;
        self.prior = prior + length;
    }

    fn visit(&mut self, a: &[Frame], b: &[Frame], i: usize, j: usize) {
        let prefix = a.iter().zip(b).take_while(|(x, y)| x == y).count();
        if prefix > 0 {
            self.advance(i, j, prefix);
        }
        let (a, b) = (&a[prefix..], &b[prefix..]);
        let (i, j) = (i + prefix, j + prefix);
        let suffix = a
            .iter()
            .rev()
            .zip(b.iter().rev())
            .take_while(|(x, y)| x == y)
            .count();
        let (a, b) = (&a[..a.len() - suffix], &b[..b.len() - suffix]);
        match (a, b) {
            ([], _) | (_, []) => {}
            ([x], _) => {
                if let Some(k) = b.iter().position(|y| x == y) {
                    self.advance(i, j + k, 1);
                }
            }
            (_, [y]) => {
                if let Some(k) = a.iter().position(|x| x == y) {
                    self.advance(i + k, j, 1);
                }
            }
            _ => {
                let (left, right) = a.split_at(a.len() / 2);
                if let Some(k) = split(left, right, b) {
                    self.visit(left, &b[..k], i, j);
                    self.visit(right, &b[k..], i + left.len(), j + k);
                }
            }
        }
        if suffix > 0 {
            self.advance(i + a.len(), j + b.len(), suffix);
        }
    }

    fn runs(a: &[Frame], b: &[Frame]) -> Vec<Span> {
        let mut result = Self::default();
        result.visit(a, b, 0, 0);
        result.advance(a.len(), b.len(), 0);
        result.spans
    }
}

/// Return the ordered runs and whether either output reused a source range.
pub(super) fn align(current: &plan::Edit, prior: &plan::Edit) -> Res<(Vec<Span>, bool)> {
    if current.size != prior.size || current.aspect != prior.aspect {
        return Err("화면 크기가 같은 출력본을 선택하세요.".into());
    }
    let mut sources = HashMap::new();
    let (a, repeated_a) = track(current, &mut sources)?;
    let (b, repeated_b) = track(prior, &mut sources)?;
    Ok((Alignment::runs(&a, &b), repeated_a || repeated_b))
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

    fn run(current: Option<u32>, prior: Option<u32>, length: u32) -> Span {
        Span {
            current,
            prior,
            length,
        }
    }

    #[test]
    fn insert_twelve_remove_eight_and_reverse() {
        let prior = edit(vec![clip(A, 0, 164)]);
        let current = edit(vec![
            clip(A, 0, 40),
            clip(B, 0, 12),
            clip(A, 40, 100),
            clip(A, 108, 164),
        ]);
        let (spans, repeated) = align(&current, &prior).unwrap();
        assert!(!repeated);
        assert_eq!(
            spans,
            [
                run(Some(0), Some(0), 40),
                run(Some(40), None, 12),
                run(Some(52), Some(40), 60),
                run(None, Some(100), 8),
                run(Some(112), Some(108), 56),
            ]
        );
        assert_eq!(spans.iter().map(|s| s.length).sum::<u32>(), 176);
        let reverse: Vec<_> = spans
            .iter()
            .map(|s| run(s.prior, s.current, s.length))
            .collect();
        assert_eq!(align(&prior, &current).unwrap(), (reverse, false));
    }

    #[test]
    fn unmatched_ends_and_replacement_keep_prior_first() {
        let prior = edit(vec![clip(A, 0, 12)]);
        let current = edit(vec![
            clip(B, 0, 2),
            clip(A, 2, 5),
            clip(B, 2, 3),
            clip(A, 6, 10),
            clip(B, 3, 5),
        ]);
        assert_eq!(
            align(&current, &prior).unwrap().0,
            [
                run(None, Some(0), 2),
                run(Some(0), None, 2),
                run(Some(2), Some(2), 3),
                run(None, Some(5), 1),
                run(Some(5), None, 1),
                run(Some(6), Some(6), 4),
                run(None, Some(10), 2),
                run(Some(10), None, 2),
            ]
        );
    }

    #[test]
    fn unrelated_sources_keep_both_tracks_and_serialize_absence_as_null() {
        let prior = edit(vec![clip(A, 0, 7)]);
        for current in [edit(vec![clip(A, 7, 12)]), edit(vec![clip(B, 0, 5)])] {
            let (spans, repeated) = align(&current, &prior).unwrap();
            assert!(!repeated);
            assert_eq!(
                serde_json::to_value(spans).unwrap(),
                serde_json::json!([
                    {"current":null,"prior":0,"length":7},
                    {"current":0,"prior":null,"length":5}
                ])
            );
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

    #[test]
    fn splits_overlays_and_uniform_weights_preserve_source_positions() {
        let prior = edit(vec![clip(A, 12, 24)]);
        let mut current = edit(vec![clip(A, 12, 16), clip(A, 16, 18), clip(A, 18, 24)]);
        current.clips[0].motion = vec![key(0, 150), key(3, 150)];
        current.clips[1].motion = vec![key(0, 25), key(1, 400)];
        current.clips[2].captions[0] = "변경".into();
        current.clips[2].fade_in = 2;
        current.clips[2].volume = 0;
        current.overlays.push(plan::Overlay {
            take: A.into(),
            at: 0,
            start: 12,
            end: 16,
            x: 0,
            y: 0,
            scale: 50,
            opacity: 70,
        });
        assert_eq!(
            align(&current, &prior).unwrap(),
            (vec![run(Some(0), Some(0), 12)], false)
        );
    }

    #[test]
    fn variable_speed_requires_same_take_bounds_and_all_speed_keys() {
        let mut prior = edit(vec![clip(A, 10, 20)]);
        prior.clips[0].motion = vec![key(0, 50), key(4, 100), key(9, 150)];
        let mut current = prior.clone();
        current.clips[0].motion[1].x = 10;
        current.clips.insert(0, clip(B, 0, 2));
        assert_eq!(
            align(&current, &prior).unwrap().0,
            [run(Some(0), None, 2), run(Some(2), Some(0), 10)]
        );
        for change in 0..6 {
            let mut other = prior.clone();
            let c = &mut other.clips[0];
            match change {
                0 => c.take = B.into(),
                1 => c.start -= 1,
                2 => c.end += 1,
                3 => c.motion[1].at += 1,
                4 => c.motion[1].speed += 1,
                _ => c.motion.clear(),
            }
            assert_eq!(
                align(&other, &prior).unwrap().0,
                [run(None, Some(0), 10), run(Some(0), None, other.frames())]
            );
        }
    }

    #[test]
    fn repeated_positions_are_detected_per_track_even_outside_matches() {
        let overlap = edit(vec![clip(A, 8, 12), clip(A, 6, 9)]);
        let unrelated = edit(vec![clip(B, 0, 7)]);
        assert!(align(&overlap, &unrelated).unwrap().1);
        assert!(align(&unrelated, &overlap).unwrap().1);
        let moved = edit(vec![clip(A, 0, 3), clip(B, 0, 3)]);
        let prior = edit(vec![clip(B, 0, 3), clip(A, 0, 3)]);
        let expected = vec![
            run(None, Some(0), 3),
            run(Some(0), Some(3), 3),
            run(Some(3), None, 3),
        ];
        for _ in 0..5 {
            let (spans, repeated) = align(&moved, &prior).unwrap();
            assert_eq!(spans, expected);
            assert!(!repeated);
        }
    }

    #[test]
    fn dimensions_and_one_hour_limit() {
        let prior = edit(vec![clip(A, 0, 14_400); 6]);
        assert_eq!(
            align(&prior, &prior).unwrap(),
            (vec![run(Some(0), Some(0), 86_400)], true)
        );
        let mut current = prior.clone();
        current.clips.push(clip(B, 0, 1));
        assert!(align(&current, &prior).is_err());
        let mut short = edit(vec![clip(A, 0, 1)]);
        short.size = 720;
        assert!(align(&short, &prior).is_err());
        short.size = 480;
        short.aspect = "9:16".into();
        assert!(align(&prior, &short).is_err());
        assert!(align(&edit(vec![]), &prior).is_err());
        assert!(align(&prior, &edit(vec![clip(A, 3, 2)])).is_err());
    }

    // Independent scalar dynamic program. Check optimality, every matched
    // symbol, ordering, run maximality and complete coverage of both inputs.
    fn check_against_reference(a: &[Frame], b: &[Frame]) {
        let mut row = vec![0u32; b.len() + 1];
        for x in a {
            let mut diagonal = 0;
            for (j, y) in b.iter().enumerate() {
                let above = row[j + 1];
                row[j + 1] = if x == y {
                    diagonal + 1
                } else {
                    above.max(row[j])
                };
                diagonal = above;
            }
        }
        assert_eq!(scores(a.iter(), b.iter()), row);
        let (mut i, mut j, mut matched) = (0, 0, 0);
        let mut last = None;
        for span in Alignment::runs(a, b) {
            let kind = (span.current.is_some(), span.prior.is_some());
            assert_ne!(kind, (false, false));
            assert_ne!(last, Some(kind));
            assert!(!(last == Some((true, false)) && kind == (false, true)));
            last = Some(kind);
            let n = span.length as usize;
            assert!(n > 0);
            if let Some(start) = span.current {
                assert_eq!(start as usize, i);
            }
            if let Some(start) = span.prior {
                assert_eq!(start as usize, j);
            }
            if kind == (true, true) {
                assert_eq!(&a[i..i + n], &b[j..j + n]);
                matched += span.length;
            }
            if kind.0 {
                i += n;
            }
            if kind.1 {
                j += n;
            }
        }
        assert_eq!((i, j, matched), (a.len(), b.len(), row[b.len()]));
    }

    #[test]
    fn exhaustive_short_inputs_and_multiword_borrows() {
        let inputs: Vec<Vec<Frame>> = (1u32..64)
            .map(|bits| (0..bits.ilog2()).map(|i| (0, (bits >> i) & 1)).collect())
            .collect();
        for a in &inputs {
            for b in &inputs {
                check_against_reference(a, b);
            }
        }
        for n in [63u32, 64, 65, 127, 128, 129, 193] {
            let a: Vec<Frame> = (0..n + 7).map(|i| (0, (i * 13 + i / 5) % 17)).collect();
            let b: Vec<Frame> = (0..n).map(|i| (0, (i * 7 + i / 3) % 17)).collect();
            check_against_reference(&a, &b);
            check_against_reference(&b, &a);
            let dense = vec![(0, 1); n as usize];
            check_against_reference(&dense, &dense);
            check_against_reference(
                &[(0, 1), (0, 2)],
                &[vec![(0, 0); n as usize], vec![(0, 1), (0, 2)]].concat(),
            );
        }
    }

    #[test]
    fn repeated_300_cuts_43200_frames_with_middle_insertion() {
        let prior = edit(vec![clip(A, 0, 144); 300]);
        let mut current = prior.clone();
        current.clips.insert(150, clip(A, 37, 49));
        let started = std::time::Instant::now();
        let (spans, repeated) = align(&current, &prior).unwrap();
        let elapsed = started.elapsed();
        assert!(repeated);
        assert_eq!(
            spans,
            [
                run(Some(0), Some(0), 21_600),
                run(Some(21_600), None, 12),
                run(Some(21_612), Some(21_600), 21_600),
            ]
        );
        eprintln!("원본 대응 계산 300컷 43,200 → 43,212프레임, 12프레임 삽입, {elapsed:?}");
    }
}
