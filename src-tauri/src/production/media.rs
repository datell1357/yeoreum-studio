//! Decode only local, verified files. Both tracks start on the same 24 Hz grid.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::process::Stdio;
const BAD: &str = "지원하는 H.264 MP4 영상 또는 PNG·JPEG 이미지를 확인하세요.";
const DAMAGED: &str = "검수 프레임이 변경됐습니다. 원본에서 다시 추출하세요.";
const MAX_FRAMES: u32 = 14_400;

#[derive(Clone, serde::Serialize, Deserialize)]
pub(super) struct Info {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration: f64,
    pub hash: String,
    pub kind: String,
}
fn ratio(v: &str) -> Option<f64> {
    let (n, d) = v.split_once('/')?;
    Some(n.parse::<f64>().ok()? / d.parse::<f64>().ok()?)
}
pub(super) fn image_ext(header: &[u8]) -> Res<&'static str> {
    if header.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("png")
    } else if header.starts_with(b"\xff\xd8\xff") {
        Ok("jpg")
    } else {
        Err(BAD.into())
    }
}
pub(super) fn inspect(app: &AppHandle, path: &Path, ext: &str) -> Res<Info> {
    let dir = path.parent().ok_or(DENIED)?;
    let video = ext == "mp4";
    if !matches!(ext, "mp4" | "jpg" | "jpeg" | "png") {
        return Err(BAD.into());
    }
    let f = knowledge::file(path)?;
    let len = f.metadata().map_err(msg)?.len();
    if len < 32 || len > if video { 512 << 20 } else { 32 << 20 } {
        return Err("파일 크기를 확인하세요. 영상은 512MB, 이미지는 32MB까지 지원합니다.".into());
    }
    let mut header = [0u8; 12];
    (&f).read_exact(&mut header).map_err(msg)?;
    if !match ext {
        "mp4" => &header[4..8] == b"ftyp",
        "png" => image_ext(&header)? == "png",
        _ => image_ext(&header)? == "jpg",
    } {
        return Err(BAD.into());
    }
    let mut command = previs::command(app, "ffprobe", dir)?;
    command.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-threads",
        "1",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height,avg_frame_rate,duration,nb_frames",
        "-of",
        "json",
    ]);
    if video {
        command.args(["-f", "mov", "-enable_drefs", "0"]);
    }
    let output = command.arg(path).output().map_err(msg)?;
    if !output.status.success() {
        return Err(BAD.into());
    }
    let probe: Value = serde_json::from_slice(&output.stdout).map_err(|_| BAD)?;
    let stream = &probe["streams"][0];
    if stream["codec_name"]
        != match ext {
            "mp4" => "h264",
            "png" => "png",
            _ => "mjpeg",
        }
    {
        return Err(BAD.into());
    }
    let dimension = |key: &str| {
        stream[key]
            .as_u64()
            .filter(|n| (1..=8192).contains(n))
            .map(|v| v as u32)
            .ok_or(BAD)
    };
    let width = dimension("width")?;
    let height = dimension("height")?;
    if width * height > if video { 10_000_000 } else { 40_000_000 } {
        return Err(BAD.into());
    }
    let (fps, duration) = if video {
        (
            stream["avg_frame_rate"]
                .as_str()
                .and_then(ratio)
                .filter(|v| (1.0..=240.).contains(v))
                .ok_or(BAD)?,
            stream["duration"]
                .as_str()
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| (0.001..=600.).contains(v))
                .ok_or(BAD)?,
        )
    } else {
        (0., 0.)
    };
    let hash = file_hash(path)?;
    // Probe metadata alone cannot establish that the payload decodes.
    let tmp = tempfile::tempdir().map_err(msg)?;
    let mut decode = decoder(app, tmp.path(), path, video)?;
    let ok = decode
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale=16:16",
            "-threads",
            "1",
            "-c:v",
            "png",
            "-f",
            "image2",
            "frame%01d.png",
        ])
        .status()
        .map_err(msg)?;
    if !ok.success() || !tmp.path().join("frame1.png").is_file() {
        return Err(BAD.into());
    }
    Ok(Info {
        width,
        height,
        fps,
        duration,
        hash,
        kind: if video { "video" } else { "image" }.into(),
    })
}
fn decoder(app: &AppHandle, dir: &Path, input: &Path, video: bool) -> Res<std::process::Command> {
    let mut cmd = previs::command(app, "ffmpeg", dir)?;
    cmd.args([
        "-v",
        "error",
        "-nostdin",
        "-n",
        "-xerror",
        "-cpucount",
        "1",
        "-threads",
        "1",
        "-filter_threads",
        "1",
        "-protocol_whitelist",
        "file",
    ]);
    if video {
        cmd.args(["-f", "mov", "-enable_drefs", "0"]);
    }
    cmd.arg("-i")
        .arg(input)
        .args(["-map", "0:v:0", "-an", "-sn", "-dn"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}
pub(super) fn extract(
    app: &AppHandle,
    dir: &Path,
    input: &Path,
    video: bool,
    track: &str,
    max: u32,
) -> Res<Vec<String>> {
    let name = format!("{track}%05d.png");
    let mut cmd = decoder(app, dir, input, video)?;
    let scale = if track == "s" { 144 } else { 576 };
    let mut vf = format!(
        "scale={scale}:{scale}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1"
    );
    if video {
        vf = format!("setpts=PTS-STARTPTS,fps=24,{vf}");
    }
    let count = if video { max.clamp(1, MAX_FRAMES) } else { 1 };
    let ok = cmd
        .args([
            "-vf",
            &vf,
            "-frames:v",
            &count.to_string(),
            "-threads",
            "1",
            "-c:v",
            "png",
            "-start_number",
            "0",
            &name,
        ])
        .status()
        .map_err(msg)?;
    if !ok.success() {
        return Err("프레임 추출에 실패했습니다. 원본 형식과 여유 공간을 확인하세요.".into());
    }
    let mut hashes = Vec::new();
    for i in 0..count {
        let path = dir.join(format!("{track}{i:05}.png"));
        if !path.exists() {
            break;
        }
        hashes.push(file_hash(&path)?)
    }
    if hashes.is_empty() {
        return Err(BAD.into());
    }
    Ok(hashes)
}
pub(super) fn image(dir: &Path, track: &str, i: usize, checks: &Value) -> Res<Value> {
    let hash = checks[track]
        .get(i)
        .and_then(Value::as_str)
        .ok_or(DAMAGED)?;
    let path = resolve(dir, &format!("{track}{i:05}.png"))?;
    let bytes = read_blob(&path, 2 << 20)?;
    if ws::sha(&bytes) != hash {
        return Err(DAMAGED.into());
    }
    Ok(json!(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(bytes)
    )))
}
