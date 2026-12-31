//! Fixed local endpoint and an allow-list of built-in nodes. Never forward a workflow
//! from the webview, cancel a queue, or follow redirects to a remote service.
use super::*;
use reqwest::{
    blocking::{Client, Response},
    redirect::Policy,
};
const URL: &str = "http://127.0.0.1:8188";
const OFFLINE: &str = "로컬 ComfyUI 서버(8188)를 시작하고 다시 확인하세요.";
const INVALID_REPLY: &str = "ComfyUI 응답 또는 출력 파일을 확인할 수 없습니다.";
const REQUIRED: [&str; 8] = [
    "CheckpointLoaderSimple",
    "CLIPTextEncode",
    "EmptyLatentImage",
    "KSampler",
    "VAEDecode",
    "PreviewImage",
    "ImageSharpen",
    "LoadImage",
];
pub(super) struct Received {
    job: String,
    data: Vec<u8>,
    width: u32,
    height: u32,
    elapsed: u128,
}
fn client() -> Res<Client> {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| OFFLINE.into())
}
fn bytes(resp: Response, max: u64) -> Res<Vec<u8>> {
    if !resp.status().is_success() {
        return Err("로컬 서버에서 입력 또는 노드 구성을 거절했습니다.".into());
    }
    let mut data = vec![];
    resp.take(max + 1)
        .read_to_end(&mut data)
        .map_err(|_| INVALID_REPLY)?;
    if data.len() as u64 > max {
        return Err(INVALID_REPLY.into());
    }
    Ok(data)
}
fn json_response(r: Response) -> Res<Value> {
    serde_json::from_slice(&bytes(r, 2 << 20)?).map_err(|_| INVALID_REPLY.into())
}
fn get(c: &Client, rel: &str) -> Res<Value> {
    json_response(c.get(format!("{URL}/{rel}")).send().map_err(|_| OFFLINE)?)
}
fn node(c: &Client, name: &str) -> Res<Value> {
    Ok(get(c, &format!("object_info/{name}"))?.take()[name].take())
}
fn checkpoints(v: &Value) -> Vec<String> {
    v["input"]["required"]["ckpt_name"][0]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|s| s.ends_with(".safetensors") && s.split('/').all(knowledge::valid_part))
        .map(String::from)
        .collect()
}
fn queue(c: &Client) -> Res<usize> {
    let q = get(c, "queue")?;
    Ok(items(&q["queue_running"])?.len() + items(&q["queue_pending"])?.len())
}
pub fn status() -> Res<Value> {
    let c = client()?;
    let version = get(&c, "system_stats")?["system"]["comfyui_version"].clone();
    let mut nodes = Vec::new();
    let mut models = Vec::new();
    for name in REQUIRED.into_iter().chain(["EmptyImage"]) {
        let spec = node(&c, name)?;
        if spec["input"].is_object() {
            nodes.push(name)
        }
        if name == "CheckpointLoaderSimple" {
            models = checkpoints(&spec)
        }
    }
    let can_paint = REQUIRED[..6].iter().all(|n| nodes.contains(n)) && !models.is_empty();
    let can_retouch = REQUIRED[5..].iter().all(|n| nodes.contains(n));
    Ok(
        json!({"ready":true,"version":version,"queue":queue(&c)?,"nodes":nodes,"models":models,"generate":can_paint,"retouch":can_retouch,"test":nodes.contains(&"PreviewImage")&&nodes.contains(&"EmptyImage")}),
    )
}
fn submit(c: &Client, graph: Value) -> Res<Received> {
    if queue(c)? != 0 {
        return Err("ComfyUI에 대기 중인 작업이 있습니다. 완료 후 다시 시도하세요.".into());
    }
    let start = Instant::now();
    let response = c
        .post(format!("{URL}/prompt"))
        .json(&json!({"prompt":graph,"client_id":uid()}))
        .send()
        .map_err(|_| "접수 응답이 없습니다. 대기열과 이력을 먼저 확인하세요.")?;
    let v = json_response(response)?;
    let job = string(&v["prompt_id"])?.to_owned();
    if uuid::Uuid::parse_str(&job).is_err() {
        return Err(INVALID_REPLY.into());
    }
    loop {
        if start.elapsed() > Duration::from_secs(240) {
            return Err(format!(
                "제한 시간 초과 · 다시 보내지 말고 ComfyUI 이력에서 {job} 작업을 확인하세요."
            ));
        }
        std::thread::sleep(Duration::from_millis(240));
        let result = get(c, &format!("history/{job}"))?;
        let run = &result[&job];
        if run.is_null() {
            continue;
        }
        if run["status"]["status_str"] == "error" {
            return Err("ComfyUI에서 처리가 중단됐습니다. 선택한 모델과 입력을 확인하세요.".into());
        }
        if run["status"]["completed"] != true {
            continue;
        }
        let files = items(&run["outputs"]["9"]["images"])?;
        if files.len() != 1 {
            return Err(INVALID_REPLY.into());
        }
        let image = &files[0];
        let file = string(&image["filename"])?;
        if !knowledge::valid_part(file)
            || !file.ends_with(".png")
            || image["type"] != "temp"
            || image["subfolder"] != ""
        {
            return Err(INVALID_REPLY.into());
        }
        let mut url = reqwest::Url::parse(&format!("{URL}/view")).map_err(|_| INVALID_REPLY)?;
        url.query_pairs_mut()
            .append_pair("filename", file)
            .append_pair("type", "temp")
            .append_pair("subfolder", "");
        let response = c.get(url).send().map_err(|_| OFFLINE)?;
        let data = bytes(response, 64 << 20)?;
        let (width, height) = dimensions(&data)?;
        return Ok(Received {
            job,
            data,
            width,
            height,
            elapsed: start.elapsed().as_millis(),
        });
    }
}
fn dimensions(data: &[u8]) -> Res<(u32, u32)> {
    if data.len() < 45
        || !data.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || !data.ends_with(b"IEND\xaeB\x60\x82")
    {
        return Err(INVALID_REPLY.into());
    }
    let w = u32::from_be_bytes(data[16..20].try_into().unwrap());
    let h = u32::from_be_bytes(data[20..24].try_into().unwrap());
    if w == 0 || h == 0 || u64::from(w) * u64::from(h) > 48_000_000 {
        return Err(INVALID_REPLY.into());
    }
    Ok((w, h))
}
pub fn test() -> Res<Value> {
    let c = client()?;
    let r = submit(
        &c,
        json!({
            "1":{"class_type":"EmptyImage","inputs":{"width":64,"height":64,"batch_size":1,"color":0}},
            "9":{"class_type":"PreviewImage","inputs":{"images":["1",0]}}
        }),
    )?;
    if (r.width, r.height) != (64, 64) {
        return Err(INVALID_REPLY.into());
    }
    Ok(
        json!({"job":r.job,"width":r.width,"height":r.height,"bytes":r.data.len(),"hash":ws::sha(&r.data),"ms":r.elapsed,"kind":"diagnostic"}),
    )
}
fn upload(c: &Client, input: Vec<u8>) -> Res<String> {
    let ext = if input.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if input.starts_with(&[0xff, 0xd8, 0xff]) {
        "jpeg"
    } else if input.starts_with(b"RIFF") && input.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        return Err("PNG, JPEG 또는 WebP 시트를 선택하세요.".into());
    };
    let boundary = uid();
    let name = format!("studio_{}.{ext}", uid());
    let mut form=format!("--{boundary}\r\nContent-Disposition: form-data; name=\"type\"\r\n\r\ntemp\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: image/{ext}\r\n\r\n").into_bytes();
    form.extend(input);
    form.extend(format!("\r\n--{boundary}--\r\n").as_bytes());
    let v = json_response(
        c.post(format!("{URL}/upload/image"))
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(form)
            .send()
            .map_err(|_| OFFLINE)?,
    )?;
    if v["name"] != name || v["type"] != "temp" || v["subfolder"] != "" {
        return Err(INVALID_REPLY.into());
    }
    Ok(format!("{name} [temp]"))
}
pub(super) fn retouch(input: Vec<u8>, amount: f64) -> Res<Received> {
    if !(0.1..=3.).contains(&amount) {
        return Err("선명도 범위를 확인하세요.".into());
    }
    let c = client()?;
    if queue(&c)? != 0 {
        return Err("대기열이 비면 다시 시도하세요.".into());
    }
    let name = upload(&c, input)?;
    submit(
        &c,
        json!({
            "1":{"class_type":"LoadImage","inputs":{"image":name}},
            "2":{"class_type":"ImageSharpen","inputs":{"image":["1",0],"sharpen_radius":2,"sigma":1.0,"alpha":amount}},
            "9":{"class_type":"PreviewImage","inputs":{"images":["2",0]}}
        }),
    )
}
pub(super) fn generate(s: &Value, checkpoint: &str) -> Res<Received> {
    let c = client()?;
    if !checkpoints(&node(&c, "CheckpointLoaderSimple")?)
        .iter()
        .any(|n| n == checkpoint)
    {
        return Err("로컬 체크포인트를 다시 선택하세요.".into());
    }
    if !items(&s["refs"])?.is_empty() {
        return Err("이 텍스트 모델은 참조 이미지를 받을 수 없습니다. 시트 보정 또는 지원 모델을 선택하세요.".into());
    }
    let (width, height) = match string(&s["aspect"])? {
        "9:16" => (432, 768),
        "1:1" => (512, 512),
        _ => (768, 432),
    };
    submit(
        &c,
        json!({
            "1":{"class_type":"CheckpointLoaderSimple","inputs":{"ckpt_name":checkpoint}},
            "2":{"class_type":"CLIPTextEncode","inputs":{"text":draft::raw(s)?,"clip":["1",1]}},
            "3":{"class_type":"CLIPTextEncode","inputs":{"text":"","clip":["1",1]}},
            "4":{"class_type":"EmptyLatentImage","inputs":{"width":width,"height":height,"batch_size":1}},
            "5":{"class_type":"KSampler","inputs":{"model":["1",0],"positive":["2",0],"negative":["3",0],"latent_image":["4",0],"seed":now(),"steps":20,"cfg":6.0,"sampler_name":"euler","scheduler":"normal","denoise":1.0}},
            "6":{"class_type":"VAEDecode","inputs":{"samples":["5",0],"vae":["1",2]}},
            "9":{"class_type":"PreviewImage","inputs":{"images":["6",0]}}
        }),
    )
}
pub(super) fn receive(
    db: &mut Connection,
    w: &mut Workspace,
    project: &str,
    scene: &str,
    version: Option<&str>,
    category: &str,
    r: Received,
) -> Res<Value> {
    let work = w.project(project)?;
    let dir = asset_folder(&w.profile, work, category)?;
    let kind = if version.is_some() {
        "생성"
    } else {
        "보정"
    };
    let name = format!("{category}시트_{kind}_{}_{}.png", now(), &r.job[..8]);
    let hash = ws::sha(&r.data);
    let path = resolve(&dir, &name)?;
    write_new(&path, &r.data)?;
    let rel = knowledge::path_text(
        path.strip_prefix(&w.profile.assets_root)
            .map_err(|_| DENIED)?,
    );
    w.count = asset_watcher::sync(db, &w.profile)?;
    asset_watcher::enrich(db, &w.profile, &rel)?;
    let result = draft::reference(db, &w.profile, &rel)?;
    if result["hash"] != hash {
        return Err(STALE.into());
    }
    let tx = db.transaction().map_err(msg)?;
    let id = uid();
    let data = json!({"id":id,"ref":result,"job":r.job,"width":r.width,"height":r.height,"bytes":r.data.len(),"ms":r.elapsed,"version":version,"scene":scene,"category":category});
    if let Some(version) = version {
        let n: u32 = tx
            .query_row(
                "SELECT count(*)+1 FROM takes WHERE scene_id=?",
                [scene],
                |r| r.get(0),
            )
            .map_err(msg)?;
        tx.execute("INSERT INTO takes(id,scene_id,prompt_version_id,take_code,lineage_kind,adapter_kind,media_kind,file_rel_path,file_sha256,width,height,resolution_tier) VALUES(?,?,?,?,'fresh_root','local_comfyui','image',?,?,?,?,'other')",
            params![id,scene,version,format!("T{n:03}"),rel,hash,r.width,r.height]).map_err(msg)?;
    }
    storage::audit(
        &tx,
        project,
        "take_generated",
        &id,
        &format!("ComfyUI · {category} 시트 {kind}"),
        &data,
        Some(&hash),
    )?;
    tx.commit().map_err(msg)?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn model_list_omits_untrusted_paths() {
        let data = json!({"input":{"required":{"ckpt_name":[["ok.safetensors","old.ckpt","../out.safetensors","dir/a.safetensors","/bad.safetensors"]]}}});
        assert_eq!(checkpoints(&data), ["ok.safetensors", "dir/a.safetensors"]);
        assert!(dimensions(&[1, 2, 3]).is_err());
    }
}
