//! Deterministic checks on the actual decoded strip. Never substitute these
//! for artistic judgement, approval of an exception, or a final lock.
use super::*;

fn flat(pixels: &[u8]) -> bool {
    let (rgba, rest) = pixels.as_chunks::<4>();
    let Some(first) = rgba.first() else {
        return false;
    };
    rest.is_empty()
        && rgba
            .iter()
            .all(|p| p == first || (p[3] == 0 && first[3] == 0))
}

pub(super) fn tenth(n: usize) -> usize {
    (n * 24 + 5) / 10
}

pub(super) fn strip_bytes(dir: &Path, strip: &[String], i: usize) -> Res<Vec<u8>> {
    let hash = strip.get(i).ok_or(INVALID)?;
    let bytes = read_blob(&resolve(dir, &format!("s{i:05}.png"))?, 256 << 10)?;
    if ws::sha(&bytes) != *hash {
        return Err("검수 표본이 달라졌습니다. 프레임을 다시 추출하세요.".into());
    }
    Ok(bytes)
}

fn packet(bytes: &[u8]) -> Res<bool> {
    // Only FFmpeg's bounded strip images enter this decoder.
    let image =
        tauri::image::Image::from_bytes(bytes).map_err(|_| "검수용 축소 화면을 확인하세요.")?;
    Ok(flat(image.rgba()))
}

pub(super) fn inspect(dir: &Path, left: usize, strip: &[String], video: bool) -> Res<Value> {
    let mut blank = Vec::new();
    let mut still = Vec::new();
    let mut sampled = 0;
    let mut run = 0;
    let n = strip.len();
    if n == 0 {
        return Err(STALE.into());
    }
    for i in (0..).map(tenth).take_while(|i| *i < n) {
        let bytes = strip_bytes(dir, strip, i)?;
        if packet(&bytes)? {
            blank.push(i)
        }
        if strip[run] != strip[i] {
            if i - run >= 24 {
                still.push(run)
            }
            run = i;
        }
        sampled += 1;
    }
    if n - run >= 24 {
        still.push(run)
    }
    let mut notes = vec![];
    let all_flat = !blank.is_empty() && blank.len() == sampled;
    if let Some(&i) = blank.first() {
        notes.push(json!({"frame":i,"text":if video{"단색 프레임이 나옵니다. 의도한 전환인지 확인하세요."}else{"시트 전체가 단색입니다. 피사체와 배경이 보이게 다시 구성하세요."}}));
    }
    if !all_flat {
        if let Some(&i) = still.first() {
            notes.push(json!({"frame":i,"text":"1초 이상 같은 표본이 이어집니다. 멈춤과 동선을 확인하세요."}));
        }
    }
    if left > 0 && n > left {
        notes.push(json!({"frame":left,"text":format!("프리비즈와 결과의 길이가 다릅니다. 결과에만 있는 끝 동작 {}프레임을 확인하세요.", n-left)}));
    } else if left > n && left - n > 1 {
        notes.push(json!({"frame":n-1,"text":format!("프리비즈 {left}프레임과 결과 {n}프레임의 길이가 다릅니다. 끝 동작을 맞추세요.")}));
    }
    Ok(
        json!({"samples":sampled,"flat":blank.len(),"still":still.len(),"all_flat":all_flat,"notes":notes}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sample_grids_have_no_rounding_drift() {
        assert_eq!((0..).map(tenth).take_while(|i| *i < 14_400).count(), 6000);
        assert_eq!(tenth(17), 41);
        assert_eq!(tenth(30), 72);
        assert_eq!(tenth(6000), 14_400);
    }
    #[test]
    fn flat_images_require_all_identical_visible_pixels() {
        assert!(!flat(&[]));
        assert!(flat(&[4, 4, 4, 255, 4, 4, 4, 255]));
        assert!(!flat(&[4, 4, 4, 255, 4, 4, 5, 255]));
        assert!(flat(&[4, 4, 4, 0, 0, 0, 0, 0]));
        assert!(packet(b"damaged").is_err());
    }
}
