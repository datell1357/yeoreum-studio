//! Bounded video-only pieces. Cache scope is one verified Plan and one
//! output size. Never use a file left over from a previous or cancelled job.
use super::{
    plan::{Clip, Edit, Overlay},
    titles::{Title, Tracks},
    *,
};
use std::{collections::HashMap, fmt::Write as _};

const MAX_INPUTS: usize = 8;
// Reserve one decoder each for the main video and a sparse caption track.
const MAX_LAYERS: usize = MAX_INPUTS - 2;

pub(super) struct Part<'a> {
    pub clip: &'a Clip,
    pub index: usize,
    pub offset: u32,
    pub frames: u32,
    pub layers: Vec<Overlay>,
    pub titles: Vec<Title<'a>>,
}

impl Part<'_> {
    fn inputs(&self) -> usize {
        1 + self.layers.len() + usize::from(!self.titles.is_empty())
    }

    // Deliberately exclude the absolute output time, script and audio. All
    // visible changes have already been projected onto this piece's local clock.
    fn key(&self, hash: &str, layer_hashes: &[&str]) -> Res<Vec<u8>> {
        let c = self.clip;
        serde_json::to_vec(&(
            hash,
            c.start,
            c.end,
            &c.motion,
            c.fade_in,
            c.fade_out,
            self.offset,
            self.frames,
            &self.titles,
            layer_hashes,
            &self.layers,
        ))
        .map_err(msg)
    }
}

pub(super) fn single_pass(parts: &[Part<'_>]) -> bool {
    // A small input count can still represent an hour of repeated footage.
    // Limit each pass to one source's maximum length. Don't retain multiple
    // expanded rotation/zoom canvases in the same filter graph.
    parts.iter().map(Part::inputs).sum::<usize>() <= MAX_INPUTS
        && parts.iter().map(|p| p.frames).sum::<u32>() <= 24 * 600
        && parts
            .iter()
            .filter(|p| {
                p.clip
                    .motion
                    .iter()
                    .any(|k| k.rotation != 0 || k.scale > 100)
            })
            .count()
            <= 1
}

fn intersection(layer: &Overlay, start: u32, end: u32) -> Res<Option<Overlay>> {
    let duration = layer.end.checked_sub(layer.start).ok_or(INVALID)?;
    let until = layer.at.checked_add(duration).ok_or(INVALID)?.min(end);
    let from = layer.at.max(start);
    if from >= until || layer.opacity == 0 {
        return Ok(None);
    }
    Ok(Some(Overlay {
        at: from - start,
        start: layer.start + (from - layer.at),
        end: layer.start + (until - layer.at),
        ..layer.clone()
    }))
}

pub(super) fn split(edit: &Edit) -> Res<Vec<Part<'_>>> {
    let tracks = if edit.burn {
        Tracks::new(edit)?
    } else {
        Tracks::default()
    };
    let mut layers: Vec<_> = edit.overlays.iter().collect();
    layers.sort_unstable_by_key(|v| v.at);
    let mut parts = Vec::with_capacity(edit.clips.len());
    let mut at = 0u32;
    for (index, clip) in edit.clips.iter().enumerate() {
        let end = at.checked_add(clip.len()).ok_or(INVALID)?;
        let mut start = at;
        while start < end {
            let mut stop = end;
            let mut selected = Vec::new();
            for layer in &layers {
                if let Some(local) = intersection(layer, start, end)? {
                    if selected.len() == MAX_LAYERS {
                        // The single overlay track has no simultaneous layers.
                        stop = layer.at;
                        break;
                    }
                    selected.push(local);
                }
            }
            if stop <= start {
                return Err(INVALID.into());
            }
            parts.push(Part {
                clip,
                index,
                offset: start - at,
                frames: stop - start,
                layers: selected,
                titles: tracks.states(start, stop),
            });
            start = stop;
        }
        at = end;
    }
    Ok(parts)
}

#[derive(Default)]
struct Playlist {
    files: HashMap<Vec<u8>, usize>,
    order: Vec<(usize, u32)>,
}

impl Playlist {
    // Return an id to encode only on the first occurrence.
    fn add(&mut self, key: Vec<u8>, frames: u32) -> Option<usize> {
        let next = self.files.len();
        let id = *self.files.entry(key).or_insert(next);
        self.order.push((id, frames));
        (id == next).then_some(id)
    }

    fn manifest(&self) -> String {
        let mut text = String::from("ffconcat version 1.0\n");
        let mut frames = 0u64;
        let mut previous = 0;
        for (id, count) in &self.order {
            frames += u64::from(*count);
            // Round absolute endpoints, not each MP4 container's duration.
            let micros = (frames * 1_000_000 + 12) / 24;
            let delta = micros - previous;
            writeln!(
                text,
                "file part{id}.mp4\nduration {}.{:06}",
                delta / 1_000_000,
                delta % 1_000_000
            )
            .expect("writing to String");
            previous = micros;
        }
        text
    }
}

pub(super) fn join(
    ctx: &Job,
    plan: &Plan,
    parts: &[Part<'_>],
    output: Output,
    wav: &Path,
    result: &Path,
) -> Res<usize> {
    let mut playlist = Playlist::default();
    let mut codec_hash = None;
    for part in parts {
        ctx.check()?;
        let hash = |id: &str| {
            plan.sources
                .get(id)
                .map(|s| s.take.hash.as_str())
                .ok_or(CHANGED)
        };
        let layers = part
            .layers
            .iter()
            .map(|v| hash(&v.take))
            .collect::<Result<Vec<_>, _>>()?;
        let key = part.key(hash(&part.clip.take)?, &layers)?;
        let Some(id) = playlist.add(key, part.frames) else {
            continue;
        };
        let path = ctx.dir.join(format!("part{id}.mp4"));
        encode(ctx, plan, std::slice::from_ref(part), output, None, &path)?;
        let probe = ctx.probe(&path, false)?;
        let v = &probe["streams"][0];
        output.check_video(v, part.frames, false)?;
        let header = v["extradata_hash"].as_str().ok_or(PROBE)?;
        if codec_hash.get_or_insert_with(|| header.to_owned()) != header {
            return Err(
                "영상 조각의 코덱 설정이 다릅니다. 출력 크기와 원본 형식을 확인하세요.".into(),
            );
        }
    }
    let list = ctx.dir.join("video.ffconcat");
    write_new(&list, playlist.manifest().as_bytes())?;
    let mut cmd = ctx.encoder()?;
    // Verified identical AVC configuration, no Annex B conversion or
    // re-encoding between MP4 files. Use only our own safe relative names.
    cmd.args([
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-f",
        "concat",
        "-safe",
        "1",
        "-auto_convert",
        "0",
        "-i",
    ])
    .arg(&list);
    audio_input(&mut cmd, wav);
    cmd.args([
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-map_metadata",
        "-1",
        "-c:v",
        "copy",
    ]);
    audio_output(&mut cmd);
    cmd.args(["-movflags", "+faststart", "-f", "mp4"])
        .arg(result);
    ctx.execute(&mut cmd, ENCODE)?;
    Ok(playlist.files.len())
}

#[cfg(test)]
mod tests {
    use super::super::tests::edit;
    use super::*;

    fn layer(at: u32, start: u32, end: u32) -> Overlay {
        Overlay {
            take: "insert".into(),
            at,
            start,
            end,
            x: -25,
            y: 25,
            scale: 50,
            opacity: 80,
        }
    }

    #[test]
    fn crossing_layer_continues_on_next_cut_with_no_leaked_frame() {
        let mut edit = edit(&[8, 1, 8]);
        edit.overlays = vec![layer(6, 12, 16)];
        let parts = split(&edit).unwrap();
        let actual: Vec<_> = parts
            .iter()
            .map(|p| {
                let v = &p.layers[0];
                (v.at, v.start, v.end)
            })
            .collect();
        assert_eq!(actual, [(6, 12, 14), (0, 14, 15), (0, 15, 16)]);
        assert!(intersection(&layer(u32::MAX, 0, 2), 0, 2).is_err());
    }

    #[test]
    fn every_interval_survives_every_pair_of_cut_boundaries() {
        // Compare the local states with a direct per-frame oracle. Include
        // single-frame cuts and captions that start or end on either boundary.
        const N: u32 = 10;
        for a in 1..N - 1 {
            for b in a + 1..N {
                let mut edit = edit(&[a, b - a, N - b]);
                for start in 0..N {
                    for end in start + 1..=N {
                        edit.cues = Some(vec![plan::Cue {
                            lang: "ko".into(),
                            start,
                            end,
                            text: "자막".into(),
                        }]);
                        edit.overlays = vec![layer(start, 12, 12 + end - start)];
                        let mut global = 0;
                        for part in split(&edit).unwrap() {
                            for local in 0..part.frames {
                                let visible = part
                                    .titles
                                    .iter()
                                    .rev()
                                    .find(|(at, _)| *at <= local)
                                    .is_some_and(|(_, lines)| lines[0] == "자막");
                                let source = part.layers.iter().find_map(|v| {
                                    let frame = v.start + local.checked_sub(v.at)?;
                                    (frame < v.end).then_some(frame)
                                });
                                let inside = (start..end).contains(&global);
                                assert_eq!(visible, inside);
                                assert_eq!(source, inside.then(|| 12 + global - start));
                                global += 1;
                            }
                        }
                        assert_eq!(global, N);
                    }
                }
            }
        }
    }

    #[test]
    fn twenty_two_mid_cut_cues_do_not_split_the_video() {
        let mut edit = edit(&[24; 22]);
        edit.cues = Some(
            (0..22)
                .map(|i| plan::Cue {
                    lang: "en".into(),
                    start: i * 24 + 6,
                    end: i * 24 + 18,
                    text: "line".into(),
                })
                .collect(),
        );
        let pieces = split(&edit).unwrap();
        assert_eq!(pieces.len(), 22);
        assert!(!single_pass(&pieces));
        for part in pieces {
            assert_eq!(part.frames, 24);
            assert_eq!(part.titles, [(6, ["", "line", ""]), (18, ["", "", ""])]);
        }
        edit.burn = false;
        assert!(split(&edit)
            .unwrap()
            .iter()
            .all(|part| part.titles.is_empty()));
    }

    #[test]
    fn short_edits_keep_the_original_path_but_few_long_cuts_still_split() {
        let mut short = edit(&[48, 24, 92]);
        for clip in &mut short.clips {
            clip.captions[0] = "대사".into();
        }
        assert!(single_pass(&split(&short).unwrap()));
        let long = edit(&[10_800; 4]);
        assert!(!single_pass(&split(&long).unwrap()));
    }

    #[test]
    fn maximum_cue_count_still_uses_one_caption_input() {
        let mut edit = edit(&[8192]);
        edit.cues = Some(
            (0..4096)
                .map(|i| plan::Cue {
                    lang: "ja".into(),
                    start: i * 2,
                    end: i * 2 + 1,
                    text: "一".into(),
                })
                .collect(),
        );
        let parts = split(&edit).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].inputs(), 2);
        assert_eq!(parts[0].titles.len(), 8192);
        assert_eq!(parts[0].titles.last(), Some(&(8191, ["", "", ""])));
    }

    #[test]
    fn dense_track_limits_decoder_inputs_and_keeps_clip_local_time() {
        let mut edit = edit(&[144]);
        edit.overlays = (0..32).rev().map(|i| layer(i * 4, 0, 3)).collect();
        let parts = split(&edit).unwrap();
        assert!(parts.iter().all(|p| p.inputs() <= MAX_INPUTS));
        assert_eq!(parts.iter().map(|p| p.frames).sum::<u32>(), 144);
        let times: Vec<_> = parts
            .iter()
            .flat_map(|p| p.layers.iter().map(|v| p.offset + v.at))
            .collect();
        assert_eq!(times, (0..32).map(|i| i * 4).collect::<Vec<_>>());
    }

    #[test]
    fn repeated_half_hour_encodes_once_and_distinguishes_visual_changes() {
        let mut edit = edit(&[144; 300]);
        edit.clips[2].volume = 0;
        let mut list = Playlist::default();
        let parts = split(&edit).unwrap();
        assert!(!single_pass(&parts));
        for part in parts {
            let new_id = list.add(part.key("same", &[]).unwrap(), part.frames);
            assert_eq!(new_id, (part.index == 0).then_some(0));
        }
        assert_eq!(list.files.len(), 1);
        assert_eq!(list.order.len(), 300);
        assert_eq!(list.order.iter().map(|(_, n)| n).sum::<u32>(), 43_200);
        assert_eq!(
            list.manifest()
                .matches("file part0.mp4\nduration 6.000000\n")
                .count(),
            300
        );

        edit.clips[1].fade_out = 1;
        edit.clips[2].captions[1] = "new".into();
        edit.overlays = vec![layer(432, 1, 3)];
        let parts = split(&edit).unwrap();
        let key = parts[0].key("same", &[]).unwrap();
        assert_ne!(key, parts[0].key("changed", &[]).unwrap());
        assert_ne!(key, parts[1].key("same", &[]).unwrap());
        assert_ne!(key, parts[2].key("same", &[]).unwrap());
        assert_ne!(
            parts[3].key("same", &["A"]).unwrap(),
            parts[3].key("same", &["B"]).unwrap()
        );
    }

    #[test]
    fn fractional_frame_durations_do_not_accumulate_rounding_errors() {
        let mut list = Playlist::default();
        for i in 0..3 {
            assert_eq!(list.add(vec![0], 1), (i == 0).then_some(0));
        }
        let durations: Vec<_> = list
            .manifest()
            .lines()
            .filter_map(|s| s.strip_prefix("duration ").map(str::to_owned))
            .collect();
        assert_eq!(durations, ["0.041667", "0.041666", "0.041667"]);
    }
}
