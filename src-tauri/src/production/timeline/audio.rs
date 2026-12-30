use super::{plan::Patch, render::Job, *};
use std::process::Command;

const RATE: usize = 48000;
const CHANNELS: usize = 2;
// Signed 16-bit stereo. Offsets refer to decoded audio, before AAC priming.
const FRAME: usize = RATE / 24 * CHANNELS;
fn samples(frames: u32) -> usize {
    frames as usize * FRAME
}
const BAD: &str = "오디오를 읽을 수 없습니다. WAV, AIFF, MP3, AAC, M4A 또는 FLAC을 확인하세요.";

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
        "aiff" | "mp3" | "wav" | "aac" | "flac" => ext.as_str(),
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

fn decode(ctx: &Job, path: &Path, limit: u32) -> Res<Vec<i16>> {
    let target = pcm(ctx, path, limit)?;
    let bytes = read_blob(&target, (samples(limit) * 2 + 16) as u64).map_err(|_| BAD)?;
    // Only this job's intermediate file. No external paths participate in cleanup.
    fs::remove_file(target).map_err(msg)?;
    if !bytes.len().is_multiple_of(4) {
        return Err(BAD.into());
    }
    Ok(bytes
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(i16::from_le_bytes)
        .collect())
}

fn replacement(ctx: &Job, plan: &Plan, patch: &Patch) -> Res<Vec<i16>> {
    let count = patch.end - patch.start;
    let generated = ctx.dir.join(format!("{}.aiff", uid()));
    let path = if let Some(r) = &patch.sound {
        &plan.sounds[&r.rel]
    } else {
        voice::say(&generated, &patch.reading, ctx.stop)?;
        &generated
    };
    let mut data = decode(ctx, path, count + 24)?;
    let room = samples(count);
    let limit = data
        .iter()
        .rposition(|v| v.unsigned_abs() > 120)
        .ok_or("교체 음성이 비어 있습니다.")?
        + 1;
    if limit > room || data.len() >= samples(count + 24) - 4 {
        return Err(format!(
            "교체 음성이 구간보다 깁니다. {}프레임보다 넓게 잡거나 읽는 말을 줄이세요.",
            count
        ));
    }
    data.resize(room, 0);
    Ok(data)
}
fn sum(left: i16, lg: u8, right: i16, rg: u8) -> i16 {
    ((left as i32 * lg as i32 + right as i32 * rg as i32) / 100)
        .clamp(i16::MIN as i32, i16::MAX as i32) as i16
}
fn replace(base: &mut [i16], start: usize, insert: &[i16]) {
    // Keep every sample outside the selection unchanged. Blend just inside
    // the edit for 3 ms on either side to prevent discontinuities.
    let ramp = (RATE * 3 / 1000).min(insert.len() / 4);
    for (i, v) in insert.iter().enumerate() {
        let edge = i.min(insert.len() - 1 - i) / CHANNELS;
        let weight = (edge.min(ramp) * 100 / ramp.max(1)) as u8;
        base[start + i] = sum(base[start + i], 100 - weight, *v, weight);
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
fn original(ctx: &Job, source: &Path, start: u32, end: u32) -> Res<Vec<i16>> {
    let mut base = vec![0i16; samples(end - start)];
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
        let from = samples(start) as i64 - (delta * RATE as f64).round() as i64 * 2;
        let skip = from.max(0) as usize;
        let pad = (-from).max(0) as usize;
        let data = decode(ctx, source, end + (-delta).max(0.).ceil() as u32 * 24)?;
        for (target, d) in base.iter_mut().skip(pad).zip(data.into_iter().skip(skip)) {
            *target = d
        }
    }
    Ok(base)
}
pub(super) fn waveform(app: &AppHandle, source: &Path, start: u32, end: u32) -> Res<Value> {
    let dir = tempfile::tempdir().map_err(msg)?;
    let ctx = Job {
        app,
        dir: dir.path(),
        stop: &std::sync::atomic::AtomicBool::new(false),
    };
    let samples = original(&ctx, source, start, end)?;
    let peaks: Vec<_> = (0..96)
        .map(|i| {
            samples[i * samples.len() / 96..(i + 1) * samples.len() / 96]
                .iter()
                .map(|v| v.unsigned_abs())
                .max()
                .unwrap_or_default() as f64
                / 32768.
        })
        .collect();
    Ok(json!({"silent":peaks.iter().all(|&v|v==0.),"peaks":peaks}))
}
fn fades(data: &mut [i16], in_frames: u32, out_frames: u32) {
    for (n, len) in [samples(in_frames), samples(out_frames)]
        .into_iter()
        .enumerate()
    {
        if len == 0 {
            continue;
        }
        let offset = if n == 0 { 0 } else { data.len() - len };
        for (i, pair) in data[offset..offset + len]
            .as_chunks_mut::<2>()
            .0
            .iter_mut()
            .enumerate()
        {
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

pub(super) fn mix(ctx: &Job, plan: &Plan, dest: &Path) -> Res<Vec<f64>> {
    let raw = ctx.dir.join("mix.pcm");
    let mut file = std::io::BufWriter::new(std::fs::File::create_new(&raw).map_err(msg)?);
    let mut meter = Silence::default();
    let mut previous = None;
    for c in &plan.edit.clips {
        ctx.check()?;
        let mut mix = vec![0i16; samples(c.len())];
        let source = &plan.sources[&c.take].take.path;
        if c.volume > 0 {
            let key = (&c.take, c.start, c.end);
            if !matches!(&previous,Some((k,_)) if *k==key) {
                previous = Some((key, original(ctx, source, c.start, c.end)?));
            }
            if let Some((_, data)) = &previous {
                if c.volume == 100 {
                    mix.copy_from_slice(data);
                } else {
                    for (to, &v) in mix.iter_mut().zip(data) {
                        *to = sum(v, c.volume, 0, 0)
                    }
                }
            }
        }
        for p in &c.patches {
            replace(
                &mut mix,
                samples(p.start - c.start),
                &replacement(ctx, plan, p)?,
            );
        }
        if let Some(r) = &c.sound {
            let data = decode(ctx, &plan.sounds[&r.rel], c.len())?;
            for (target, d) in mix.iter_mut().zip(data) {
                *target = sum(*target, 100, d, c.level)
            }
        }
        fades(&mut mix, c.audio_in, c.audio_out);
        meter.append(&mix);
        write_samples(&mut file, &mix)?;
    }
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
        fades(&mut v, 1, 1);
        assert_eq!(v[0], 0);
        assert_eq!(v[v.len() - 1], 0);
        assert_eq!(v[FRAME], 30000);
        assert!(v.as_chunks::<2>().0.iter().all(|c| c[0] == c[1]));
    }
    #[test]
    fn exact_sample_edges_and_bridged_silence() {
        let mut data = vec![31; samples(10)];
        replace(&mut data, samples(2), &vec![22222; samples(5)]);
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
