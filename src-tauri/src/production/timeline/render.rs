use super::*;
use std::{
    ffi::{c_char, CString},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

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
        self.check()?;
        let mut child = cmd
            .stdout(Stdio::null())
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
        if count {
            cmd.arg("-count_frames");
        }
        let result=cmd.args(["-show_entries","stream=codec_type,codec_name,width,height,avg_frame_rate,pix_fmt,sample_rate,channels,nb_frames,nb_read_frames,start_time,duration","-of","json"]).arg(path).output().map_err(|_|PROBE)?;
        if !result.status.success() {
            return Err(PROBE.into());
        }
        serde_json::from_slice(&result.stdout).map_err(|_| PROBE.into())
    }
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
fn caption(path: &Path, width: u32, height: u32, cues: &[String; 3]) -> Res<()> {
    let p = CString::new(path.to_str().ok_or(DENIED)?).map_err(msg)?;
    let text = cues
        .iter()
        .map(|s| CString::new(s.trim()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(msg)?;
    // The strings and destination are kept alive until ImageIO finishes.
    let code = unsafe {
        ys_caption(
            p.as_ptr(),
            width as i32,
            height as i32,
            text[0].as_ptr(),
            text[1].as_ptr(),
            text[2].as_ptr(),
        )
    };
    match code {
        1 => Ok(()),
        -1 => Err("안전 영역에 비해 자막이 깁니다. 문장을 줄이거나 SRT로만 출력하세요.".into()),
        _ => Err("자막을 배치할 수 없습니다.".into()),
    }
}

pub(super) fn movie(
    ctx: &Job,
    plan: &Plan,
    preview: bool,
    wav: &Path,
    result: &Path,
) -> Res<Value> {
    let (w, h) = plan.edit.dimensions(preview);
    let frames = plan.edit.frames();
    let mut cmd = ctx.encoder()?;
    let mut chain = Vec::new();
    let mut splice = String::new();
    let mut index = 0;
    for (i, c) in plan.edit.clips.iter().enumerate() {
        movie_input(&mut cmd, &plan.sources[&c.take].take.path);
        let filter=format!("[{index}:v:0]setpts=PTS-STARTPTS,fps=24,trim=start_frame={}:end_frame={},setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p",c.start,c.end);
        index += 1;
        if plan.edit.burn && c.captions.iter().any(|v| !v.trim().is_empty()) {
            let png = ctx.dir.join(format!("titles{i}.png"));
            caption(&png, w, h, &c.captions).map_err(|e| format!("{}번 컷 · {e}", i + 1))?;
            cmd.args([
                "-protocol_whitelist",
                "file",
                "-threads",
                "1",
                "-framerate",
                "24",
                "-i",
            ])
            .arg(&png);
            chain.push(format!("{filter}[b{i}]"));
            chain.push(format!("[b{i}][{index}:v:0]overlay=0:0:eof_action=repeat:repeatlast=1,format=yuv420p[v{i}]"));
            index += 1;
        } else {
            chain.push(format!("{filter}[v{i}]"))
        }
        splice.push_str(&format!("[v{i}]"));
    }
    // Rebuild the time base from output frame indices, including one-frame edits.
    chain.push(format!(
        "{splice}concat=n={}:v=1:a=0,setpts=N/(24*TB)[out]",
        plan.edit.clips.len()
    ));
    cmd.args([
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-f",
        "wav",
        "-i",
    ])
    .arg(wav)
    .args([
        "-filter_complex",
        &chain.join(";"),
        "-map",
        "[out]",
        "-map",
        &format!("{index}:a:0"),
        "-map_metadata",
        "-1",
        "-c:v",
        "h264_videotoolbox",
        "-allow_sw",
        "1",
        "-b:v",
        if preview {
            "1400k"
        } else if w.min(h) <= 480 {
            "3300k"
        } else {
            "8500k"
        },
        "-pix_fmt",
        "yuv420p",
        "-r",
        "24",
        "-fps_mode",
        "cfr",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
    ])
    .arg(result);
    ctx.execute(&mut cmd, ENCODE)?;
    let probe = ctx.probe(result, true)?;
    let streams = items(&probe["streams"])?;
    if streams.len() != 2 {
        return Err(PROBE.into());
    }
    let (v, a) = (&streams[0], &streams[1]);
    let actual = |s: &Value| {
        s["duration"]
            .as_str()
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(-1.)
    };
    let duration = f64::from(frames) / 24.;
    // FFprobe reports frame counts as decimal strings in JSON.
    let count = |key: &str| v[key].as_str().and_then(|s| s.parse::<u32>().ok());
    if v["codec_name"] != "h264"
        || v["width"] != w
        || v["height"] != h
        || v["avg_frame_rate"] != "24/1"
        || count("nb_read_frames") != Some(frames)
        || count("nb_frames") != Some(frames)
        || (actual(v) - duration).abs() > 0.001
        || a["codec_name"] != "aac"
        || a["sample_rate"] != "48000"
        || a["channels"] != 2
        || (actual(a) - duration).abs() > 1024. / 48000. + 0.001
    {
        return Err(PROBE.into());
    }
    Ok(
        json!({"width":w,"height":h,"fps":24,"videoSec":actual(v),"audioSec":actual(a),"burn":plan.edit.burn}),
    )
}

fn stamp(frame: u32) -> String {
    let ms = (u64::from(frame) * 1000 + 12) / 24;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3600000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}
pub(super) fn subtitles(plan: &Plan, path: &Path) -> Res<Vec<String>> {
    let mut files = vec![];
    for (i, lang) in ["ko", "en", "ja"].iter().enumerate() {
        let mut s = String::new();
        let (mut at, mut no) = (0, 0);
        for c in &plan.edit.clips {
            let end = at + c.len();
            let text = c.captions[i].trim();
            if !text.is_empty() {
                no += 1;
                s.push_str(&format!(
                    "{no}\r\n{} --> {}\r\n{text}\r\n\r\n",
                    stamp(at),
                    stamp(end)
                ));
            }
            at = end;
        }
        if !s.is_empty() {
            let name = format!("자막.{lang}.srt");
            write_new(&path.join(&name), s.as_bytes())?;
            files.push(name);
        }
    }
    Ok(files)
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
}
