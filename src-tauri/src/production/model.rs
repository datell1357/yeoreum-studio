//! Keep import self-contained. Three.js never receives an OS path or network URI.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
const MAX: u64 = 64 * 1024 * 1024;
const FORMAT: &str = "기본 메시가 있는 GLB 또는 glTF 2.0 파일을 선택하세요.";
const RESOURCE: &str = "모델과 같은 폴더 아래의 로컬 버퍼와 PNG·JPEG·WebP만 지원합니다.";

#[cfg(not(feature = "app-qa"))]
pub fn choose() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("장면에 3D 소품 추가")
        .add_filter("GLB · glTF", &["glb", "gltf"])
        .pick_file()
}
#[cfg(feature = "app-qa")]
pub fn choose() -> Option<PathBuf> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static N: AtomicUsize = AtomicUsize::new(0);
    let file = match N.fetch_add(1, Ordering::SeqCst) {
        0 => "의자.glb",
        1 => "받침대.gltf",
        _ => "외부경로.gltf",
    };
    Some(crate::qa::folder().ok()?.join("fixtures").join(file))
}
pub struct Import {
    ext: String,
    name: String,
    data: Vec<u8>,
}

fn data_uri(uri: &str, image: bool) -> Res<()> {
    let (head, payload) = uri.split_once(',').ok_or(RESOURCE)?;
    let valid = if image {
        matches!(
            head,
            "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
        )
    } else {
        matches!(
            head,
            "data:application/octet-stream;base64" | "data:application/gltf-buffer;base64"
        )
    };
    if !valid || payload.is_empty() || STANDARD.decode(payload).is_err() {
        return Err(RESOURCE.into());
    }
    Ok(())
}
fn sanitize(doc: &mut Value, source: Option<&Path>, mut bytes: u64, glb: bool) -> Res<()> {
    if doc["asset"]["version"] != "2.0"
        || !doc["meshes"]
            .as_array()
            .is_some_and(|a| !a.is_empty() && a.len() <= 4096)
        || !doc["nodes"]
            .as_array()
            .is_some_and(|a| !a.is_empty() && a.len() <= 8192)
    {
        return Err(FORMAT.into());
    }
    if doc["accessors"].as_array().is_some_and(|a| {
        a.len() > 32768
            || a.iter()
                .any(|v| v["count"].as_u64().is_none_or(|n| n > 5_000_000))
    }) {
        return Err("모델의 정점 또는 인덱스가 너무 많습니다.".into());
    }
    for (name, image) in [("buffers", false), ("images", true)] {
        if let Some(entries) = doc.get_mut(name) {
            let list = entries.as_array_mut().ok_or(FORMAT)?;
            if list.len() > 256 {
                return Err(RESOURCE.into());
            }
            for (i, entry) in list.iter_mut().enumerate() {
                let Some(uri) = entry.get("uri") else {
                    if (image && entry["bufferView"].is_u64()) || (!image && glb && i == 0) {
                        continue;
                    }
                    return Err(RESOURCE.into());
                };
                let uri = uri.as_str().ok_or(RESOURCE)?;
                if uri.starts_with("data:") {
                    data_uri(uri, image)?;
                    continue;
                }
                let root = source.filter(|_| !glb).ok_or(RESOURCE)?;
                if uri.contains(['#', '?', '%', ':', '\\']) {
                    return Err(RESOURCE.into());
                }
                let file = resolve(root, uri.trim_start_matches("./")).map_err(|_| RESOURCE)?;
                let ext = file
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                let mime = match (image, ext.as_str()) {
                    (false, "bin") => "application/octet-stream",
                    (true, "png") => "image/png",
                    (true, "jpg" | "jpeg") => "image/jpeg",
                    (true, "webp") => "image/webp",
                    _ => return Err(RESOURCE.into()),
                };
                let data = read_blob(&file, MAX.saturating_sub(bytes))?;
                bytes += data.len() as u64;
                entry["uri"] = json!(format!("data:{mime};base64,{}", STANDARD.encode(data)));
            }
        }
    }
    fn scan(v: &Value) -> Res<()> {
        if let Some(map) = v.as_object() {
            for (k, child) in map {
                if (k == "uri" || k == "url")
                    && !child.as_str().is_some_and(|s| s.starts_with("data:"))
                {
                    return Err(RESOURCE.into());
                }
                scan(child)?;
            }
        } else if let Some(list) = v.as_array() {
            for a in list {
                scan(a)?
            }
        }
        Ok(())
    }
    scan(doc)
}
fn checked(mut data: Vec<u8>, ext: &str, source: Option<&Path>) -> Res<Vec<u8>> {
    if ext == "glb" {
        if data.len() < 24 || &data[..4] != b"glTF" || &data[16..20] != b"JSON" {
            return Err(FORMAT.into());
        }
        let field = |i: usize| u32::from_le_bytes(data[i..i + 4].try_into().unwrap()) as usize;
        if field(4) != 2 || field(8) != data.len() || field(12) % 4 != 0 {
            return Err(FORMAT.into());
        }
        let end = 20 + field(12);
        if end > data.len()
            || end < data.len()
                && (data.len() - end < 8
                    || field(end) + 8 + end != data.len()
                    || &data[end + 4..end + 8] != b"BIN\0")
        {
            return Err(FORMAT.into());
        }
        let mut doc: Value = serde_json::from_slice(&data[20..end]).map_err(|_| FORMAT)?;
        sanitize(&mut doc, None, data.len() as u64, true)?;
    } else if ext == "gltf" {
        let mut doc: Value = serde_json::from_slice(&data).map_err(|_| FORMAT)?;
        sanitize(&mut doc, source, data.len() as u64, false)?;
        if source.is_some() {
            data = serde_json::to_vec(&doc).map_err(msg)?
        }
    } else {
        return Err(FORMAT.into());
    }
    if data.len() as u64 > MAX {
        return Err("내장 리소스 포함 64MB 이하의 모델을 사용하세요.".into());
    }
    Ok(data)
}
pub fn import(path: &Path) -> Res<Import> {
    let ext = path
        .extension()
        .and_then(|x| x.to_str())
        .ok_or(FORMAT)?
        .to_lowercase();
    let name = knowledge::nfc(path.file_stem().and_then(|x| x.to_str()).ok_or(FORMAT)?);
    if !knowledge::valid_part(&name) {
        return Err(DENIED.into());
    }
    let source = knowledge::root_dir(path.parent().ok_or(DENIED)?)?;
    let data = checked(read_blob(path, MAX)?, &ext, Some(&source))?;
    Ok(Import { ext, name, data })
}
pub fn store(p: &WorkspaceProfile, work: &ws::Project, asset: Import) -> Res<Value> {
    let dir = asset_folder(p, work, "소품")?;
    let hash = ws::sha(&asset.data);
    let path = resolve(&dir, &format!("모델_{hash}.{}", asset.ext))?;
    if path.exists() {
        if file_hash(&path)? != hash {
            return Err("보관된 소품 파일이 바뀌었습니다.".into());
        }
    } else {
        write_new(&path, &asset.data)?
    }
    Ok(json!({"name":asset.name,"hash":hash,"bytes":asset.data.len(),"format":asset.ext}))
}
fn fetch(p: &WorkspaceProfile, work: &ws::Project, hash: &str) -> Res<Vec<u8>> {
    if !digest(hash) {
        return Err(DENIED.into());
    }
    for ext in ["glb", "gltf"] {
        let path = resolve(
            &p.assets_root,
            &format!("{}/{}/소품/모델_{hash}.{ext}", work.genre, work.title),
        )?;
        if path.is_file() {
            let data = read_blob(&path, MAX)?;
            if ws::sha(&data) != hash {
                return Err("3D 소품 원본이 바뀌었습니다.".into());
            }
            return checked(data, ext, None);
        }
    }
    Err("3D 소품을 찾을 수 없습니다. 파일을 다시 연결하세요.".into())
}
pub fn load(p: &WorkspaceProfile, work: &ws::Project, hash: &str) -> Res<Value> {
    Ok(json!(STANDARD.encode(fetch(p, work, hash)?)))
}
pub fn verify(p: &WorkspaceProfile, work: &ws::Project, s: &Value) -> Res<()> {
    let mut read = std::collections::HashSet::new();
    for c in items(&s["cuts"])? {
        for o in items(&c["props"])? {
            if o["kind"] == "model" && read.insert(string(&o["model"])?) {
                fetch(p, work, string(&o["model"])?)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_and_binary_header() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let json = |uri: &str| {
            json!({"asset":{"version":"2.0"},"nodes":[{}],"meshes":[{}],"buffers":[{"uri":uri}]})
                .to_string()
                .into_bytes()
        };
        for bad in [
            "https://example.test/a.bin",
            "file:///local.bin",
            "../other.bin",
            "..%2Fother.bin",
            "/etc/path.bin",
            "data:text/plain;base64,YA==",
            "a\\f.bin",
        ] {
            assert!(checked(json(bad), "gltf", Some(&root)).is_err());
        }
        fs::write(root.join("ok.bin"), [0, 1, 2, 3]).unwrap();
        std::os::unix::fs::symlink(root.join("ok.bin"), root.join("alias.bin")).unwrap();
        assert!(checked(json("alias.bin"), "gltf", Some(&root)).is_err());
        let data = checked(json("ok.bin"), "gltf", Some(&root)).unwrap();
        assert!(String::from_utf8_lossy(&data).contains("base64,AAECAw=="));
        assert!(checked(data, "gltf", None).is_ok());
        assert!(checked(b"glTF".to_vec(), "glb", None).is_err());
    }
}
