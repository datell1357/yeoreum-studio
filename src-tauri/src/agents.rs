// One turn per local window. No shared shell, environment secrets or inherited workspace.
use crate::{addon_probe, api, knowledge::ensure_safe, workspace_sync::WorkspaceProfile, Res};
use serde_json::json;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub const LIMIT: usize = 1_048_576;
pub const STOPPED: &str = "요청을 중지했습니다.";
pub const TOO_LONG: &str = "응답이 1MB를 넘어 중지했습니다.";
pub const CLI: [&str; 4] = ["claude", "codex", "gemini", "agy"];
pub const API: [&str; 3] = ["anthropic", "openai", "google"];
const BASE_PATH: &str = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

#[derive(Default, Clone)]
pub struct Turns(Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>);
pub struct ActiveTurn {
    owner: String,
    table: Turns,
    pub cancelled: Arc<AtomicBool>,
}
impl Turns {
    pub fn start(&self, owner: &str) -> Res<ActiveTurn> {
        let mut map = self.0.lock().map_err(|_| STOPPED)?;
        if map.contains_key(owner) {
            return Err("진행 중인 응답이 있습니다.".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        map.insert(owner.into(), cancelled.clone());
        Ok(ActiveTurn {
            owner: owner.into(),
            table: self.clone(),
            cancelled,
        })
    }
    pub fn stop(&self, owner: &str) {
        if let Ok(map) = self.0.lock() {
            if let Some(token) = map.get(owner) {
                token.store(true, Ordering::Release)
            }
        }
    }
}
impl Drop for ActiveTurn {
    fn drop(&mut self) {
        if let Ok(mut map) = self.table.0.lock() {
            map.remove(&self.owner);
        }
    }
}

pub fn validate(provider: &str, model: &str) -> Res<()> {
    if !CLI.contains(&provider) && !API.contains(&provider) {
        return Err("제공사를 선택하세요.".into());
    }
    if (API.contains(&provider) && model.is_empty())
        || model.len() > 128
        || (!model.is_empty() && !model.starts_with(|ch: char| ch.is_ascii_alphanumeric()))
        || !model
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || "._-".contains(ch))
    {
        return Err("모델 ID를 확인하세요.".into());
    }
    ensure_safe(model)
}
pub trait LlmProvider {
    fn complete(
        &self,
        model: &str,
        prompt: &str,
        image: Option<&str>,
        turn: &ActiveTurn,
    ) -> Res<String>;
}
pub fn request(
    profile: &WorkspaceProfile,
    prompt: &str,
    image: Option<&str>,
    turn: &ActiveTurn,
) -> Res<String> {
    if prompt.trim().is_empty() || prompt.len() > 256 * 1024 {
        return Err("요청은 256KB까지 보낼 수 있습니다.".into());
    }
    ensure_safe(prompt)?;
    if turn.cancelled.load(Ordering::Acquire) {
        return Err(STOPPED.into());
    }
    let provider = profile
        .prefs
        .provider
        .as_deref()
        .ok_or("설정에서 AI 제공사를 선택하세요.")?;
    let model = profile.prefs.model.as_deref().unwrap_or_default();
    validate(provider, model)?;
    let text = if CLI.contains(&provider) {
        let path =
            addon_probe::executable(profile, provider).ok_or("설정에서 CLI 경로를 확인하세요.")?;
        Local { provider, path }.complete(model, prompt, image, turn)?
    } else {
        api::Direct {
            provider,
            profile: &profile.id,
        }
        .complete(model, prompt, image, turn)?
    };
    if turn.cancelled.load(Ordering::Acquire) {
        return Err(STOPPED.into());
    }
    if text.len() > LIMIT {
        return Err(TOO_LONG.into());
    }
    ensure_safe(&text)?;
    let s = text.trim();
    let body = s
        .strip_prefix("\x60\x60\x60json")
        .or_else(|| s.strip_prefix("\x60\x60\x60"))
        .and_then(|s| s.strip_suffix("\x60\x60\x60"))
        .unwrap_or(s)
        .trim();
    if !body.starts_with('{') || !body.ends_with('}') {
        return Err("응답 형식이 올바르지 않습니다. 변경 사항은 없습니다.".into());
    }
    Ok(body.into())
}

struct Local<'a> {
    provider: &'a str,
    path: PathBuf,
}
impl LlmProvider for Local<'_> {
    fn complete(
        &self,
        model: &str,
        prompt: &str,
        image: Option<&str>,
        turn: &ActiveTurn,
    ) -> Res<String> {
        let mut args = match self.provider {
            "codex" => vec![
                "exec",
                "--skip-git-repo-check",
                "--ignore-user-config",
                "--ephemeral",
                "-s",
                "read-only",
                "--disable",
                "shell_tool",
                "--disable",
                "apps",
                "--no-subagents",
                "--web-search",
                "disabled",
                "-c",
                "project_doc_max_bytes=0",
                "--color",
                "never",
            ],
            "claude" => vec![
                "--print",
                "--tools",
                "",
                "--no-session-persistence",
                "--strict-mcp-config",
                "--setting-sources",
                "",
                "--output-format",
                if image.is_some() {
                    "stream-json"
                } else {
                    "text"
                },
            ],
            "gemini" => vec![
                "--approval-mode",
                "plan",
                "--output-format",
                "text",
                "--prompt",
                "Read the request from stdin. No tools. Return JSON only.",
            ],
            "agy" => vec![
                "--sandbox",
                "--mode",
                "plan",
                "--no-server",
                "--disable-slash-commands",
                "--print",
                "Read the request from stdin. No tools. Return JSON only.",
            ],
            _ => return Err("지원하지 않는 CLI입니다.".into()),
        };
        if !model.is_empty() {
            args.extend(["--model", model])
        }
        let temp;
        let input = if let Some(data) = image {
            match self.provider {
                "codex" => {
                    temp = crate::chat::vision_tempfile(data)?;
                    args.extend(["--image", temp.path().to_str().ok_or("첨부 경로 오류")?]);
                    prompt.into()
                }
                "claude" => {
                    args.extend(["--input-format", "stream-json", "--verbose"]);
                    let image = api::image_part("anthropic", data)?;
                    format!(
                        "{}\n",
                        json!({"type":"user","message":{"role":"user","content":[image,{"type":"text","text":prompt}]}})
                    )
                }
                _ => {
                    return Err(
                        "이미지를 보낼 때는 Claude Code, Codex 또는 API를 선택하세요.".into(),
                    )
                }
            }
        } else {
            prompt.to_string()
        };
        if self.provider == "codex" {
            args.push("-")
        }
        let output = run(
            &self.path,
            &args,
            input,
            Duration::from_secs(120),
            &turn.cancelled,
        )?;
        if self.provider == "claude" && image.is_some() {
            return vision_result(&output);
        }
        Ok(output)
    }
}
// Tool and status events are never model answers. Only one completed turn is accepted.
fn vision_result(events: &str) -> Res<String> {
    const BAD: &str = "이미지 판정 결과를 읽을 수 없습니다.";
    let mut output = None;
    for line in events.lines().filter(|s| !s.trim().is_empty()) {
        let event: serde_json::Value = serde_json::from_str(line).map_err(|_| BAD)?;
        if event["type"] != "result" {
            continue;
        }
        if event["subtype"] != "success" || event["is_error"] != false || output.is_some() {
            return Err(BAD.into());
        }
        output = Some(event["result"].as_str().ok_or(BAD)?.to_owned());
    }
    output.ok_or_else(|| BAD.into())
}
pub(crate) fn terminate(child: &mut Child) {
    if matches!(child.try_wait(), Ok(None)) {
        // Only our unreaped child is eligible. Never target a process group.
        unsafe {
            libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        for _ in 0..12 {
            if child.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

// npm launchers can be symlinks. Keep only their selected nvm bin for /usr/bin/env node.
fn nvm_path(cli: &Path, home: &Path) -> Option<std::ffi::OsString> {
    use std::os::unix::fs::MetadataExt;

    let bin = cli.parent()?;
    let relative = bin
        .strip_prefix(home.join(".nvm/versions/node"))
        .ok()?
        .to_str()?;
    if !home.is_absolute()
        || !regex::Regex::new(r"\Av[0-9]+\.[0-9]+\.[0-9]+/bin\z")
            .ok()?
            .is_match(relative)
    {
        return None;
    }
    let owner = home.metadata().ok()?.uid();
    for dir in bin.ancestors().take_while(|dir| dir.starts_with(home)) {
        let meta = dir.symlink_metadata().ok()?;
        if !meta.is_dir() || meta.uid() != owner || meta.mode() & 0o022 != 0 {
            return None;
        }
    }
    let node = bin.join("node").symlink_metadata().ok()?;
    if !node.is_file()
        || node.uid() != owner
        || node.mode() & 0o100 == 0
        || node.mode() & 0o022 != 0
    {
        return None;
    }
    std::env::join_paths(std::iter::once(bin.to_owned()).chain(std::env::split_paths(BASE_PATH)))
        .ok()
}

pub(crate) fn run(
    path: &Path,
    args: &[&str],
    input: String,
    limit: Duration,
    stop: &AtomicBool,
) -> Res<String> {
    if stop.load(Ordering::Acquire) {
        return Err(STOPPED.into());
    }
    let dir = tempfile::Builder::new()
        .prefix("studio-run-")
        .tempdir()
        .map_err(|_| "임시 폴더를 만들 수 없습니다.")?;
    let search_path = std::env::var_os("HOME")
        .and_then(|home| nvm_path(path, Path::new(&home)))
        .unwrap_or_else(|| BASE_PATH.into());
    let mut cmd = Command::new(path);
    cmd.env_clear()
        .env("PATH", search_path)
        .env("LANG", "en_US.UTF-8")
        .current_dir(dir.path());
    for k in ["HOME", "USER", "TMPDIR"] {
        if let Some(v) = std::env::var_os(k) {
            cmd.env(k, v);
        }
    }
    let mut child = cmd
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "CLI를 실행할 수 없습니다.")?;
    let out = child.stdout.take().ok_or("출력 채널 없음")?;
    let mut stdin = child.stdin.take().ok_or("입력 채널 없음")?;
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut bytes = vec![];
        let result = out
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes);
        let _ = tx.send(result);
    });
    thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let start = Instant::now();
    let mut data = None;
    loop {
        if data.is_none() {
            match rx.try_recv() {
                Ok(Ok(bytes)) if bytes.len() > LIMIT => {
                    terminate(&mut child);
                    return Err(TOO_LONG.into());
                }
                Ok(Ok(bytes)) => data = Some(bytes),
                Ok(Err(_)) | Err(mpsc::TryRecvError::Disconnected) => {
                    terminate(&mut child);
                    return Err("응답 읽기 실패".into());
                }
                _ => {}
            }
        }
        let cancel = stop.load(Ordering::Acquire);
        if cancel || start.elapsed() > limit {
            terminate(&mut child);
            return Err(if cancel {
                STOPPED
            } else {
                "CLI 응답 시간 초과"
            }
            .into());
        }
        match child.try_wait() {
            Ok(Some(code)) if !code.success() => {
                return Err("CLI 로그인, 실행 옵션과 사용 한도를 확인하세요.".into())
            }
            Ok(Some(_)) if data.is_some() => {
                return String::from_utf8(data.unwrap())
                    .map_err(|_| "CLI 응답을 읽을 수 없습니다.".into())
            }
            Err(_) => {
                terminate(&mut child);
                return Err("실행 상태 확인 실패".into());
            }
            _ => thread::sleep(Duration::from_millis(20)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_node_uses_only_the_selected_nvm_bin() {
        use std::{
            fs,
            os::unix::fs::{symlink, DirBuilderExt, PermissionsExt},
        };

        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(".nvm/versions/node/v22.13.1/bin");
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o755)
            .create(&bin)
            .unwrap();
        let cli = bin.join("codex");
        let script = home.path().join("cli.js");
        fs::write(&script, "#!/usr/bin/env node\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        symlink(&script, &cli).unwrap();
        assert!(nvm_path(&cli, home.path()).is_none());

        let node = bin.join("node");
        fs::write(&node, "#!/bin/sh\nprintf 'selected'\n").unwrap();
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
        let path = nvm_path(&cli, home.path()).unwrap();
        assert_eq!(
            path,
            std::ffi::OsString::from(format!("{}:{BASE_PATH}", bin.display()))
        );
        let output = Command::new(&cli)
            .env_clear()
            .env("PATH", path)
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"selected");

        let alias = home.path().join(".nvm/versions/node/v20.0.0");
        symlink(bin.parent().unwrap(), &alias).unwrap();
        assert!(nvm_path(&alias.join("bin/codex"), home.path()).is_none());
        assert!(nvm_path(&cli, &bin).is_none());
        fs::set_permissions(&node, fs::Permissions::from_mode(0o775)).unwrap();
        assert!(nvm_path(&cli, home.path()).is_none());
    }

    #[test]
    fn vision_accepts_only_one_completed_result() {
        let init = json!({"type":"system","subtype":"init"});
        let answer = json!({"text":"밤거리"});
        let done = json!({"type":"result","subtype":"success","is_error":false,"result":answer.to_string()});
        assert_eq!(
            vision_result(&format!("{init}\n{done}\n")).unwrap(),
            answer.to_string()
        );
        for invalid in [
            init.to_string(),
            format!("{done}\n{done}"),
            "broken".into(),
            json!({"type":"result","is_error":true,"result":"실패"}).to_string(),
        ] {
            assert!(vision_result(&invalid).is_err());
        }
    }
    #[test]
    fn bounded_child_and_per_window_stop() {
        let t = Turns::default();
        let a = t.start("a").unwrap();
        let b = t.start("b").unwrap();
        assert!(t.start("a").is_err());
        let stop = a.cancelled.clone();
        let handle = thread::spawn(move || {
            run(
                Path::new("/bin/sleep"),
                &["10"],
                "".into(),
                Duration::from_secs(3),
                &stop,
            )
        });
        thread::sleep(Duration::from_millis(80));
        t.stop("a");
        assert_eq!(handle.join().unwrap().unwrap_err(), STOPPED);
        assert!(!b.cancelled.load(Ordering::Acquire));
        drop(a);
        assert!(t.start("a").is_ok());
        let test = |bin: &str, args: &[&str], text: &str, ms| {
            run(
                Path::new(bin),
                args,
                text.into(),
                Duration::from_millis(ms),
                &b.cancelled,
            )
        };
        assert_eq!(test("/bin/cat", &[], "스튜디오", 2000).unwrap(), "스튜디오");
        assert_eq!(test("/usr/bin/yes", &[], "", 2000).unwrap_err(), TOO_LONG);
        assert!(test("/bin/sleep", &["3"], "", 80)
            .unwrap_err()
            .contains("시간"));
        let vars = test("/usr/bin/env", &[], "", 2000).unwrap();
        assert!(vars
            .lines()
            .all(|line| ["HOME", "LANG", "PATH", "USER", "TMPDIR"]
                .contains(&line.split('=').next().unwrap())));
        assert!(test("/bin/pwd", &[], "", 2000)
            .unwrap()
            .contains("studio-run-"));
        for bad in ["--run", "a b", "../host", "a?key=123", "a#b", "a/b"] {
            assert!(validate("openai", bad).is_err())
        }
    }
}
