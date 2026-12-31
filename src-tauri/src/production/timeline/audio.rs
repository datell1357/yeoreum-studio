use super::{plan::Patch, render::Job, *};
use std::{os::unix::fs::FileExt, process::Command};

const RATE: usize = 48000;
const CHANNELS: usize = 2;
// Signed 16-bit stereo. Offsets refer to decoded audio, before AAC priming.
const FRAME: usize = RATE / 24 * CHANNELS;
fn samples(frames: u32) -> usize {
    frames as usize * FRAME
}
const BAD: &str = "오디오를 읽을 수 없습니다. WAV, AIFF, MP3, AAC, M4A 또는 FLAC을 확인하세요.";

fn audio_format(ext: &str) -> bool {
    matches!(ext, "aiff" | "mp3" | "wav" | "aac" | "flac")
}

pub(super) fn supports_sound(rel: &str) -> bool {
    rel.rsplit_once('.').is_some_and(|(_, suffix)| {
        let ext = suffix.to_ascii_lowercase();
        ext == "m4a" || audio_format(&ext)
    })
}

fn input(cmd: &mut Command, path: &Path) -> Res<()> {
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let format = match ext.as_str() {
        "mp4" | "m4a" => {
            render::movie_input(cmd, path);
            return Ok(());
        }
        format if audio_format(format) => format,
        _ => return Err(BAD.into()),
    };
    cmd.args([
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-f",
        format,
        "-i",
    ])
    .arg(path);
    Ok(())
}
fn pcm(ctx: &Job, path: &Path, limit: u32) -> Res<PathBuf> {
    let target = ctx.dir.join(format!("{}.pcm", uid()));
    let mut cmd = ctx.encoder()?;
    input(&mut cmd, path)?;
    cmd.args([
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-t",
        &format!("{:.8}", limit as f64 / 24.),
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
    ])
    .arg(&target);
    ctx.execute(&mut cmd, BAD)?;
    Ok(target)
}

struct Pcm {
    file: fs::File,
    len: usize,
    // Position of the first decoded sample on the video clock, including both channels.
    offset: i64,
}

impl Pcm {
    fn read_at(&self, start: usize, out: &mut [i16]) -> Res<()> {
        let from = start as i64 - self.offset;
        let skip = from.max(0) as usize;
        let pad = ((-from).max(0) as usize).min(out.len());
        let count = self.len.saturating_sub(skip).min(out.len() - pad);
        out[..pad].fill(0);
        out[pad + count..].fill(0);
        let mut buf = [0u8; FRAME * 2];
        let mut pos = (skip * 2) as u64;
        for chunk in out[pad..pad + count].chunks_mut(FRAME) {
            let bytes = &mut buf[..chunk.len() * 2];
            self.file.read_exact_at(bytes, pos).map_err(|_| BAD)?;
            for (dst, src) in chunk.iter_mut().zip(bytes.as_chunks::<2>().0) {
                *dst = i16::from_le_bytes(*src);
            }
            pos += bytes.len() as u64;
        }
        Ok(())
    }
}

fn decode(ctx: &Job, path: &Path, limit: u32) -> Res<Pcm> {
    let target = pcm(ctx, path, limit)?;
    let file = knowledge::file(&target).map_err(|_| BAD)?;
    let bytes = file.metadata().map_err(|_| BAD)?.len();
    // Keep only the open handle to this job's intermediate file.
    fs::remove_file(target).map_err(msg)?;
    if bytes == 0 || !bytes.is_multiple_of(4) || bytes > (samples(limit) * 2 + 16) as u64 {
        return Err(BAD.into());
    }
    Ok(Pcm {
        file,
        len: bytes as usize / 2,
        offset: 0,
    })
}

fn replacement(ctx: &Job, plan: &Plan, patch: &Patch) -> Res<Pcm> {
    let count = patch.end - patch.start;
    let generated = ctx.dir.join(format!("{}.aiff", uid()));
    let path = if let Some(r) = &patch.sound {
        &plan.sounds[&r.rel]
    } else {
        voice::say(&generated, &patch.reading, ctx.stop)?;
        &generated
    };
    let data = decode(ctx, path, count + 24)?;
    // Patch boundaries are whole video frames. Find the last non-quiet frame.
    let mut block = [0; FRAME];
    for at in (0..data.len).step_by(FRAME).rev() {
        ctx.check()?;
        data.read_at(at, &mut block)?;
        if block.iter().any(|v| v.unsigned_abs() > 120) {
            if at >= samples(count) || data.len >= samples(count + 24) - 4 {
                return Err(format!(
                    "교체 음성이 구간보다 깁니다. {}프레임보다 넓게 잡거나 읽는 말을 줄이세요.",
                    count
                ));
            }
            return Ok(data);
        }
    }
    Err("교체 음성이 비어 있습니다.".into())
}
fn sum(left: i16, lg: u8, right: i16, rg: u8) -> i16 {
    ((left as i32 * lg as i32 + right as i32 * rg as i32) / 100)
        .clamp(i16::MIN as i32, i16::MAX as i32) as i16
}
fn replace(base: &mut [i16], insert: &[i16], offset: usize, total: usize) {
    // Keep every sample outside the selection unchanged. Blend just inside
    // the edit for 3 ms on either side to prevent discontinuities.
    let ramp = (RATE * 3 / 1000).min(total / 4);
    for (i, (dst, v)) in base.iter_mut().zip(insert).enumerate() {
        let at = offset + i;
        let edge = at.min(total - 1 - at) / CHANNELS;
        let weight = (edge.min(ramp) * 100 / ramp.max(1)) as u8;
        *dst = sum(*dst, 100 - weight, *v, weight);
    }
}
#[derive(Default)]
struct Silence {
    quiet: usize,
    gaps: Vec<f64>,
}
impl Silence {
    fn flush(&mut self) {
        if self.quiet >= RATE / 20 {
            self.gaps.push(self.quiet as f64 / RATE as f64)
        }
        self.quiet = 0;
    }
    fn append(&mut self, data: &[i16]) {
        for pair in data.as_chunks::<2>().0 {
            if pair.iter().all(|v| v.unsigned_abs() <= 104) {
                self.quiet += 1
            } else {
                self.flush()
            }
        }
    }
}
// Meter the actual approved audio. Replaying today's speech synthesis could change it.
pub(super) fn movie_silence(ctx: &Job, movie: &Path, frames: u32) -> Res<Vec<f64>> {
    let mut input = knowledge::file(&pcm(ctx, movie, frames)?)?;
    let len = input.metadata().map_err(msg)?.len();
    if !len.is_multiple_of(4) || len.abs_diff(samples(frames) as u64 * 2) > 1024 * 4 {
        return Err(BAD.into());
    }
    let mut left = len as usize;
    let mut meter = Silence::default();
    let mut buf = vec![0; 64 * 1024];
    let mut values = vec![0; buf.len() / 2];
    while left > 0 {
        ctx.check()?;
        let n = left.min(buf.len());
        input.read_exact(&mut buf[..n]).map_err(msg)?;
        for (dst, src) in values.iter_mut().zip(buf[..n].as_chunks::<2>().0) {
            *dst = i16::from_le_bytes(*src)
        }
        meter.append(&values[..n / 2]);
        left -= n;
    }
    meter.flush();
    Ok(meter.gaps)
}

fn offset(stream: &Value) -> f64 {
    stream["start_time"]
        .as_str()
        .and_then(|n| n.parse::<f64>().ok())
        .filter(|s| s.is_finite())
        .unwrap_or_default()
}
// Align timestamps once. The waveform and both exports must use the same source samples.
fn original(ctx: &Job, source: &Path, end: u32) -> Res<Option<Pcm>> {
    let info = ctx.probe(source, false)?;
    let streams = items(&info["streams"])?;
    if let Some(track) = streams.iter().find(|s| s["codec_type"] == "audio") {
        let video = streams
            .iter()
            .find(|s| s["codec_type"] == "video")
            .ok_or(BAD)?;
        let delta = offset(track) - offset(video);
        if delta.abs() > 600. {
            return Err(BAD.into());
        }
        let mut data = decode(ctx, source, end + (-delta).max(0.).ceil() as u32 * 24)?;
        data.offset = (delta * RATE as f64).round() as i64 * CHANNELS as i64;
        return Ok(Some(data));
    }
    Ok(None)
}
pub(super) fn waveform(app: &AppHandle, source: &Path, start: u32, end: u32) -> Res<Value> {
    let dir = tempfile::tempdir().map_err(msg)?;
    let ctx = Job {
        app,
        dir: dir.path(),
        stop: &std::sync::atomic::AtomicBool::new(false),
    };
    let track = original(&ctx, source, end)?;
    let peaks = waveform_peaks(track.as_ref(), start, end)?;
    Ok(json!({"silent":peaks.iter().all(|&v|v==0.),"peaks":peaks}))
}

fn waveform_peaks(track: Option<&Pcm>, start: u32, end: u32) -> Res<Vec<f64>> {
    let mut peaks = vec![0.; 96];
    let Some(track) = track else { return Ok(peaks) };
    let len = samples(end - start);
    let mut block = [0; FRAME];
    for (i, peak) in peaks.iter_mut().enumerate() {
        let until = (i + 1) * len / 96;
        let mut highest = 0;
        for at in (i * len / 96..until).step_by(FRAME) {
            let part = &mut block[..FRAME.min(until - at)];
            track.read_at(samples(start) + at, part)?;
            highest = highest.max(
                part.iter()
                    .map(|v| v.unsigned_abs())
                    .max()
                    .unwrap_or_default(),
            );
        }
        *peak = f64::from(highest) / 32768.;
    }
    Ok(peaks)
}
fn fades(data: &mut [i16], start: usize, total: usize, in_frames: u32, out_frames: u32) {
    for (n, len) in [samples(in_frames), samples(out_frames)]
        .into_iter()
        .enumerate()
    {
        let offset = if n == 0 { 0 } else { total - len };
        let from = offset.max(start);
        let end = (offset + len).min(start + data.len());
        if from >= end {
            continue;
        }
        for (i, pair) in data[from - start..end - start]
            .as_chunks_mut::<2>()
            .0
            .iter_mut()
            .enumerate()
        {
            let i = (from - offset) / CHANNELS + i;
            let weight = if n == 0 { i } else { len / 2 - i - 1 };
            for s in pair {
                *s = (*s as i64 * weight as i64 / (len / 2 - 1) as i64) as i16
            }
        }
    }
}
fn write_samples(to: &mut impl std::io::Write, samples: &[i16]) -> Res<()> {
    let mut buf = [0u8; 16 * 1024];
    for part in samples.chunks(buf.len() / 2) {
        for (bytes, sample) in buf.as_chunks_mut::<2>().0.iter_mut().zip(part) {
            *bytes = sample.to_le_bytes();
        }
        to.write_all(&buf[..part.len() * 2]).map_err(msg)?;
    }
    Ok(())
}

fn mix_frame(
    c: &plan::Clip,
    frame: u32,
    track: Option<&Pcm>,
    patches: &[Pcm],
    sound: Option<&Pcm>,
    mix: &mut [i16; FRAME],
) -> Res<()> {
    if let Some(data) = track.filter(|_| c.volume > 0) {
        data.read_at(samples(frame), mix)?;
        if c.volume != 100 {
            for v in mix.iter_mut() {
                *v = sum(*v, c.volume, 0, 0);
            }
        }
    } else {
        mix.fill(0);
    }
    let mut aux = [0; FRAME];
    for (p, data) in c.patches.iter().zip(patches) {
        if (p.start..p.end).contains(&frame) {
            let at = samples(frame - p.start);
            data.read_at(at, &mut aux)?;
            replace(mix, &aux, at, samples(p.end - p.start));
            break;
        }
    }
    let at = samples(frame - c.start);
    if let Some(data) = sound {
        data.read_at(at, &mut aux)?;
        for (target, &d) in mix.iter_mut().zip(&aux) {
            *target = sum(*target, 100, d, c.level);
        }
    }
    fades(mix, at, samples(c.len()), c.audio_in, c.audio_out);
    Ok(())
}

pub(super) fn mix(ctx: &Job, plan: &Plan, dest: &Path) -> Res<Vec<f64>> {
    mix_inner(ctx, plan, dest, None)
}

// The caller has verified a single, continuous 0..source.frames edit.
pub(super) fn mix_received(
    ctx: &Job,
    plan: &Plan,
    dest: &Path,
    source: &plan::Source,
) -> Res<Vec<f64>> {
    mix_inner(ctx, plan, dest, Some(source))
}

fn mix_inner(
    ctx: &Job,
    plan: &Plan,
    dest: &Path,
    received: Option<&plan::Source>,
) -> Res<Vec<f64>> {
    ctx.check()?;
    let raw = ctx.dir.join("mix.pcm");
    let mut file = std::io::BufWriter::new(std::fs::File::create_new(&raw).map_err(msg)?);
    let mut meter = Silence::default();
    let mut track = match received {
        Some(source) if plan.edit.clips.iter().any(|c| c.volume > 0) => {
            original(ctx, &source.take.path, source.frames)?
        }
        _ => None,
    };
    let mut previous = None;
    let mut mix = [0; FRAME];
    for c in &plan.edit.clips {
        ctx.check()?;
        let key = (&c.take, c.start, c.end);
        if received.is_none() && c.volume > 0 && previous != Some(key) {
            track = original(ctx, &plan.sources[&c.take].take.path, c.end)?;
            previous = Some(key);
        }
        let patches = c
            .patches
            .iter()
            .map(|p| replacement(ctx, plan, p))
            .collect::<Res<Vec<_>>>()?;
        let sound = c
            .sound
            .as_ref()
            .map(|r| decode(ctx, &plan.sounds[&r.rel], c.len()))
            .transpose()?;
        for frame in c.start..c.end {
            ctx.check()?;
            mix_frame(c, frame, track.as_ref(), &patches, sound.as_ref(), &mut mix)?;
            meter.append(&mix);
            write_samples(&mut file, &mix)?;
        }
    }
    drop(track);
    file.flush().map_err(msg)?;
    meter.flush();
    let mut cmd = ctx.encoder()?;
    cmd.args([
        "-protocol_whitelist",
        "file",
        "-f",
        "s16le",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-i",
    ])
    .arg(&raw)
    .args(["-c:a", "pcm_s16le", "-f", "wav"])
    .arg(dest);
    ctx.execute(&mut cmd, "편집용 오디오를 저장하지 못했습니다.")?;
    let expected = samples(plan.edit.frames()) as u64 * 2;
    let bytes = knowledge::file(dest)?.metadata().map_err(msg)?.len();
    if !(expected + 44..=expected + 4096).contains(&bytes) {
        return Err(BAD.into());
    }
    Ok(meter.gaps)
}
#[cfg(test)]
mod tests {
    use super::*;

    fn track(data: &[i16]) -> Pcm {
        let mut file = tempfile::tempfile().unwrap();
        write_samples(&mut file, data).unwrap();
        Pcm {
            file,
            len: data.len(),
            offset: 0,
        }
    }

    #[test]
    fn pcm_offsets_cross_cut_in_stereo_and_pad_both_ends() {
        let mut pcm = track(&[i16::MIN, i16::MAX, 31, -32, 41, -42]);
        pcm.offset = FRAME as i64 - 2;
        let mut out = [1; FRAME];
        pcm.read_at(0, &mut out).unwrap();
        assert!(out[..FRAME - 2].iter().all(|&v| v == 0));
        assert_eq!(&out[FRAME - 2..], &[i16::MIN, i16::MAX]);
        pcm.read_at(FRAME, &mut out).unwrap();
        assert_eq!(&out[..4], &[31, -32, 41, -42]);
        assert!(out[4..].iter().all(|&v| v == 0));
        pcm.offset = -2;
        pcm.read_at(0, &mut out).unwrap();
        assert_eq!(&out[..6], &[31, -32, 41, -42, 0, 0]);
        pcm.read_at(FRAME, &mut out).unwrap();
        assert!(out.iter().all(|&v| v == 0));
    }

    #[test]
    fn waveform_preserves_partial_frame_bins_and_selected_range() {
        let mut data = vec![0; samples(2)];
        data[FRAME - 1] = i16::MIN;
        data[FRAME + 40] = -8192;
        data[FRAME + 41] = 16384;
        data[samples(2) - 1] = i16::MIN;
        let peaks = waveform_peaks(Some(&track(&data)), 1, 2).unwrap();
        assert_eq!(peaks.len(), 96);
        assert_eq!(&peaks[..2], &[0.25, 0.5]);
        assert!(peaks[2..95].iter().all(|&v| v == 0.));
        assert_eq!(peaks[95], 1.);
    }

    #[test]
    fn muted_cut_does_not_shift_the_next_source_frame() {
        let mut data = vec![1200; samples(3)];
        data[samples(2)..].fill(-6000);
        let pcm = track(&data);
        let mut clip: plan::Clip = serde_json::from_value(json!({
            "take":uid(),"start":0,"end":1,"volume":100,"script":"",
            "captions":["","",""],"level":100,"patches":[]
        }))
        .unwrap();
        let mut out = [0; FRAME];
        for (frame, volume, expected) in [(0, 100, 1200), (1, 0, 0), (2, 50, -3000)] {
            clip.start = frame;
            clip.end = frame + 1;
            clip.volume = volume;
            mix_frame(&clip, frame, Some(&pcm), &[], None, &mut out).unwrap();
            assert!(out.iter().all(|&v| v == expected));
        }
        mix_frame(&clip, 2, None, &[], None, &mut out).unwrap();
        assert!(out.iter().all(|&v| v == 0));
    }

    #[test]
    fn patch_edges_and_added_sound_use_their_own_clocks() {
        let clip: plan::Clip = serde_json::from_value(json!({
            "take":uid(),"start":1,"end":5,"volume":50,"script":"말",
            "captions":["","",""],"level":25,
            "patches":[{"start":2,"end":4,"word":"말","reading":"말"}]
        }))
        .unwrap();
        let source = track(&vec![1000; samples(5)]);
        let patches = [track(&vec![9000; samples(2)])];
        let sound = track(&vec![400; samples(2)]);
        let mut out = [0; FRAME];
        for (frame, first, last) in [(1, 600, 600), (2, 600, 9100), (3, 9000, 500), (4, 500, 500)] {
            mix_frame(
                &clip,
                frame,
                Some(&source),
                &patches,
                Some(&sound),
                &mut out,
            )
            .unwrap();
            assert_eq!((out[0], out[FRAME - 1]), (first, last));
        }
    }

    #[test]
    fn stereo_fades_continue_across_frame_boundaries() {
        for (frame, first, last) in [(0, 0, 1999), (1, 2000, 3999), (2, 3999, 2000), (3, 1999, 0)] {
            let mut block = [3999; FRAME];
            fades(&mut block, samples(frame), samples(4), 2, 2);
            assert_eq!((block[0], block[FRAME - 1]), (first, last));
        }
    }

    #[test]
    fn pcm_block_boundary_preserves_signed_samples() {
        let data = [i16::MIN, 9, -1, i16::MAX, 0].repeat(4001);
        let mut out = vec![];
        write_samples(&mut out, &data).unwrap();
        assert_eq!(
            out,
            data.into_iter()
                .flat_map(i16::to_le_bytes)
                .collect::<Vec<_>>()
        );
    }
    #[test]
    fn stereo_fades() {
        let mut v = vec![30000i16; samples(3)];
        fades(&mut v, 0, samples(3), 1, 1);
        assert_eq!(v[0], 0);
        assert_eq!(v[v.len() - 1], 0);
        assert_eq!(v[FRAME], 30000);
        assert!(v.as_chunks::<2>().0.iter().all(|c| c[0] == c[1]));
    }
    #[test]
    fn exact_sample_edges_and_bridged_silence() {
        let mut data = vec![31; samples(10)];
        replace(
            &mut data[samples(2)..samples(7)],
            &vec![22222; samples(5)],
            0,
            samples(5),
        );
        assert_eq!(data.len(), 40000);
        assert_eq!(data[samples(4)], 22222);
        assert!(data[..samples(2)]
            .iter()
            .chain(&data[samples(7)..])
            .all(|v| *v == 31));
        assert_eq!(sum(30000, 150, 10000, 100), 32767);
        let mut meter = Silence::default();
        meter.append(&vec![0; samples(6)]);
        meter.append(&vec![0; samples(12)]);
        meter.append(&[104, 234]);
        assert_eq!(meter.gaps, vec![0.75]);
    }
}
