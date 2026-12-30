use crate::{
    agents::{ActiveTurn, LlmProvider, API, LIMIT, STOPPED, TOO_LONG},
    Res,
};
use reqwest::{
    header::{HeaderName, HeaderValue},
    redirect::Policy,
    Client,
};
use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};
use serde_json::{json, Value};
use std::{
    ffi::{c_char, CStr, CString},
    sync::{atomic::Ordering, mpsc},
    time::Duration,
};
use zeroize::Zeroizing;

const SERVICE: &str = "studio.yeoreum.desktop.llm";
const LOGIN: &str = "설정에서 이 작업 공간의 API 키를 확인하세요.";
const STREAM: &str = "AI 응답이 완전하지 않아 적용하지 않았습니다.";
const CONNECTION: &str = "AI 서비스에 연결할 수 없습니다. 네트워크와 설정을 확인하세요.";

type Store = extern "C" fn(*const c_char, *const c_char) -> bool;
extern "C" {
    fn ys_key_dialog(
        account: *const c_char,
        provider: *const c_char,
        remove: bool,
        store: Store,
    ) -> i32;
}
fn account(profile: &str, provider: &str) -> Res<String> {
    if !API.contains(&provider) || uuid::Uuid::parse_str(profile).is_err() {
        return Err("제공사와 작업 공간을 다시 선택하세요.".into());
    }
    Ok(format!("{profile}.{provider}"))
}
extern "C" fn store(a: *const c_char, v: *const c_char) -> bool {
    if a.is_null() {
        return false;
    }
    let Ok(name) = unsafe { CStr::from_ptr(a) }.to_str() else {
        return false;
    };
    if v.is_null() {
        return delete_generic_password(SERVICE, name).is_ok();
    }
    let Ok(key) = unsafe { CStr::from_ptr(v) }.to_str() else {
        return false;
    };
    let k = key.trim();
    (8..=2048).contains(&k.len())
        && k.bytes().all(|b| b.is_ascii_graphic())
        && set_generic_password(SERVICE, name, k.as_bytes()).is_ok()
}
pub fn edit_key(app: &tauri::AppHandle, profile: &str, provider: &str, remove: bool) -> Res<bool> {
    let name = CString::new(account(profile, provider)?).map_err(|_| LOGIN)?;
    let label = CString::new(match provider {
        "anthropic" => "Anthropic",
        "openai" => "OpenAI",
        _ => "Google Gemini",
    })
    .map_err(|_| LOGIN)?;
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(unsafe { ys_key_dialog(name.as_ptr(), label.as_ptr(), remove, store) });
    })
    .map_err(|_| LOGIN)?;
    match rx.recv() {
        Ok(0) => Ok(false),
        Ok(1) => Ok(true),
        _ => Err("키체인 권한과 입력값을 확인하세요.".into()),
    }
}
pub fn image_part(provider: &str, data: &str) -> Res<Value> {
    let raw = data
        .strip_prefix("data:image/jpeg;base64,")
        .ok_or("이미지를 확인하세요.")?;
    if raw.is_empty() || raw.len() > 6 * 1024 * 1024 {
        return Err("이미지가 비어 있거나 너무 큽니다.".into());
    }
    match provider {
        "openai" => Ok(json!({"type":"input_image","image_url":data})),
        "anthropic" => Ok(
            json!({"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":raw}}),
        ),
        "google" => Ok(json!({"inlineData":{"mimeType":"image/jpeg","data":raw}})),
        _ => Err("지원하지 않는 제공사입니다.".into()),
    }
}
fn payload(provider: &str, model: &str, prompt: &str, image: Option<&str>) -> Res<(String, Value)> {
    crate::agents::validate(provider, model)?;
    let mut parts = vec![];
    if let Some(data) = image {
        parts.push(image_part(provider, data)?)
    }
    parts.push(match provider {
        "openai" => json!({"type":"input_text","text":prompt}),
        "anthropic" => json!({"type":"text","text":prompt}),
        _ => json!({"text":prompt}),
    });
    match provider{
        "openai"=>Ok(("https://api.openai.com/v1/responses".into(),json!({"model":model,"stream":true,"store":false,"input":[{"role":"user","content":parts}]}))),
        "anthropic"=>Ok(("https://api.anthropic.com/v1/messages".into(),json!({"model":model,"stream":true,"max_tokens":8192,"messages":[{"role":"user","content":parts}]}))),
        "google"=>Ok((format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse"),json!({"contents":[{"role":"user","parts":parts}]}))),
        _=>Err(LOGIN.into())
    }
}
#[derive(Default)]
struct Events {
    carry: Vec<u8>,
    data: String,
    output: String,
    done: bool,
    wire: usize,
}
impl Events {
    fn push(&mut self, provider: &str, bytes: &[u8]) -> Res<()> {
        self.wire += bytes.len();
        if self.wire > LIMIT * 8 {
            return Err(TOO_LONG.into());
        }
        self.carry.extend_from_slice(bytes);
        let mut start = 0;
        while let Some(len) = self.carry[start..].iter().position(|&b| b == b'\n') {
            let line = std::str::from_utf8(&self.carry[start..start + len])
                .map_err(|_| STREAM)?
                .trim_end_matches('\r');
            start += len + 1;
            if let Some(data) = line.strip_prefix("data:") {
                if !self.data.is_empty() {
                    self.data.push('\n')
                }
                self.data.push_str(data.trim_start());
                if self.data.len() > LIMIT * 2 {
                    return Err(TOO_LONG.into());
                }
            } else if line.is_empty() && !self.data.is_empty() {
                let data = std::mem::take(&mut self.data);
                if data != "[DONE]" {
                    self.accept(provider, serde_json::from_str(&data).map_err(|_| STREAM)?)?;
                }
            }
        }
        self.carry.drain(..start);
        if self.carry.len() > LIMIT * 2 {
            return Err(TOO_LONG.into());
        }
        Ok(())
    }
    fn accept(&mut self, provider: &str, v: Value) -> Res<()> {
        if v.get("error").is_some() || !v.is_object() {
            return Err(STREAM.into());
        }
        let kind = v["type"].as_str().unwrap_or("");
        match (provider, kind) {
            (_, "error" | "response.failed" | "response.incomplete" | "response.refusal.delta") => {
                return Err(STREAM.into())
            }
            ("openai", "response.output_text.delta") => {
                self.output.push_str(v["delta"].as_str().ok_or(STREAM)?)
            }
            ("openai", "response.completed") => self.done = true,
            ("anthropic", "content_block_delta") if v["delta"]["type"] == "text_delta" => self
                .output
                .push_str(v["delta"]["text"].as_str().ok_or(STREAM)?),
            ("anthropic", "message_delta")
                if matches!(
                    v["delta"]["stop_reason"].as_str(),
                    Some("max_tokens" | "refusal" | "tool_use")
                ) =>
            {
                return Err(STREAM.into())
            }
            ("anthropic", "message_stop") => self.done = true,
            ("google", _) => {
                let candidate = &v["candidates"][0];
                if let Some(parts) = candidate["content"]["parts"].as_array() {
                    for part in parts {
                        if part["thought"] != true {
                            self.output.push_str(part["text"].as_str().unwrap_or(""))
                        }
                    }
                }
                if let Some(reason) = candidate["finishReason"].as_str() {
                    if reason != "STOP" {
                        return Err(STREAM.into());
                    }
                    self.done = true;
                }
            }
            _ => {}
        }
        if self.output.len() > LIMIT {
            return Err(TOO_LONG.into());
        }
        Ok(())
    }
    fn finish(mut self, provider: &str) -> Res<String> {
        self.push(provider, b"\n\n")?;
        if self.done && !self.output.trim().is_empty() {
            Ok(self.output)
        } else {
            Err(STREAM.into())
        }
    }
}
pub struct Direct<'a> {
    pub provider: &'a str,
    pub profile: &'a str,
}
impl LlmProvider for Direct<'_> {
    fn complete(
        &self,
        model: &str,
        prompt: &str,
        image: Option<&str>,
        turn: &ActiveTurn,
    ) -> Res<String> {
        let (url, body) = payload(self.provider, model, prompt, image)?;
        let key = Zeroizing::new(
            get_generic_password(SERVICE, &account(self.profile, self.provider)?)
                .map_err(|_| LOGIN)?,
        );
        let mut auth = Zeroizing::new(Vec::new());
        if self.provider == "openai" {
            auth.extend_from_slice(b"Bearer ")
        }
        auth.extend_from_slice(&key);
        let mut value = HeaderValue::from_bytes(&auth).map_err(|_| LOGIN)?;
        value.set_sensitive(true);
        let provider = self.provider.to_owned();
        if turn.cancelled.load(Ordering::Acquire) {
            return Err(STOPPED.into());
        }
        let (tx, rx) = mpsc::sync_channel(1);
        let task = tauri::async_runtime::spawn(async move {
            let _ = tx.send(stream(provider, url, body, value).await);
        });
        loop {
            if turn.cancelled.load(Ordering::Acquire) {
                task.abort();
                return Err(STOPPED.into());
            }
            match rx.recv_timeout(Duration::from_millis(25)) {
                Ok(result) => return result,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err(CONNECTION.into()),
            }
        }
    }
}
async fn stream(provider: String, url: String, body: Value, key: HeaderValue) -> Res<String> {
    let client = Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(120))
        .connect_timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| CONNECTION)?;
    let name = match provider.as_str() {
        "openai" => "authorization",
        "anthropic" => "x-api-key",
        "google" => "x-goog-api-key",
        _ => return Err(LOGIN.into()),
    };
    let mut request = client
        .post(url)
        .header(HeaderName::from_static(name), key)
        .header("accept", "text/event-stream")
        .json(&body);
    if provider == "anthropic" {
        request = request.header("anthropic-version", "2023-06-01")
    }
    let mut res = request.send().await.map_err(|_| CONNECTION)?;
    if !res.status().is_success() {
        return Err(format!(
            "AI 요청 실패 (HTTP {}). 모델, 키와 한도를 확인하세요.",
            res.status().as_u16()
        ));
    }
    let mut events = Events::default();
    while let Some(chunk) = res.chunk().await.map_err(|_| STREAM)? {
        events.push(&provider, &chunk)?;
        if events.done {
            break;
        }
    }
    events.finish(&provider)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn providers_require_complete_text_even_when_packets_split_korean() {
        for (provider, frames) in [
            (
                "openai",
                vec![
                    json!({"type":"response.output_text.delta","delta":"바다"}),
                    json!({"type":"response.completed"}),
                ],
            ),
            (
                "anthropic",
                vec![
                    json!({"type":"content_block_delta","delta":{"type":"text_delta","text":"바다"}}),
                    json!({"type":"message_stop"}),
                ],
            ),
            (
                "google",
                vec![
                    json!({"candidates":[{"content":{"parts":[{"text":"숨김","thought":true},{"text":"바다"}]}}]}),
                    json!({"candidates":[{"finishReason":"STOP"}]}),
                ],
            ),
        ] {
            let (url, req) = payload(
                provider,
                "sample-v1",
                "교정",
                Some("data:image/jpeg;base64,AQID"),
            )
            .unwrap();
            assert!(
                url.starts_with("https://")
                    && !url.contains("key=")
                    && req.to_string().contains("AQID")
            );
            let mut s = Events::default();
            for frame in frames {
                let txt = format!("data: {frame}\r\n\r\n");
                for byte in txt.as_bytes() {
                    s.push(provider, &[*byte]).unwrap()
                }
            }
            assert_eq!(s.finish(provider).unwrap(), "바다");
            let mut s = Events::default();
            s.push(provider, b"data: {}\n\n").unwrap();
            assert!(s.finish(provider).is_err());
            assert!(Events::default()
                .push(provider, b"data: {\"error\":{}}\n\n")
                .is_err());
        }
    }
}
