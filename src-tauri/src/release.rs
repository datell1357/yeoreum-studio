//! 공개 릴리스 확인과 사용자가 선택한 macOS 배포본 열기.
use crate::Res;
use serde::{Deserialize, Serialize};
use tauri::{async_runtime::Mutex, State, Window};

const CURRENT: &str = env!("CARGO_PKG_VERSION");
const MAX_BYTES: usize = 512 * 1024;
const DOWNLOAD: &str = "https://github.com/datell1357/yeoreum-studio-releases/releases/download";
const ENCODED_NAME: &str = "%EC%97%AC%EB%A6%84%EC%8A%A4%ED%8A%9C%EB%94%94%EC%98%A4";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
    size: u64,
    browser_download_url: String,
}

struct Download {
    version: String,
    url: String,
}

/// 창에서 조회와 열기를 동시에 요청해도 한 번에 한 작업만 허용한다.
#[derive(Default)]
pub(crate) struct Updates {
    candidate: Mutex<Option<Download>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Ok,
    Missing,
    Failed,
}

#[derive(Serialize)]
pub(crate) struct Check {
    current: &'static str,
    latest: Option<String>,
    status: Status,
}

impl Check {
    fn unavailable(status: Status) -> Self {
        Self {
            current: CURRENT,
            latest: None,
            status,
        }
    }
}

fn version_numbers(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.split('.');
    let mut numbers = [0; 3];
    for number in &mut numbers {
        let part = parts.next()?;
        if (part.len() > 1 && part.starts_with('0')) || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *number = part.parse().ok()?;
    }
    parts.next().is_none().then_some(numbers)
}

fn validate(body: &str, current: &str) -> Result<Option<Download>, Status> {
    if body.len() > MAX_BYTES {
        return Err(Status::Failed);
    }
    let release: Release = serde_json::from_str(body).map_err(|_| Status::Failed)?;
    if release.draft || release.prerelease {
        return Err(Status::Failed);
    }
    let tag = release.tag_name.as_str();
    let version = tag.strip_prefix('v').unwrap_or(tag);
    let newer = version_numbers(version).ok_or(Status::Failed)?
        > version_numbers(current).ok_or(Status::Failed)?;
    let suffix = format!("-{version}-macOS-arm64.zip");
    let filename = format!("여름스튜디오{suffix}");
    let mut matches = release.assets.iter().filter(|asset| asset.name == filename);
    let asset = matches.next().ok_or(Status::Failed)?;
    if matches.next().is_some() || asset.state != "uploaded" || asset.size == 0 {
        return Err(Status::Failed);
    }

    // URL 정규화 전에 원문을 대조한다. 한글 부분의 퍼센트 인코딩만 허용한다.
    let prefix = format!("{DOWNLOAD}/{tag}/");
    let name = asset
        .browser_download_url
        .strip_prefix(&prefix)
        .and_then(|file| file.strip_suffix(&suffix))
        .ok_or(Status::Failed)?;
    if name != "여름스튜디오" && !name.eq_ignore_ascii_case(ENCODED_NAME) {
        return Err(Status::Failed);
    }
    Ok(newer.then(|| Download {
        version: version.to_owned(),
        url: format!("{prefix}{ENCODED_NAME}{suffix}"),
    }))
}

fn apply_reply(saved: &mut Option<Download>, reply: Result<String, u16>) -> Check {
    let result = match reply {
        Ok(body) => validate(&body, CURRENT),
        Err(404) => Err(Status::Missing),
        Err(_) => Err(Status::Failed),
    };
    // 정상 응답만 이전 후보를 교체하거나 철회할 수 있다.
    match result {
        Ok(candidate) => {
            *saved = candidate;
            Check {
                current: CURRENT,
                latest: saved.as_ref().map(|item| item.version.clone()),
                status: Status::Ok,
            }
        }
        Err(status) => Check::unavailable(status),
    }
}

#[cfg(not(feature = "app-qa"))]
async fn public_release() -> Result<String, u16> {
    use std::time::Duration;

    const API: &str =
        "https://api.github.com/repos/datell1357/yeoreum-studio-releases/releases/latest";
    const NO_RESPONSE: u16 = 0;
    if crate::self_check() {
        return Err(NO_RESPONSE);
    }
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .user_agent("Yeoreum-Studio")
        .build()
        .map_err(|_| NO_RESPONSE)?
        .get(API)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| NO_RESPONSE)?;
    let http = response.status().as_u16();
    if http != 200
        || response
            .content_length()
            .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err(http);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| http)? {
        if chunk.len() > MAX_BYTES - body.len() {
            return Err(http);
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| http)
}

#[tauri::command]
pub(crate) async fn check_update(window: Window, updates: State<'_, Updates>) -> Res<Check> {
    if window.label() != "main" {
        return Err("메인 창에서만 업데이트를 확인할 수 있습니다.".into());
    }
    let Ok(mut saved) = updates.candidate.try_lock() else {
        return Ok(Check::unavailable(Status::Failed));
    };
    #[cfg(feature = "app-qa")]
    let reply = crate::qa::release_fixture();
    #[cfg(not(feature = "app-qa"))]
    let reply = public_release().await;
    Ok(apply_reply(&mut saved, reply))
}

fn verified_url<'a>(saved: Option<&'a Download>, version: &str) -> Res<&'a str> {
    saved
        .filter(|item| item.version == version)
        .map(|item| item.url.as_str())
        .ok_or_else(|| "업데이트 버전을 다시 확인하세요.".into())
}

#[tauri::command]
pub(crate) async fn open_update(
    window: Window,
    updates: State<'_, Updates>,
    version: String,
) -> Res<()> {
    if window.label() != "main" || crate::self_check() {
        return Err("메인 창에서만 업데이트를 받을 수 있습니다.".into());
    }
    let saved = updates
        .candidate
        .try_lock()
        .map_err(|_| "업데이트 작업 중입니다.")?;
    let url = verified_url(saved.as_ref(), &version)?;
    #[cfg(feature = "app-qa")]
    {
        crate::qa::record_update(url)
    }
    #[cfg(not(feature = "app-qa"))]
    {
        let url = url.to_owned();
        let opened = tauri::async_runtime::spawn_blocking(move || {
            std::process::Command::new("/usr/bin/open")
                .arg(url)
                .output()
                .is_ok_and(|out| out.status.success())
        })
        .await;
        if !matches!(opened, Ok(true)) {
            return Err("기본 브라우저를 열지 못했습니다.".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn release(tag: &str) -> Value {
        let version = tag.strip_prefix('v').unwrap_or(tag);
        let name = format!("여름스튜디오-{version}-macOS-arm64.zip");
        json!({
            "tag_name": tag, "draft": false, "prerelease": false,
            "assets": [{
                "name": name, "state": "uploaded", "size": 1024,
                "browser_download_url": format!("https://github.com/datell1357/yeoreum-studio-releases/releases/download/{tag}/{name}")
            }]
        })
    }

    #[test]
    fn compares_numeric_components_and_accepts_both_tag_forms() {
        for tag in ["v0.17.10", "0.17.10"] {
            let mut data = release(tag);
            let raw = data["assets"][0]["browser_download_url"].as_str().unwrap();
            let encoded = reqwest::Url::parse(raw).unwrap().to_string();
            let item = validate(&data.to_string(), "0.17.9").unwrap().unwrap();
            assert_eq!(item.version, "0.17.10");
            assert_eq!(item.url, encoded);
            data["assets"][0]["browser_download_url"] = json!(encoded);
            let body = data.to_string();
            assert!(validate(&body, "0.9.99").unwrap().is_some());
            assert!(validate(&body, "0.17.10").unwrap().is_none());
            assert!(validate(&body, "1.0.0").unwrap().is_none());
        }
    }

    #[test]
    fn rejects_non_release_tags_and_invalid_numbers() {
        for tag in [
            "v1.0",
            "1..2",
            "1.2.3.4",
            "v01.2.3",
            "vv1.2.3",
            "V1.2.3",
            "1.2.3-rc.1",
            "1.2.3+build",
            "1.2.+3",
            "1.2.3 ",
            "18446744073709551616.0.0",
        ] {
            assert!(
                validate(&release(tag).to_string(), "0.17.1").is_err(),
                "{tag}"
            );
        }
    }

    #[test]
    fn requires_one_complete_published_zip_and_a_bounded_reply() {
        let good = release("v0.17.2");
        for (pointer, value) in [
            ("/draft", json!(true)),
            ("/prerelease", json!(true)),
            ("/draft", Value::Null),
            ("/assets/0/state", json!("starter")),
            ("/assets/0/size", json!(0)),
            ("/assets/0/name", json!("다른앱-0.17.2-macOS-arm64.zip")),
            ("/assets", json!([])),
            ("/assets", json!([good["assets"][0], good["assets"][0]])),
        ] {
            let mut bad = good.clone();
            *bad.pointer_mut(pointer).unwrap() = value;
            assert!(validate(&bad.to_string(), "0.17.1").is_err(), "{pointer}");
        }
        let mut body = good.to_string();
        body.push_str(&" ".repeat(MAX_BYTES - body.len()));
        assert!(validate(&body, "0.17.1").is_ok());
        body.push(' ');
        assert!(validate(&body, "0.17.1").is_err());
    }

    #[test]
    fn rejects_every_change_outside_the_encoded_korean_name() {
        let mut data = release("v0.17.2");
        let url = data["assets"][0]["browser_download_url"]
            .as_str()
            .unwrap()
            .to_owned();
        for (from, to) in [
            ("https:", "http:"),
            ("github.com", "github.com.invalid"),
            ("github.com", "user@github.com"),
            ("github.com", "github.com:443"),
            ("datell1357", "other"),
            ("studio-releases", "studio"),
            ("/v0.17.2/", "/0.17.2/"),
            ("/v0.17.2/", "/other/../v0.17.2/"),
            ("여름스튜디오", "%2F여름스튜디오"),
            ("-0.17.2-", "-0.17.3-"),
            ("arm64", "x64"),
            (".zip", ".zip?x"),
            (".zip", ".zip#x"),
            (".zip", ".zip.app"),
        ] {
            data["assets"][0]["browser_download_url"] = json!(url.replace(from, to));
            assert!(validate(&data.to_string(), "0.17.1").is_err(), "{to}");
        }
    }

    #[test]
    fn only_success_replaces_or_withdraws_the_verified_version() {
        let mut saved = None;
        assert!(verified_url(saved.as_ref(), "99.0.0").is_err());
        let check = apply_reply(&mut saved, Ok(release("v99.0.0").to_string()));
        assert_eq!(
            json!(check),
            json!({"current": CURRENT, "latest":"99.0.0", "status":"ok"})
        );
        for (reply, status) in [
            (Err(404), "missing"),
            (Err(503), "failed"),
            (Ok("{".into()), "failed"),
        ] {
            let check = apply_reply(&mut saved, reply);
            assert_eq!(
                json!(check),
                json!({"current":CURRENT, "latest":null, "status":status})
            );
            assert!(verified_url(saved.as_ref(), "99.0.0").is_ok());
        }
        for invalid in [CURRENT, "v99.0.0", "99.0.1", "https://github.com/"] {
            assert!(verified_url(saved.as_ref(), invalid).is_err());
        }
        apply_reply(&mut saved, Ok(release("99.0.1").to_string()));
        assert!(verified_url(saved.as_ref(), "99.0.0").is_err());
        assert!(verified_url(saved.as_ref(), "99.0.1").is_ok());
        let check = apply_reply(&mut saved, Ok(release(CURRENT).to_string()));
        assert_eq!(
            json!(check),
            json!({"current":CURRENT, "latest":null, "status":"ok"})
        );
        assert!(saved.is_none());
    }

    #[cfg(not(feature = "app-qa"))]
    #[test]
    #[ignore = "공개 GitHub 릴리스 API를 한 번 조회합니다."]
    fn live_public_release() {
        let reply = tauri::async_runtime::block_on(public_release());
        let http = match &reply {
            Ok(_) => Some(200),
            Err(0) => None,
            Err(code) => Some(*code),
        };
        let check = apply_reply(&mut None, reply);
        println!("{}", json!({"http": http, "check": check}));
        assert!(matches!(
            (http, check.status),
            (Some(200), Status::Ok) | (Some(404), Status::Missing)
        ));
    }
}
