use crate::{agents, knowledge, workspace_sync::WorkspaceProfile};
use serde::Serialize;
use std::{
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::Duration,
};

const NAMES: [&str; 11] = [
    "claude",
    "codex",
    "gemini",
    "agy",
    "whisper",
    "upscale",
    "interpolation",
    "dreamina",
    "newtake",
    "ffmpeg",
    "ffprobe",
];
fn aliases(id: &str) -> Vec<&str> {
    match id {
        "whisper" => vec!["whisper-cli", "whisper", "whisper-mlx", "mlx_whisper"],
        "upscale" => vec!["realesrgan-ncnn-vulkan", "realesrgan", "upscayl-bin"],
        "interpolation" => vec!["el-fix", "elfix", "rife-ncnn-vulkan"],
        "dreamina" => vec!["dreamina-canvas", "dreamina"],
        "newtake" => vec!["newtake-mcp"],
        _ if NAMES.contains(&id) => vec![id],
        _ => vec![],
    }
}
pub fn allowed_path(id: &str, p: &Path) -> bool {
    if !p.is_absolute()
        || !p
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|s| aliases(id).contains(&s))
    {
        return false;
    }
    let Ok(meta) = p.metadata() else { return false };
    meta.is_file()
        && meta.permissions().mode() & 0o111 != 0
        && meta.permissions().mode() & 0o002 == 0
}
fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}
pub fn executable(p: &WorkspaceProfile, id: &str) -> Option<PathBuf> {
    if let Some(path) = p.prefs.bins.get(id) {
        return allowed_path(id, path).then(|| path.to_owned());
    }
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(h) = home() {
        dirs.push(h.join(".local/bin"))
    }
    if let Some(env) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&env).filter(|d| {
            d.is_absolute() && d.starts_with("/Applications")
                || d.starts_with("/opt")
                || d.starts_with("/usr")
                || home().is_some_and(|h| d.starts_with(h.join(".nvm/versions/node")))
        }))
    }
    for name in aliases(id) {
        for dir in &dirs {
            let path = dir.join(name);
            if allowed_path(id, &path) {
                return Some(path);
            }
        }
    }
    None
}
fn configured() -> bool {
    let Some(h) = home() else { return false };
    for sub in [
        ".codex/plugins/cache/newtake/newtake",
        ".claude/plugins/cache/newtake/newtake",
    ] {
        if let Ok(entries) = std::fs::read_dir(h.join(sub)) {
            if entries
                .flatten()
                .any(|e| e.path().join(".mcp.json").is_file())
            {
                return true;
            }
        }
    }
    false
}
#[derive(Serialize)]
pub struct Addon {
    pub id: String,
    pub status: String,
    pub path: Option<PathBuf>,
    pub version: Option<String>,
    pub custom: bool,
}
pub fn probe(profile: &WorkspaceProfile) -> Vec<Addon> {
    let mut items = vec![];
    for id in NAMES {
        let path = executable(profile, id);
        let custom = profile.prefs.bins.contains_key(id);
        let version = path
            .as_ref()
            .filter(|_| agents::CLI.contains(&id))
            .and_then(|binary| {
                let raw = agents::run(
                    binary,
                    &["--version"],
                    String::new(),
                    Duration::from_secs(5),
                    &AtomicBool::new(false),
                )
                .ok()?;
                let line = raw.trim().lines().next()?;
                if line.len() > 100
                    || knowledge::sensitive(line)
                    || !line.chars().any(|c| c.is_ascii_digit())
                    || line.chars().any(char::is_control)
                {
                    return None;
                }
                Some(line.to_owned())
            });
        let status = if path.is_some() {
            if agents::CLI.contains(&id) && version.is_none() {
                "unverified"
            } else {
                "installed"
            }
        } else if id == "newtake" && configured() {
            "configured"
        } else if custom {
            "broken"
        } else {
            "missing"
        };
        items.push(Addon {
            id: id.into(),
            status: status.into(),
            path,
            version,
            custom,
        })
    }
    let active = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(800))
        .build()
        .ok()
        .and_then(|client| client.get("http://127.0.0.1:8188/system_stats").send().ok())
        .filter(|r| r.status().is_success())
        .and_then(|r| {
            use std::io::Read;
            serde_json::from_reader::<_, serde_json::Value>(r.take(65536)).ok()
        })
        .is_some_and(|v| v["system"].is_object() && v["devices"].is_array());
    items.push(Addon {
        id: "comfy".into(),
        status: if active { "online" } else { "offline" }.into(),
        path: None,
        version: None,
        custom: false,
    });
    items
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_arbitrary_command() {
        assert!(!allowed_path("sh", Path::new("/bin/sh")));
        assert!(!allowed_path("codex", Path::new("/bin/sh")));
        assert!(!allowed_path("codex", Path::new("./codex")));
        assert!(!allowed_path("claude", Path::new("/tmp/claude --print")));
    }
}
