use crate::Res;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::Write;

// Only a user-approved, reduced JPEG preview crosses the provider boundary.
fn file_type(mime: &str, data: &[u8]) -> Res<&'static str> {
    if data.is_empty() || data.len() > 4 * 1024 * 1024 {
        return Err("첨부 용량은 최대 4MB입니다.".into());
    }
    match mime {
        "image/jpeg" if data.starts_with(b"\xff\xd8\xff") => Ok("jpg"),
        _ => Err("사진을 다시 선택하세요.".into()),
    }
}
pub fn vision_tempfile(uri: &str) -> Res<tempfile::NamedTempFile> {
    let raw = uri
        .strip_prefix("data:image/jpeg;base64,")
        .ok_or("이미지 형식 오류")?;
    let bytes = STANDARD.decode(raw).map_err(|_| "이미지 형식 오류")?;
    file_type("image/jpeg", &bytes)?;
    let mut temp = tempfile::Builder::new()
        .prefix("studio-vision-")
        .suffix(".jpg")
        .tempfile()
        .map_err(|_| "미리보기를 준비할 수 없습니다.")?;
    temp.write_all(&bytes)
        .map_err(|_| "첨부를 완료할 수 없습니다.")?;
    Ok(temp)
}
