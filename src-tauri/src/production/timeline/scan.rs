//! Compare decoded final outputs in presentation order, one track at a time.
use super::{previs, render, Res, Value};
use std::{
    io::{self, Read},
    path::Path,
    process::{Child, ChildStdout, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
    thread,
    time::{Duration, Instant},
};

const FORMAT: &str = "두 최종본의 화면 크기, 프레임 수와 소리 규격을 확인하세요.";
const DECODE: &str = "최종본의 영상이나 소리를 끝까지 읽을 수 없습니다.";
const TIMEOUT: &str = "출력본 대조 시간이 초과되었습니다.";
const CHUNK: usize = 128 * 1024;
// Side-only positions consume one stream without making any claim about the other.
pub(super) const CURRENT_ONLY: u8 = 32;
pub(super) const PRIOR_ONLY: u8 = 64;
const PCM_BYTES: usize = 48_000 / 24 * 2 * 2;

#[derive(Clone, Copy)]
enum Track {
    Video(usize),
    Audio,
}

fn check_format(probe: &Value, frames: u32, (w, h): (u32, u32)) -> Res<()> {
    let Some([v, a]) = probe["streams"].as_array().map(Vec::as_slice) else {
        return Err(FORMAT.into());
    };
    let seconds = |field: &Value| {
        field
            .as_str()
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|n| n.is_finite())
            .ok_or(FORMAT)
    };
    let duration = f64::from(frames) / 24.;
    let audio = seconds(&a["duration"])?;
    if v["codec_type"] != "video"
        || v["codec_name"] != "h264"
        || v["pix_fmt"] != "yuv420p"
        || v["width"] != w
        || v["height"] != h
        || v["avg_frame_rate"] != "24/1"
        || v["nb_frames"].as_str().and_then(|s| s.parse::<u32>().ok()) != Some(frames)
        || seconds(&v["start_time"])? != 0.
        || (seconds(&v["duration"])? - duration).abs() > 0.001
        || a["codec_type"] != "audio"
        || a["codec_name"] != "aac"
        || a["sample_rate"] != "48000"
        || a["channels"] != 2
        || seconds(&a["start_time"])? != 0.
        // FFprobe reports microseconds. Only trailing AAC padding may extend the movie.
        || audio < duration - 0.000_001
        || audio > duration + 1024. / 48_000. + 0.000_001
    {
        return Err(FORMAT.into());
    }
    Ok(())
}

struct Decoder(Child);

impl Drop for Decoder {
    fn drop(&mut self) {
        crate::agents::terminate(&mut self.0);
    }
}

impl Decoder {
    fn start(ctx: &render::Job<'_>, path: &Path, track: Track) -> Res<(Self, ChildStdout)> {
        ctx.check()?;
        // The bundle only supports the file protocol. Override the encoder's
        // no-overwrite policy solely for our own piped descriptor, never a path.
        let mut cmd = previs::command(ctx.app, "ffmpeg", ctx.dir)?;
        cmd.args([
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-xerror",
            "-cpucount",
            "1",
            "-filter_threads",
            "1",
            "-filter_complex_threads",
            "1",
            "-noautorotate",
        ]);
        render::movie_input(&mut cmd, path);
        match track {
            Track::Video(_) => cmd.args([
                "-map",
                "0:v:0",
                "-an",
                "-fps_mode",
                "passthrough",
                "-c:v",
                "rawvideo",
                "-pix_fmt",
                "yuv420p",
                "-threads:v",
                "1",
                "-f",
                "rawvideo",
            ]),
            Track::Audio => cmd.args([
                "-map",
                "0:a:0",
                "-vn",
                "-c:a",
                "pcm_s16le",
                "-ar",
                "48000",
                "-ac",
                "2",
                "-threads:a",
                "1",
                "-f",
                "s16le",
            ]),
        };
        let child = cmd
            .arg("/dev/fd/1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| DECODE)?;
        let mut decoder = Self(child);
        let pipe = decoder.0.stdout.take().ok_or(DECODE)?;
        Ok((decoder, pipe))
    }

    fn finished(&mut self) -> Res<bool> {
        match self.0.try_wait() {
            Ok(None) => Ok(false),
            Ok(Some(status)) if status.success() => Ok(true),
            _ => Err(DECODE.into()),
        }
    }
}

fn check_end(input: impl Read, padding: u64) -> Res<()> {
    // Read at most one byte beyond the limit, even on malformed input.
    let bytes = io::copy(&mut input.take(padding + 1), &mut io::sink()).map_err(|_| DECODE)?;
    if bytes > padding || !bytes.is_multiple_of(4) {
        return Err(DECODE.into());
    }
    Ok(())
}

fn read_track(
    mut left: impl Read,
    mut right: impl Read,
    track: Track,
    masks: &mut [u8],
    progress: &AtomicUsize,
) -> Res<()> {
    let (stride, bit, padding) = match track {
        Track::Video(bytes) => (bytes, 1, 0),
        Track::Audio => (PCM_BYTES, 2, 1024 * 4),
    };
    let mut a = vec![0; stride.min(CHUNK)];
    let mut b = vec![0; a.len()];
    for (i, mask) in masks.iter_mut().enumerate() {
        let current = *mask != PRIOR_ONLY;
        let prior = *mask != CURRENT_ONLY;
        let mut remaining = stride;
        while remaining > 0 {
            let n = remaining.min(a.len());
            if current {
                left.read_exact(&mut a[..n]).map_err(|_| DECODE)?;
            }
            if prior {
                right.read_exact(&mut b[..n]).map_err(|_| DECODE)?;
            }
            if current && prior && a[..n] != b[..n] {
                *mask |= bit;
            }
            remaining -= n;
        }
        progress.store(i + 1, Ordering::Relaxed);
    }
    check_end(left, padding)?;
    check_end(right, padding)
}

fn scan_track(
    ctx: &render::Job<'_>,
    current: &Path,
    prior: &Path,
    track: Track,
    masks: &mut [u8],
    deadline: Instant,
    check_edit: &dyn Fn() -> Res<()>,
) -> Res<()> {
    let progress = AtomicUsize::new(0);
    thread::scope(|scope| {
        // Keep both guards inside the scope. On any early return they reap the
        // children and unblock a stalled read before the scope joins the reader.
        let (mut a, left) = Decoder::start(ctx, current, track)?;
        let (mut b, right) = Decoder::start(ctx, prior, track)?;
        let progress = &progress;
        let worker = thread::Builder::new()
            .spawn_scoped(scope, move || {
                read_track(left, right, track, masks, progress)
            })
            .map_err(|_| DECODE)?;
        let mut reader = Some(worker);
        let mut count = 0;
        let mut advanced = Instant::now();
        let mut checked = advanced;
        loop {
            ctx.check()?;
            if let Some(done) = reader.take_if(|handle| handle.is_finished()) {
                done.join().map_err(|_| DECODE)??;
            }
            let first = a.finished()?;
            let second = b.finished()?;
            let now = progress.load(Ordering::Relaxed);
            if count != now {
                count = now;
                advanced = Instant::now();
            }
            if checked.elapsed() >= Duration::from_millis(250) {
                check_edit()?;
                checked = Instant::now();
            }
            if Instant::now() >= deadline || advanced.elapsed() >= Duration::from_secs(30) {
                return Err(TIMEOUT.into());
            }
            if first && second && reader.is_none() {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(20));
        }
    })
}

/// One mask per comparison position. Video sets 0x01 and stereo PCM sets 0x02.
pub(super) fn compare(
    ctx: &render::Job<'_>,
    current: &Path,
    prior: &Path,
    masks: &mut [u8],
    size: (u32, u32),
    check_edit: &dyn Fn() -> Res<()>,
) -> Res<()> {
    ctx.check()?;
    let current_len = masks.iter().filter(|&&m| m != PRIOR_ONLY).count() as u32;
    let prior_len = masks.iter().filter(|&&m| m != CURRENT_ONLY).count() as u32;
    let (w, h) = size;
    // Bound both the result allocation and YUV420p stride by the timeline limits.
    if !(1..=24 * 3600).contains(&current_len)
        || !(1..=24 * 3600).contains(&prior_len)
        || !(1..=1080).contains(&w.min(h))
        || w.max(h) > 1920
        || !w.is_multiple_of(2)
        || !h.is_multiple_of(2)
    {
        return Err(FORMAT.into());
    }
    let deadline = Instant::now() + Duration::from_secs(3600);
    for (path, frames) in [(current, current_len), (prior, prior_len)] {
        check_format(&ctx.probe(path, false)?, frames, size)?;
    }
    for track in [Track::Video((w * h * 3 / 2) as usize), Track::Audio] {
        scan_track(ctx, current, prior, track, masks, deadline, check_edit)?;
    }
    ctx.check()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scan(left: &[u8], right: &[u8], track: Track, masks: &mut [u8]) -> Res<()> {
        read_track(left, right, track, masks, &AtomicUsize::new(0))
    }

    #[test]
    fn first_and_last_bytes_and_overlapping_tracks() -> Res<()> {
        let mut masks = [0; 4];
        let stride = 384 * 256 * 3 / 2;
        let yuv = vec![0; 4 * stride];
        let mut other = yuv.clone();
        other[0] = 1;
        other[4 * stride - 1] = 1;
        scan(&yuv, &other, Track::Video(stride), &mut masks)?;
        assert_eq!(masks, [1, 0, 0, 1]);

        let pcm = vec![0; 4 * 8000];
        let mut other = pcm.clone();
        other[7999] = 1;
        other[8000] = 1;
        scan(&pcm, &other, Track::Audio, &mut masks)?;
        assert_eq!(masks, [3, 2, 0, 1]);
        Ok(())
    }

    #[test]
    fn gaps_consume_only_the_present_frame_but_still_require_its_bytes() -> Res<()> {
        let mut masks = [PRIOR_ONLY, 0, CURRENT_ONLY, 0, 0, CURRENT_ONLY];
        scan(&[1, 9, 2, 3, 8], &[7, 1, 4, 3], Track::Video(1), &mut masks)?;
        assert_eq!(masks, [64, 0, 32, 1, 0, 32]);
        let mut a = vec![0; PCM_BYTES * 5];
        let mut b = vec![0; PCM_BYTES * 4];
        a[PCM_BYTES] = 1; // inserted
        b[0] = 1; // removed
        b[PCM_BYTES * 4 - 1] = 1;
        scan(&a, &b, Track::Audio, &mut masks)?;
        assert_eq!(masks, [64, 0, 32, 1, 2, 32]);
        assert!(scan(&a[..a.len() - 4], &b, Track::Audio, &mut masks).is_err());
        assert!(scan(&[1], &[], Track::Video(1), &mut [PRIOR_ONLY, CURRENT_ONLY]).is_err());
        Ok(())
    }

    #[test]
    fn even_identical_truncation_and_surplus_video_fail() {
        for n in [0, 11, 13, 18] {
            let video = vec![0; n];
            assert!(scan(&video, &video, Track::Video(6), &mut [0; 2]).is_err());
        }
        let pcm = [0; 8000];
        assert!(scan(&pcm, &pcm[..7996], Track::Audio, &mut [0]).is_err());
        assert!(scan(&pcm, &pcm, Track::Audio, &mut [0; 2]).is_err());
    }

    #[test]
    fn ignores_only_complete_stereo_samples_in_one_aac_tail() -> Res<()> {
        let pcm = [0; 8000];
        let mut padded = vec![0; 8000 + 4100];
        padded[8000..].fill(1);
        let mut masks = [0];
        scan(&padded[..8000 + 4096], &pcm, Track::Audio, &mut masks)?;
        assert_eq!(masks, [0]);
        assert!(scan(&pcm, &padded[..8002], Track::Audio, &mut masks).is_err());
        assert!(scan(&padded, &pcm, Track::Audio, &mut masks).is_err());
        Ok(())
    }

    #[test]
    fn metadata_must_match_before_decoding() {
        let probe = json!({"streams":[
            {"codec_type":"video","codec_name":"h264","width":480,"height":854,
             "pix_fmt":"yuv420p","avg_frame_rate":"24/1","nb_frames":"164",
             "start_time":"0.000000","duration":"6.833333"},
            {"codec_type":"audio","codec_name":"aac","sample_rate":"48000",
             "channels":2,"start_time":"0.000000","duration":"6.833333"}
        ]});
        let size = (480, 854);
        assert!(check_format(&probe, 164, size).is_ok());
        assert!(check_format(&probe, 163, size).is_err());
        assert!(check_format(&probe, 164, (854, 480)).is_err());
        for (index, key, bad) in [
            (0, "pix_fmt", json!("yuv422p")),
            (0, "avg_frame_rate", json!("25/1")),
            (0, "duration", json!("NaN")),
            (1, "channels", json!(1)),
            (1, "sample_rate", json!("44100")),
            (1, "duration", json!("6.830000")),
            (1, "start_time", json!("0.020000")),
        ] {
            let mut invalid = probe.clone();
            invalid["streams"][index][key] = bad;
            assert!(check_format(&invalid, 164, size).is_err(), "{key}");
        }
    }
}
