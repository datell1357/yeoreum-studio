//! Only the bounded, silent 24 fps proxy is uploaded. Never point ComfyUI at a work file.
use super::*;
use std::{
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const BAD: &str = "H.264 MP4의 해상도, 재생 길이와 실제 프레임 수를 확인하세요.";
pub(super) const MAX_SOURCE: u64 = 64 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Clip {
    pub width: u32,
    pub height: u32,
    pub frames: u32,
}

impl Clip {
    pub fn new(w: u32, h: u32, frames: u32) -> Res<Self> {
        if w.min(h) < 120 || w.max(h) > 4096 || w * h > 8_400_000 {
            return Err(BAD.into());
        }
        if frames < 48 {
            return Err("사용 가능한 구간이 2초 이상인 영상을 선택하세요.".into());
        }
        let edge = w.min(h);
        // Even dimensions for the bundled VideoToolbox encoder, then exact 4x.
        let long = ((w.max(h) * 60 + edge / 2) / edge).min(107) * 8;
        let (width, height) = if w >= h { (long, 480) } else { (480, long) };
        Ok(Self {
            width,
            height,
            frames: frames.min(72),
        })
    }

    pub fn prepare(self, app: &AppHandle, source: &Path, hash: &str) -> Res<Vec<u8>> {
        let tmp = tempfile::tempdir().map_err(msg)?;
        let dir = tmp.path();
        let original = dir.join("source.mp4");
        let mut reader = knowledge::file(source)?.take(MAX_SOURCE + 1);
        let size = std::io::copy(
            &mut reader,
            &mut fs::File::create_new(&original).map_err(msg)?,
        )
        .map_err(msg)?;
        if size > MAX_SOURCE || file_hash(&original)? != hash {
            return Err(CHANGED.into());
        }

        let (w, h) = (self.width / 4, self.height / 4);
        let filter = format!("setpts=PTS-STARTPTS,fps=24,scale={w}:{h}:flags=area:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p");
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
            "-max_alloc",
            "67108864",
            "-max_pixels",
            "8400000",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-enable_drefs",
            "0",
            "-i",
            "source.mp4",
            "-map",
            "0:v:0",
            "-an",
            "-sn",
            "-dn",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-vf",
            &filter,
            "-frames:v",
            &self.frames.to_string(),
            "-threads",
            "1",
            "-c:v",
            "h264_videotoolbox",
            "-allow_sw",
            "1",
            "-b:v",
            "1000k",
            "-fs",
            "4194304",
            "proxy.mp4",
        ]);
        run(cmd)?;
        let proxy = dir.join("proxy.mp4");
        Self {
            width: w,
            height: h,
            ..self
        }
        .verify(app, &proxy)?;
        read_blob(&proxy, 4 << 20)
    }

    pub fn verify(self, app: &AppHandle, path: &Path) -> Res<()> {
        let mut cmd = previs::command(app, "ffprobe", path.parent().ok_or(DENIED)?)?;
        cmd.args(["-v","error","-protocol_whitelist","file","-threads","1","-cpucount","1",
            "-max_alloc","67108864","-max_pixels","524288","-f","mov","-enable_drefs","0",
            "-select_streams","v:0","-count_frames","-read_intervals","%+#73",
            "-show_entries","stream=codec_name,width,height,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames,duration:format=nb_streams",
            "-of","json"]).arg(path);
        let data: Value = serde_json::from_slice(&run(cmd)?).map_err(|_| BAD)?;
        self.check(&data)
    }

    fn check(self, data: &Value) -> Res<()> {
        let stream = &data["streams"][0];
        let n = self.frames.to_string();
        if data["format"]["nb_streams"] != 1
            || stream["codec_name"] != "h264"
            || stream["width"] != self.width
            || stream["height"] != self.height
            || stream["avg_frame_rate"] != "24/1"
            || stream["r_frame_rate"] != "24/1"
            || stream["nb_frames"] != n
            || stream["nb_read_frames"] != n
            || !stream["duration"]
                .as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .is_some_and(|d| (d - self.frames as f64 / 24.).abs() < 0.001)
        {
            return Err(BAD.into());
        }
        Ok(())
    }
}

fn run(mut cmd: Command) -> Res<Vec<u8>> {
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| BAD)?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                return child
                    .wait_with_output()
                    .map(|o| o.stdout)
                    .map_err(|_| BAD.into())
            }
            Ok(Some(_)) => return Err(BAD.into()),
            Ok(None) if start.elapsed() < Duration::from_secs(20) => {
                std::thread::sleep(Duration::from_millis(25))
            }
            _ => {
                crate::agents::terminate(&mut child);
                return Err("영상 처리 제한 시간 20초를 넘었습니다.".into());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn short_edge_and_decoded_frame_count() {
        let clip = Clip::new(432, 768, 60).unwrap();
        assert_eq!((clip.width, clip.height, clip.frames), (480, 856, 60));
        assert_eq!(Clip::new(1920, 1080, 500).unwrap().frames, 72);
        assert!(Clip::new(432, 768, 47).is_err());
        assert!(Clip::new(u32::MAX, 768, 60).is_err());
        let mut data = json!({"format":{"nb_streams":1},"streams":[{"codec_name":"h264","width":480,"height":856,
            "avg_frame_rate":"24/1","r_frame_rate":"24/1","nb_frames":"60","nb_read_frames":"60","duration":"2.500000"}]});
        assert!(clip.check(&data).is_ok());
        data["streams"][0]["nb_read_frames"] = json!("59");
        assert!(clip.check(&data).is_err());
    }
}
