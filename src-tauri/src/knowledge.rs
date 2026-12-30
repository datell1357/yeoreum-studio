use crate::Res;
use regex::Regex;
use std::{
    fs,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Component, Path, PathBuf},
    sync::LazyLock,
};
use unicode_normalization::UnicodeNormalization;
fn credential(text: &str) -> bool {
    // Check before preview, including values in ordinary notes and pasted headers.
    let lower = text.to_lowercase();
    if [
        "-----begin",
        "bearer ",
        "sk-proj-",
        "github_pat_",
        "ghp_",
        "xoxb-",
        "xoxp-",
        "private_key",
        "비밀번호",
        "인증토큰",
        "인증 토큰",
        "비밀키",
    ]
    .iter()
    .any(|s| lower.contains(*s))
    {
        return true;
    }
    if lower
        .split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_' | '.'))
        .any(|token| {
            (token.starts_with("sk-") && token.len() >= 4)
                || (token.starts_with("akia") && token.len() >= 4)
                || (token.starts_with("eyj")
                    && token.matches('.').count() >= 2
                    && token.len() >= 30)
        })
        || lower
            .split_whitespace()
            .any(|word| word.contains("://") && word.contains('@') && word.matches(':').count() > 1)
    {
        return true;
    }
    let compact: String = lower
        .chars()
        .filter(|c| !matches!(c, ' ' | '\t' | '"' | '\'' | '_' | '-' | '`'))
        .collect();
    [
        "password",
        "passwd",
        "pwd",
        "apikey",
        "token",
        "secret",
        "authorization",
        "cookie",
        "sessionid",
        "privatekey",
        "accesskey",
        "clientsecret",
        "비밀키",
        "암호",
        "인증키",
    ]
    .iter()
    .any(|key| {
        compact
            .match_indices(key)
            .any(|(i, _)| compact[i + key.len()..].starts_with([':', '=']))
    })
}
pub const MAX_FILE: u64 = 8 * 1024 * 1024;
pub const DENIED: &str = "보호된 파일 또는 허용되지 않은 경로입니다.";
pub fn nfc(text: &str) -> String {
    text.nfc().collect()
}
pub fn path_text(path: &Path) -> String {
    nfc(&path.to_string_lossy())
}
pub fn sensitive(text: &str) -> bool {
    static PERSONAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|(?:\+82[- ]?|0)1[016789][- .]?[0-9]{3,4}[- .]?[0-9]{4}\b|\b\d{6}[- ][1-8]\d{6}\b|(?:^|[/\\\s])\.env(?:$|[.\s/\\])|(?:^|[^a-z0-9])(?:sk-|akia[A-Z0-9])|[a-z0-9_-]+_private\.key)").unwrap()
    });
    credential(text) || PERSONAL.is_match(text)
}
pub fn ensure_safe(text: &str) -> Res<()> {
    if sensitive(text) {
        Err("민감한 정보가 포함되어 처리하지 않았습니다.".into())
    } else {
        Ok(())
    }
}
pub fn valid_part(part: &str) -> bool {
    let s = nfc(part).to_lowercase();
    !s.is_empty()
        && !s.starts_with('.')
        && !s
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
        && ![
            "credential",
            "password",
            "secret",
            "token.",
            "keychain",
            "id_rsa",
            "auth.",
            "cookie",
            "api_key",
            "apikey",
            "_private.key",
            "보안키",
        ]
        .iter()
        .any(|b| s.contains(b))
        && !sensitive(&s)
}
pub fn root_dir(path: &Path) -> Res<PathBuf> {
    if !path.is_absolute() || path.parent().is_none() || path.is_symlink() || !path.is_dir() {
        return Err("사용할 수 있는 폴더를 선택하세요.".into());
    }
    let dir = path.canonicalize().map_err(|_| DENIED)?;
    if dir
        .components()
        .any(|c| matches!(c,Component::Normal(s) if !valid_part(&s.to_string_lossy())))
    {
        return Err(DENIED.into());
    }
    Ok(dir)
}
/// Every component must be local. The last component may be new.
pub fn resolve(root: &Path, rel: &str) -> Res<PathBuf> {
    if rel.is_empty() || rel.starts_with('/') || rel.split('/').any(|s| !valid_part(s)) {
        return Err(DENIED.into());
    }
    let mut path = root.to_path_buf();
    if !root.is_dir()
        || root.is_symlink()
        || path_text(&root.canonicalize().map_err(|_| DENIED)?) != path_text(root)
    {
        return Err(DENIED.into());
    }
    let mut parts = rel.split('/').peekable();
    while let Some(s) = parts.next() {
        path.push(s);
        match fs::symlink_metadata(&path) {
            Ok(m) if m.is_symlink() || (parts.peek().is_some() && !m.is_dir()) => {
                return Err(DENIED.into())
            }
            Err(e) if parts.peek().is_some() || e.kind() != std::io::ErrorKind::NotFound => {
                return Err(DENIED.into())
            }
            _ => {}
        }
    }
    Ok(path)
}
pub fn regular_original(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.is_file() && meta.nlink() == 1
}
pub fn file(path: &Path) -> Res<fs::File> {
    let f = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "원본 파일을 열 수 없습니다.")?;
    let m = f.metadata().map_err(|_| DENIED)?;
    if !regular_original(&m) {
        return Err(DENIED.into());
    }
    Ok(f)
}
pub fn read(path: &Path) -> Res<String> {
    let mut s = String::new();
    file(path)?
        .take(MAX_FILE + 1)
        .read_to_string(&mut s)
        .map_err(|_| "UTF-8 문서만 열 수 있습니다.")?;
    if s.len() as u64 > MAX_FILE {
        return Err("문서 크기는 8MB까지 지원합니다.".into());
    }
    Ok(s)
}
pub fn safe_lines(raw: &str) -> String {
    if !sensitive(raw) {
        return raw.to_owned();
    }
    let mut block = false;
    let mut result = String::new();
    for line in raw.lines() {
        if line.contains("-----BEGIN") {
            block = true
        }
        if !block && !sensitive(line) {
            result.push_str(line)
        }
        result.push('\n');
        if line.contains("-----END") {
            block = false
        }
    }
    if sensitive(&result) {
        String::new()
    } else {
        result
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guard_before_read_write_and_injection() {
        for sample in [
            "-----BEGIN",
            "sk-test",
            "ghp_test",
            "Bearer test",
            "AKIA",
            "비밀키: 예시",
            ".env",
            "api_key = example",
            "010-0000-0000",
            "a@b.example",
        ] {
            assert!(sensitive(sample), "{sample}")
        }
        assert!(!sensitive("해상도 480p, task-plan.md"));
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::os::unix::fs::symlink(&root, root.join("link")).unwrap();
        for rel in [
            "/x",
            "../x",
            ".env",
            "credentials.md",
            "secret_file.md",
            "key_private.key",
            "보안키",
            "link/n.md",
        ] {
            assert!(resolve(&root, rel).is_err(), "{rel}")
        }
        assert_eq!(
            safe_lines(
                "도입\n-----BEGIN PRIVATE KEY-----\n금지된 청크\n-----END PRIVATE KEY-----\n결론"
            ),
            "도입\n\n\n\n결론\n"
        );
    }
}
