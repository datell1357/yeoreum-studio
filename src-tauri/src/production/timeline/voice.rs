use super::*;
use crate::{addon_probe, agents};
use std::{sync::atomic::AtomicBool, time::Duration};
use unicode_normalization::UnicodeNormalization;

const MISSING: &str = "설정에서 whisper-cli와 다국어 GGML 모델 파일을 연결하세요.";
fn model_file(path: &Path) -> Res<()> {
    let mut magic = [0u8; 4];
    if !path.is_absolute()
        || path.extension().is_none_or(|s| s != "bin")
        || path.is_symlink()
        || path
            .file_name()
            .is_none_or(|s| !knowledge::valid_part(&s.to_string_lossy()))
    {
        return Err(MISSING.into());
    }
    let mut f = knowledge::file(path)?;
    if !(10_000_000..=5_000_000_000).contains(&f.metadata().map_err(msg)?.len())
        || f.read_exact(&mut magic).is_err()
        || &magic != b"lmgg"
        || path
            .file_stem()
            .is_some_and(|s| s.to_string_lossy().contains(".en"))
    {
        return Err("다국어 인식용 GGML .bin 파일을 선택하세요.".into());
    }
    Ok(())
}
fn engine(p: &WorkspaceProfile) -> Option<PathBuf> {
    addon_probe::executable(p, "whisper")
        .filter(|path| path.file_name().is_some_and(|s| s == "whisper-cli"))
}
pub(super) fn status(p: &WorkspaceProfile) -> Value {
    let model = p
        .prefs
        .whisper_model
        .as_ref()
        .filter(|path| model_file(path).is_ok());
    json!({"installed":engine(p).is_some(),"model":model.and_then(|m|m.file_name()).map(|s|s.to_string_lossy())})
}
pub(crate) fn choose_model() -> Res<Option<PathBuf>> {
    #[cfg(not(feature = "app-qa"))]
    let chosen = rfd::FileDialog::new()
        .set_title("한국어 음성 인식 모델 선택")
        .add_filter("Whisper GGML", &["bin"])
        .pick_file();
    #[cfg(feature = "app-qa")]
    let chosen = Some(
        std::env::current_dir()
            .map_err(msg)?
            .join("_작업/4단계/ggml-small.bin"),
    );
    if let Some(path) = &chosen {
        model_file(path)?;
    }
    Ok(chosen)
}
pub(super) fn say(out: &Path, line: &str, stop: &AtomicBool) -> Res<()> {
    // Read from stdin. Text is never a command-line option and audio never goes to speakers.
    agents::run(
        Path::new("/usr/bin/say"),
        &[
            "-v",
            "Yuna",
            "-r",
            "165",
            "-o",
            out.to_str().ok_or(DENIED)?,
            "-f",
            "-",
        ],
        line.to_owned(),
        Duration::from_secs(60),
        stop,
    )
    .map_err(|_| "Mac 한국어 음성을 확인하세요. 유나 음성이 필요합니다.")?;
    if knowledge::file(out)?.metadata().map_err(msg)?.len() <= 4096 {
        return Err("합성한 음성이 비어 있습니다. 한국어 음성을 확인하세요.".into());
    }
    Ok(())
}

fn normalized(s: &str) -> Vec<char> {
    static PUNCT: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"[\p{P}\s]+").unwrap());
    PUNCT
        .replace_all(&s.nfc().collect::<String>(), "")
        .chars()
        .flat_map(char::to_lowercase)
        .collect()
}
fn compare(script: &str, transcript: &str) -> Res<Value> {
    let a = normalized(script);
    let b = normalized(transcript);
    if a.is_empty() {
        return Err("클립에 대사를 먼저 적으세요.".into());
    }
    if b.is_empty() {
        return Err("최종 음성에서 대사를 찾지 못했습니다.".into());
    }
    // Bound memory for long-form work. Include the full originals and the exact span
    // between the matching prefix and suffix even when several words changed.
    let head = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let tail = a[head..]
        .iter()
        .rev()
        .zip(b[head..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let delta = |v: &[char]| v[head..v.len() - tail].iter().collect::<String>();
    Ok(
        json!({"script":script,"transcript":transcript,"matched":a==b,"expected":delta(&a),"heard":delta(&b),
        "start":head,"characters":a.len(),"recognized":b.len()}),
    )
}

pub(super) fn transcribe(
    ctx: &render::Job,
    profile: &WorkspaceProfile,
    movie: &Path,
    script: &str,
) -> Res<Value> {
    if normalized(script).is_empty() {
        return Err("클립에 대사를 먼저 적으세요.".into());
    }
    let cli = engine(profile).ok_or(MISSING)?;
    let model = profile.prefs.whisper_model.as_ref().ok_or(MISSING)?;
    model_file(model)?;
    let wav = ctx.dir.join("dialogue.wav");
    let mut cmd = ctx.encoder()?;
    render::movie_input(&mut cmd, movie);
    cmd.args([
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
    ])
    .arg(&wav);
    ctx.execute(&mut cmd, "최종 음성을 추출할 수 없습니다.")?;
    let mut decoded = knowledge::file(&wav)?;
    let mut buf = [0u8; 16384];
    let mut nonzero = 0;
    loop {
        let n = decoded.read(&mut buf).map_err(msg)?;
        if n == 0 {
            break;
        }
        nonzero += buf[..n]
            .as_chunks::<2>()
            .0
            .iter()
            .filter(|s| i16::from_le_bytes(**s).unsigned_abs() > 150)
            .count();
        if nonzero >= 400 {
            break;
        }
    }
    if nonzero < 400 {
        return Err("무음이거나 대사가 너무 짧습니다.".into());
    }
    let out = ctx.dir.join("heard");
    agents::run(
        &cli,
        &[
            "-m",
            model.to_str().ok_or(MISSING)?,
            "-l",
            "ko",
            "-t",
            "1",
            "-ng",
            "-nt",
            "-np",
            "-f",
            wav.to_str().ok_or(DENIED)?,
            "-otxt",
            "-of",
            out.to_str().ok_or(DENIED)?,
        ],
        String::new(),
        Duration::from_secs(3600),
        ctx.stop,
    )
    .map_err(|_| "로컬 음성 인식이 중단됐습니다. 실행 파일과 모델을 확인하세요.")?;
    let heard = String::from_utf8(read_blob(&out.with_extension("txt"), 1 << 20)?).map_err(msg)?;
    let text = heard.split_whitespace().collect::<Vec<_>>().join(" ");
    knowledge::ensure_safe(&text)?;
    let mut result = compare(script, &text)?;
    result["audio"] = json!(file_hash(&wav)?);
    result["engine"] = json!("whisper-cli");
    result["model"] = json!(file_hash(model)?);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_korean_and_nonempty_differences() {
        let a = "내일 만나요! OK.";
        assert_eq!(
            compare(a, &a.nfd().collect::<String>()).unwrap()["matched"],
            true
        );
        assert_eq!(compare(a, "내일만나요ok").unwrap()["matched"], true);
        assert_eq!(compare(a, "매일 만나요 OK").unwrap()["heard"], "매");
        assert_eq!(compare(a, "내일 만나요").unwrap()["expected"], "ok");
        assert_eq!(compare(a, "내일 또 만나요 OK").unwrap()["heard"], "또");
        assert_eq!(compare("3+2", "32").unwrap()["matched"], false);
        assert!(compare("", "").is_err() && compare(a, "..").is_err());
    }
}
