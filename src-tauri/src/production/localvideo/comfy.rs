//! Built-in ComfyUI nodes only. The server never sees the source path or the script.
use super::*;
use reqwest::{
    blocking::{Client, Response},
    redirect::Policy,
};
use std::time::Duration;

const URL: &str = "http://127.0.0.1:8188";
const OFFLINE: &str = "로컬 ComfyUI의 연결 상태를 확인하세요. 접수한 작업은 다시 보내지 않습니다.";
const BAD: &str = "ComfyUI의 접수 번호, 처리 내역 또는 출력 파일이 일치하지 않습니다.";
const NODES: [&str; 6] = [
    "LoadVideo",
    "GetVideoComponents",
    "UpscaleModelLoader",
    "ImageUpscaleWithModel",
    "CreateVideo",
    "SaveVideo",
];

pub(super) fn client() -> Res<Client> {
    Client::builder()
        .no_proxy()
        .retry(reqwest::retry::never())
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| OFFLINE.into())
}

fn bytes(response: Response, limit: u64) -> Res<Vec<u8>> {
    if response.status() != 200 || response.content_length().is_some_and(|n| n > limit) {
        return Err(BAD.into());
    }
    let mut data = vec![];
    response
        .take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| OFFLINE)?;
    if data.is_empty() || data.len() as u64 > limit {
        return Err(BAD.into());
    }
    Ok(data)
}

fn json(response: Response) -> Res<Value> {
    serde_json::from_slice(&bytes(response, 2 << 20)?).map_err(|_| BAD.into())
}

fn get(c: &Client, path: &str) -> Res<Value> {
    json(
        c.get(format!("{URL}/{path}"))
            .timeout(Duration::from_secs(4))
            .send()
            .map_err(|_| OFFLINE)?,
    )
}

pub(super) fn idle(c: &Client) -> Res<()> {
    match get(c, "prompt")?["exec_info"]["queue_remaining"].as_u64() {
        Some(0) => Ok(()),
        Some(_) => Err("로컬 작업이 끝나고 대기열이 비면 다시 시도하세요.".into()),
        None => Err(BAD.into()),
    }
}

pub(super) fn probe(c: &Client) -> Res<Value> {
    for name in NODES {
        let response = get(c, &format!("object_info/{name}"))?;
        let node = &response[name];
        let module = match name {
            "UpscaleModelLoader" | "ImageUpscaleWithModel" => "comfy_extras.nodes_upscale_model",
            _ => "comfy_extras.nodes_video",
        };
        let required = &node["input"]["required"];
        if node["python_module"] != module || node["api_node"] != false || !required.is_object() {
            return Err(format!("로컬 기본 노드 {name}을 확인하세요."));
        }
        if name == "UpscaleModelLoader" {
            let spec = &required["model_name"];
            let models = spec[1]["options"].as_array().or_else(|| spec[0].as_array());
            if !models.is_some_and(|values| values.iter().any(|m| m == MODEL)) {
                return Err(format!("화질 개선 모델 {MODEL}을 찾지 못했습니다."));
            }
        }
        if name == "SaveVideo" && required["format"][0] != "COMFY_DYNAMICCOMBO_V3" {
            return Err("설치한 영상 저장 노드의 MP4 설정을 확인하세요.".into());
        }
    }
    let queue = get(c, "prompt")?["exec_info"]["queue_remaining"]
        .as_u64()
        .ok_or(BAD)?;
    Ok(json!({"model":MODEL,"nodes":NODES,"queue":queue,"kind":"ai_upscale"}))
}

fn input(job: &str) -> String {
    format!("ys_in_{job}.mp4")
}
fn prefix(job: &str) -> String {
    format!("ys_ai_{job}")
}

pub(super) fn upload(c: &Client, id: &str, data: &[u8]) -> Res<()> {
    let name = input(id);
    let sep = uid();
    let mut body = format!("--{sep}\r\nContent-Disposition: form-data; name=\"type\"\r\n\r\ntemp\r\n--{sep}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: video/mp4\r\n\r\n").into_bytes();
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{sep}--\r\n").as_bytes());
    let reply = json(
        c.post(format!("{URL}/upload/image"))
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={sep}"),
            )
            .body(body)
            .send()
            .map_err(|_| OFFLINE)?,
    )?;
    if reply["type"] != "temp" || reply["name"] != name || reply["subfolder"] != "" {
        return Err(BAD.into());
    }
    Ok(())
}

fn graph(id: &str) -> Value {
    json!({
        "1":{"class_type":"LoadVideo","inputs":{"file":format!("{} [temp]",input(id))}},
        "2":{"class_type":"GetVideoComponents","inputs":{"video":["1",0]}},
        "3":{"class_type":"UpscaleModelLoader","inputs":{"model_name":MODEL}},
        "4":{"class_type":"ImageUpscaleWithModel","inputs":{"image":["2",0],"upscale_model":["3",0]}},
        "5":{"class_type":"CreateVideo","inputs":{"images":["4",0],"fps":24.0}},
        "6":{"class_type":"SaveVideo","inputs":{"video":["5",0],"filename_prefix":prefix(id),"format":"mp4","format.codec":"h264"}}
    })
}

// A lost response is ambiguous. Only a definitive validation rejection allows a fresh submission.
pub(super) fn submit(c: &Client, id: &str) -> State {
    let response = c
        .post(format!("{URL}/prompt"))
        .json(&json!({"prompt_id":id,"client_id":id,"prompt":graph(id)}))
        .send();
    let Ok(response) = response else {
        return State::Unknown;
    };
    if response.status() == 400 {
        return State::Failed;
    }
    match json(response) {
        Ok(v) if v["prompt_id"] == id => State::Queued,
        _ => State::Unknown,
    }
}

fn history(id: &str, run: &Value) -> Res<(State, Option<String>)> {
    if run["prompt"][1] != id || run["prompt"][2] != graph(id) {
        return Err(BAD.into());
    }
    let status = &run["status"];
    if status["status_str"] == "error" {
        return Ok((State::Failed, None));
    }
    if status["status_str"] != "success" || status["completed"] != true {
        return Err(BAD.into());
    }
    // LoadVideo also returns a preview. Only the SaveVideo node owns the result.
    let [file] = items(&run["outputs"]["6"]["images"])? else {
        return Err(BAD.into());
    };
    let name = file["filename"].as_str().ok_or(BAD)?;
    let number = name
        .strip_prefix(&format!("{}_", prefix(id)))
        .and_then(|s| s.strip_suffix("_.mp4"))
        .ok_or(BAD)?;
    if file["type"] != "output"
        || file["subfolder"] != ""
        || number.len() != 5
        || !number.bytes().all(|c| c.is_ascii_digit())
    {
        return Err(BAD.into());
    }
    Ok((State::Ready, Some(name.to_owned())))
}

pub(super) fn status(c: &Client, id: &str) -> Res<(State, Option<String>)> {
    let h = get(c, &format!("history/{id}"))?;
    if let Some(run) = h.get(id) {
        return history(id, run);
    }
    let queue = get(c, "queue")?;
    for (key, state) in [
        ("queue_running", State::Running),
        ("queue_pending", State::Queued),
    ] {
        if let Some(row) = items(&queue[key])?.iter().find(|r| r[1] == id) {
            if row[2] != graph(id) {
                return Err(BAD.into());
            }
            return Ok((state, None));
        }
    }
    Ok((State::Unknown, None))
}

pub(super) fn download(c: &Client, name: &str) -> Res<Vec<u8>> {
    let mut url = reqwest::Url::parse(&format!("{URL}/view")).map_err(|_| BAD)?;
    url.query_pairs_mut()
        .append_pair("filename", name)
        .append_pair("type", "output")
        .append_pair("subfolder", "");
    bytes(c.get(url).send().map_err(|_| OFFLINE)?, 16 << 20)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accept_only_our_completed_upscale() {
        let id = uid();
        let file =
            json!({"type":"output","subfolder":"","filename":format!("{}_00001_.mp4",prefix(&id))});
        let mut run = json!({"prompt":[0,id,graph(&id)],"status":{"status_str":"success","completed":true},
            "outputs":{"1":{"images":[{"type":"input"}]},"6":{"images":[file]}}});
        assert_eq!(history(&id, &run).unwrap().0, State::Ready);
        assert!(history(&uid(), &run).is_err());
        run["outputs"]["6"]["images"] = json!([file, file]);
        assert!(history(&id, &run).is_err());
        run["outputs"]["6"]["images"] = json!([file]);
        run["outputs"]["6"]["images"][0]["subfolder"] = json!("..");
        assert!(history(&id, &run).is_err());
        run["status"]["status_str"] = json!("error");
        assert_eq!(history(&id, &run).unwrap().0, State::Failed);
        run["prompt"][2]["3"]["inputs"]["model_name"] = json!("other");
        assert!(history(&id, &run).is_err());
    }
}
