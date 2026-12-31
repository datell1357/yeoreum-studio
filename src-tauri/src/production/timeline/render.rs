use super::*;
mod motion;
mod parts;
mod titles;
use parts::Part;
use std::{
    fmt::Write as _,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
pub(in crate::production) use titles::stamp as subtitle_stamp;
pub(super) use titles::{captions_at, check_subtitles, compare_captions};

pub(super) struct Job<'a> {
    pub app: &'a AppHandle,
    pub dir: &'a Path,
    pub stop: &'a AtomicBool,
}
const ENCODE: &str = "영상 출력에 실패했습니다. 원본 코덱과 저장 공간을 확인하세요.";
const PROBE: &str = "영상 길이, 프레임 또는 오디오 확인에 실패했습니다.";
pub(super) fn movie_input(cmd: &mut Command, path: &Path) {
    cmd.args([
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-f",
        "mov",
        "-enable_drefs",
        "0",
        "-i",
    ])
    .arg(path);
}

impl Job<'_> {
    pub fn check(&self) -> Res<()> {
        if self.stop.load(Ordering::Acquire) {
            return Err(crate::agents::STOPPED.into());
        }
        Ok(())
    }
    pub(super) fn copy_file(&self, from: &Path, to: &Path) -> Res<()> {
        let mut input = knowledge::file(from)?;
        let mut left = input.metadata().map_err(msg)?.len();
        let mut target = fs::File::create_new(to).map_err(msg)?;
        let mut buf = vec![0; 256 * 1024];
        while left != 0 {
            self.check()?;
            let len = left.min(buf.len() as u64) as usize;
            input.read_exact(&mut buf[..len]).map_err(msg)?;
            target.write_all(&buf[..len]).map_err(msg)?;
            left -= len as u64;
        }
        self.check()
    }
    pub fn encoder(&self) -> Res<Command> {
        self.check()?;
        let mut cmd = previs::command(self.app, "ffmpeg", self.dir)?;
        cmd.args([
            "-v",
            "error",
            "-nostdin",
            "-n",
            "-xerror",
            "-cpucount",
            "1",
            "-filter_threads",
            "1",
            "-filter_complex_threads",
            "1",
        ]);
        Ok(cmd)
    }
    pub fn execute(&self, cmd: &mut Command, error: &str) -> Res<()> {
        self.run(cmd, error, Stdio::null())
    }
    fn run(&self, cmd: &mut Command, error: &str, stdout: Stdio) -> Res<()> {
        self.check()?;
        let mut child = cmd
            .stdout(stdout)
            .stderr(if cfg!(feature = "app-qa") {
                Stdio::inherit()
            } else {
                Stdio::null()
            })
            .spawn()
            .map_err(|_| error)?;
        let begin = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    return if status.success() {
                        self.check()
                    } else {
                        Err(error.into())
                    }
                }
                Ok(None) if begin.elapsed() < Duration::from_secs(3600) && self.check().is_ok() => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => {
                    crate::agents::terminate(&mut child);
                    self.check()?;
                    return Err(error.into());
                }
            }
        }
    }
    pub fn probe(&self, path: &Path, count: bool) -> Res<Value> {
        self.check()?;
        let mut cmd = previs::command(self.app, "ffprobe", self.dir)?;
        cmd.args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-threads",
            "1",
            "-cpucount",
            "1",
            "-f",
            "mov",
            "-enable_drefs",
            "0",
        ]);
        cmd.args([
            "-show_data_hash",
            "sha256",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,avg_frame_rate,pix_fmt,sample_rate,\
             channels,nb_frames,nb_read_frames,start_time,duration,extradata_hash",
            "-of",
            "json",
        ]);
        if count {
            // Full decoding of the finished movie may take minutes. Keep the
            // same cancellation and timeout guarantees as the encoder.
            let report = self.dir.join("decoded.json");
            let file = fs::File::create_new(&report).map_err(|_| PROBE)?;
            self.run(cmd.arg("-count_frames").arg(path), PROBE, file.into())?;
            let bytes = fs::read(&report).map_err(|_| PROBE)?;
            return serde_json::from_slice(&bytes).map_err(|_| PROBE.into());
        }
        let result = cmd.arg(path).output().map_err(|_| PROBE)?;
        self.check()?;
        if !result.status.success() {
            return Err(PROBE.into());
        }
        serde_json::from_slice(&result.stdout).map_err(|_| PROBE.into())
    }
}

#[derive(Clone, Copy)]
struct Output {
    w: u32,
    h: u32,
    bitrate: &'static str,
}

fn seconds(stream: &Value) -> Res<f64> {
    stream["duration"]
        .as_str()
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|s| s.is_finite() && *s > 0.)
        .ok_or_else(|| PROBE.into())
}

impl Output {
    fn check_video(self, v: &Value, frames: u32, decoded: bool) -> Res<()> {
        let count = |key: &str| v[key].as_str().and_then(|s| s.parse::<u32>().ok());
        if v["codec_name"] != "h264"
            || v["width"] != self.w
            || v["height"] != self.h
            || v["avg_frame_rate"] != "24/1"
            || count("nb_frames") != Some(frames)
            || (decoded && count("nb_read_frames") != Some(frames))
            || (seconds(v)? - f64::from(frames) / 24.).abs() > 0.001
        {
            return Err(PROBE.into());
        }
        Ok(())
    }
}

fn audio_input(cmd: &mut Command, wav: &Path) {
    cmd.args([
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-f",
        "wav",
        "-i",
    ])
    .arg(wav);
}

fn audio_output(cmd: &mut Command) {
    cmd.args(["-c:a", "aac", "-ar", "48000", "-b:a", "192k"]);
}

fn source_filter(input: usize, start: u32, end: u32) -> String {
    // Match the review clock before selecting the half-open source interval.
    // Allow a fractional final frame, but never take a frame past the approved end.
    format!(
        "[{input}:v:0]setpts=PTS-STARTPTS,fps=24:eof_action=pass,\
        trim=start_frame={start}:end_frame={end},setpts=N"
    )
}

fn fit(w: u32, h: u32) -> String {
    format!(",scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1")
}

pub(super) fn camera_filter(index: u32, side: u32) -> String {
    // Select one absolute edit frame after the same rate conversion as picture().
    let frame = source_filter(0, index, index + 1);
    format!("{frame}{}[still]", fit(side, side))
}

fn picture(part: &Part, input: usize, output: Output) -> String {
    let Output { w, h, .. } = output;
    let clip = part.clip;
    let mut filter = source_filter(input, clip.start, clip.end);
    filter.push_str(&motion::retime(clip));
    filter.push_str(&fit(w, h));
    write!(
        filter,
        ",pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p"
    )
    .expect("writing to String");
    motion::transform(&mut filter, clip, input, w, h);
    // A dense overlay track may have forced a split inside a clip. Keep motion
    // and fades on the original clip clock until the piece is selected.
    if part.frames != clip.len() {
        write!(
            filter,
            ",trim=start_frame={}:end_frame={},setpts=N",
            part.offset,
            part.offset + part.frames
        )
        .expect("writing to String");
    }
    filter
}

fn overlay(filter: &mut String, layer: &plan::Overlay, input: usize, output: Output) {
    let at = layer.at;
    let end = at + (layer.end - layer.start);
    let size = |n: u32| ((n * layer.scale + 100) / 200) * 2;
    let trim = source_filter(input, layer.start, layer.end);
    let scale = fit(size(output.w), size(output.h));
    write!(
        filter,
        "[under{input}];{trim}{scale},setsar=1,format=yuva420p"
    )
    .expect("writing to String");
    if layer.opacity != 100 {
        write!(filter, ",lut=a='val*{}/100'", layer.opacity).expect("writing to String");
    }
    write!(
        filter,
        ",setpts=N+{at}[over{input}];[under{input}][over{input}]\
        overlay=x='(W-w)/2+W*({})/100':y='(H-h)/2+H*({})/100':\
        eof_action=pass:repeatlast=0:enable='gte(n,{at})*lt(n,{end})',format=yuv420p",
        layer.x, layer.y
    )
    .expect("writing to String");
}

fn burn(
    ctx: &Job,
    cmd: &mut Command,
    filter: &mut String,
    part: &Part,
    input: usize,
    output: Output,
) -> Res<()> {
    // One image sequence per piece, independent of the cue count. Neither
    // user text nor a user path is interpreted as part of a filter expression.
    let name = format!("title{}-{}", part.index, part.offset);
    let mut pts = Vec::with_capacity(part.titles.len() + 1);
    for (i, (at, lines)) in part.titles.iter().enumerate() {
        ctx.check()?;
        let png = ctx.dir.join(format!("{name}-{i:05}.png"));
        titles::caption(&png, output.w, output.h, lines)
            .map_err(|e| format!("{}번 컷 · {e}", part.index + 1))?;
        pts.push(*at);
    }
    pts.push(part.frames);
    cmd.args([
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-f",
        "image2",
        "-framerate",
        "24",
        "-start_number",
        "0",
        "-i",
    ])
    .arg(format!("{name}-%05d.png"));
    write!(
        filter,
        "[pic{input}];[{input}:v:0]setpts='{}'[text{input}];\
        [pic{input}][text{input}]overlay=0:0:eof_action=repeat:repeatlast=1,format=yuv420p",
        motion::timestamps(&pts)
    )
    .expect("writing to String");
    Ok(())
}

fn encode(
    ctx: &Job,
    plan: &Plan,
    parts: &[Part],
    output: Output,
    wav: Option<&Path>,
    result: &Path,
) -> Res<()> {
    let first = parts.first().ok_or(INVALID)?;
    let mut cmd = ctx.encoder()?;
    let mut graph = String::new();
    let mut splice = String::new();
    let mut input = 0;
    for (i, part) in parts.iter().enumerate() {
        ctx.check()?;
        let source = plan.sources.get(&part.clip.take).ok_or(CHANGED)?;
        movie_input(&mut cmd, &source.take.path);
        graph.push_str(&picture(part, input, output));
        input += 1;
        for layer in &part.layers {
            let source = plan.sources.get(&layer.take).ok_or(CHANGED)?;
            movie_input(&mut cmd, &source.take.path);
            overlay(&mut graph, layer, input, output);
            input += 1;
        }
        if !part.titles.is_empty() {
            burn(ctx, &mut cmd, &mut graph, part, input, output)?;
            input += 1;
        }
        write!(graph, "[v{i}];").expect("writing to String");
        write!(splice, "[v{i}]").expect("writing to String");
    }
    // Rebuild the time base from output frame indices, including one-frame edits.
    write!(
        graph,
        "{splice}concat=n={}:v=1:a=0,settb=1/24,setpts=N",
        parts.len()
    )
    .expect("writing to String");
    if let Some(wav) = wav {
        audio_input(&mut cmd, wav);
    } else {
        // Normalize only separately encoded pieces to keep the AVC headers
        // compatible across different source tags and generated mattes.
        graph.push_str(
            ",scale=out_color_matrix=bt709:out_range=tv:out_primaries=bt709:out_transfer=bt709",
        );
    }
    graph.push_str("[out]");
    // Keep large time maps out of argv. The script contains generated numbers
    // and fixed labels only, and the job directory is private.
    let script = ctx
        .dir
        .join(format!("video-{}-{}.filter", first.index, first.offset));
    write_new(&script, graph.as_bytes())?;
    cmd.arg("-/filter_complex")
        .arg(&script)
        .args(["-map", "[out]"]);
    if wav.is_some() {
        cmd.args(["-map", &format!("{input}:a:0")]);
    } else {
        // No reordered pictures across independently encoded piece boundaries.
        cmd.args(["-bf", "0", "-video_track_timescale", "24000"]);
    }
    cmd.args([
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:v",
        "h264_videotoolbox",
        "-allow_sw",
        "1",
        "-b:v",
        output.bitrate,
        "-pix_fmt",
        "yuv420p",
        "-r",
        "24",
        "-fps_mode",
        "cfr",
    ]);
    if wav.is_some() {
        audio_output(&mut cmd);
        cmd.args(["-movflags", "+faststart"]);
    }
    cmd.args(["-f", "mp4"]).arg(result);
    ctx.execute(&mut cmd, ENCODE)
}

// Both the part playlist and an unchanged master already contain the exact
// video track. Supply a new PCM mix without another generation of H.264.
fn mux_audio(ctx: &Job, mut cmd: Command, wav: &Path, result: &Path) -> Res<()> {
    audio_input(&mut cmd, wav);
    cmd.args([
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:v",
        "copy",
    ]);
    audio_output(&mut cmd);
    cmd.args(["-movflags", "+faststart", "-f", "mp4"])
        .arg(result);
    ctx.execute(&mut cmd, ENCODE)
}

pub(super) fn with_new_audio(ctx: &Job, master: &Path, wav: &Path, result: &Path) -> Res<()> {
    let mut cmd = ctx.encoder()?;
    movie_input(&mut cmd, master);
    mux_audio(ctx, cmd, wav, result)
}

pub(super) fn movie(
    ctx: &Job,
    plan: &Plan,
    preview: bool,
    wav: &Path,
    result: &Path,
) -> Res<Value> {
    let output = Output::for_edit(&plan.edit, preview);
    let parts = parts::split(&plan.edit)?;
    if parts.is_empty() {
        return Err(INVALID.into());
    }
    let unique = if parts::single_pass(&parts) {
        // The small 0.4 project stays on the single-pass path with its own audio.
        encode(ctx, plan, &parts, output, Some(wav), result)?;
        parts.len()
    } else {
        parts::join(ctx, plan, &parts, output, wav, result)?
    };
    let mut info = inspect(ctx, plan, preview, result)?;
    info["videoParts"] = json!(parts.len());
    info["reusedParts"] = json!(parts.len() - unique);
    Ok(info)
}

impl Output {
    fn for_edit(edit: &plan::Edit, preview: bool) -> Self {
        let (w, h) = edit.dimensions(preview);
        Self {
            w,
            h,
            bitrate: if preview {
                "1400k"
            } else if w.min(h) <= 480 {
                "3300k"
            } else {
                "8500k"
            },
        }
    }
}

pub(super) fn inspect(ctx: &Job, plan: &Plan, preview: bool, result: &Path) -> Res<Value> {
    inspect_tracks(ctx, &plan.edit, preview, result, true)
}

// All studio masters use 48 kHz AAC-LC. A 24 fps picture frame covers
// 2,000 samples. Count decoded blocks as well as the container duration.
fn complete_audio(a: &Value, frames: u32) -> bool {
    let blocks = a["nb_read_frames"]
        .as_str()
        .and_then(|s| s.parse::<u64>().ok());
    blocks == Some((u64::from(frames) * 2000).div_ceil(1024))
}

pub(super) fn inspect_tracks(
    ctx: &Job,
    edit: &plan::Edit,
    preview: bool,
    result: &Path,
    decode: bool,
) -> Res<Value> {
    let (w, h) = edit.dimensions(preview);
    let frames = edit.frames();
    let probe = ctx.probe(result, decode)?;
    let streams = items(&probe["streams"])?;
    let [v, a] = streams else {
        return Err(PROBE.into());
    };
    Output::for_edit(edit, preview).check_video(v, frames, decode)?;
    if a["codec_name"] != "aac"
        || a["sample_rate"] != "48000"
        || a["channels"] != 2
        || (decode && !complete_audio(a, frames))
        || (seconds(a)? - f64::from(frames) / 24.).abs() > 1024. / 48000. + 0.001
    {
        return Err(PROBE.into());
    }
    Ok(
        json!({"width":w,"height":h,"fps":24,"videoSec":seconds(v)?,"audioSec":seconds(a)?,
        "burn":edit.burn}),
    )
}

pub(super) fn subtitles(plan: &Plan, path: &Path) -> Res<Vec<String>> {
    titles::write(plan, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn edit(lengths: &[u32]) -> plan::Edit {
        let clips: Vec<_> = lengths
            .iter()
            .map(|&n| {
                json!({
                    "take":"source","start":12,"end":12+n, "script":"","captions":["","",""],
                    "volume":100,"level":100,"patches":[]
                })
            })
            .collect();
        serde_json::from_value(json!({"clips":clips,"aspect":"16:9","size":480,"burn":true}))
            .unwrap()
    }

    #[test]
    fn camera_preview_selects_one_edit_frame_for_integer_and_fractional_rates() {
        let dir = tempfile::tempdir().unwrap();
        // Every 4x4 gray frame carries its source index. At edit frame 102
        // the 30 and 30000/1001 clocks fall on opposite sides of a rounding boundary.
        let frames: Vec<u8> = (0..130).flat_map(|i| [i; 16]).collect();
        fs::write(dir.path().join("input.raw"), frames).unwrap();
        for (rate, expected) in [("24", 102u8), ("30", 128), ("30000/1001", 127)] {
            let status = Command::new(Path::new(env!("CARGO_MANIFEST_DIR")).join("media/ffmpeg"))
                .current_dir(dir.path())
                .env_remove("FFREPORT")
                .args(["-v", "error", "-nostdin", "-cpucount", "1"])
                .args([
                    "-f",
                    "rawvideo",
                    "-pixel_format",
                    "gray",
                    "-video_size",
                    "4x4",
                ])
                .args(["-framerate", rate, "-i", "input.raw"])
                .args(["-filter_complex", &camera_filter(102, 4), "-map", "[still]"])
                .args(["-f", "rawvideo", "-pix_fmt", "gray", "-y", "out.raw"])
                .status()
                .unwrap();
            assert!(status.success(), "{rate}");
            assert_eq!(
                fs::read(dir.path().join("out.raw")).unwrap(),
                [expected; 16],
                "{rate}"
            );
        }
    }

    #[test]
    fn audio_requires_the_last_decoded_block() {
        assert!(!complete_audio(&json!({"duration":"7.0"}), 168));
        assert!(!complete_audio(&json!({"nb_read_frames":"328"}), 168));
        assert!(complete_audio(&json!({"nb_read_frames":"329"}), 168));
        assert!(complete_audio(&json!({"nb_read_frames":"125"}), 64));
    }

    #[test]
    fn incomplete_or_invalid_probe_cannot_be_published() {
        let output = Output {
            w: 640,
            h: 360,
            bitrate: "1400k",
        };
        let mut v = json!({"width":640,"height":360,"codec_name":"h264","avg_frame_rate":"24/1",
            "duration":"1800.000000","nb_frames":"43200"});
        assert!(output.check_video(&v, 43200, false).is_ok());
        assert!(output.check_video(&v, 43200, true).is_err());
        v["nb_read_frames"] = json!("43200");
        assert!(output.check_video(&v, 43200, true).is_ok());
        v["duration"] = json!("NaN");
        assert!(output.check_video(&v, 43200, true).is_err());
    }
}
