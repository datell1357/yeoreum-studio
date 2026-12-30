//! 15단계 저장기가 만든 무압축 ZIP32만 받는다. 내부 이름은 경로로 쓰지 않는다.
use super::*;
use sha2::{Digest, Sha256};
use std::io::SeekFrom;

const MOVIE_LIMIT: u64 = 512 << 20;
const OTIO_LIMIT: u64 = 8 << 20;
const CAPTION_LIMIT: u64 = 4 << 20;
const TOO_LARGE: &str =
    "인계본의 영상은 512MiB, 편집 정보는 8MiB, 자막은 언어별 4MiB까지 열 수 있습니다.";

#[link(name = "z")]
unsafe extern "C" {
    fn crc32_z(crc: libc::c_ulong, buf: *const u8, len: usize) -> libc::c_ulong;
}

struct Entry {
    header: Header,
    offset: u64,
    data: u64,
    size: u64,
}

impl Entry {
    fn copy(
        &self,
        file: &mut fs::File,
        check: &impl Fn() -> Res<()>,
        mut consume: impl FnMut(&[u8]) -> Res<()>,
    ) -> Res<()> {
        file.seek(SeekFrom::Start(self.data)).map_err(msg)?;
        let mut crc = 0;
        chunks(file, self.size, check, |bytes| {
            // SAFETY: zlib은 호출 동안 유효한 슬라이스의 지정된 길이만 읽는다.
            crc = unsafe { crc32_z(crc, bytes.as_ptr(), bytes.len()) };
            consume(bytes)
        })?;
        if crc != libc::c_ulong::from(word(&self.header.fields, 10)) {
            return Err(DAMAGED.into());
        }
        Ok(())
    }

    fn document(&self, file: &mut fs::File, check: &impl Fn() -> Res<()>) -> Res<Vec<u8>> {
        let mut bytes = Vec::with_capacity(self.size as usize);
        self.copy(file, check, |chunk| {
            bytes.extend_from_slice(chunk);
            Ok(())
        })?;
        Ok(bytes)
    }
}

fn entries(file: &mut fs::File, len: u64, check: &impl Fn() -> Res<()>) -> Res<Vec<Entry>> {
    // 헤더 6쌍과 종료 레코드, 버전은 합쳐서 1KiB 미만이다.
    if len > MOVIE_LIMIT + OTIO_LIMIT + CAPTION_LIMIT * 3 + 1024 {
        return Err(TOO_LARGE.into());
    }
    // 주석 없는 종료 레코드의 개수만 먼저 읽고 실제 위치와 길이는 아래에서 재구성한다.
    file.seek(SeekFrom::End(-12)).map_err(|_| DAMAGED)?;
    let count = usize::from(u16::from_le_bytes(block(file)?));
    if !(3..=3 + SUBTITLES.len()).contains(&count) {
        return Err(DAMAGED.into());
    }
    file.rewind().map_err(msg)?;
    let mut entries = Vec::with_capacity(count);
    for i in 0..count {
        check()?;
        let offset = file.stream_position().map_err(msg)?;
        let header = read_header(file, false)?;
        let h = &header.fields;
        let size = u64::from(word(h, 18));
        let limit = match (i, header.name) {
            (0, VERSION) if size == VERSION_BYTES.len() as u64 => size,
            (1, CONTENT) => OTIO_LIMIT,
            (2, VIDEO) => MOVIE_LIMIT,
            (3.., _) => CAPTION_LIMIT,
            _ => return Err(DAMAGED.into()),
        };
        if size > limit {
            return Err(TOO_LARGE.into());
        }
        let data = file.stream_position().map_err(msg)?;
        if short(h, 0) != 10
            || short(h, 2) != 0
            || short(h, 24) != 0
            || size == 0
            || size != u64::from(word(h, 14))
            || data + size > len
        {
            return Err(DAMAGED.into());
        }
        entries.push(Entry {
            header,
            offset,
            data,
            size,
        });
        file.seek(SeekFrom::Start(data + size)).map_err(msg)?;
    }
    let directory = file.stream_position().map_err(msg)?;
    for entry in &entries {
        let central = read_header(file, true)?;
        if central.name != entry.header.name
            || central.fields != entry.header.fields
            || central.offset.map(u64::from) != Some(entry.offset)
        {
            return Err(DAMAGED.into());
        }
    }
    verify_end(file, directory, count as u64, false)?;
    Ok(entries)
}

pub fn read_received(input: &Path, movie: &Path, check: &impl Fn() -> Res<()>) -> Res<Received> {
    check()?;
    let mut file = open(input, false)?;
    let original = file.metadata().map_err(msg)?;
    let layout = entries(&mut file, original.len(), check)?;
    let [version, content, video, subtitles @ ..] = layout.as_slice() else {
        return Err(DAMAGED.into());
    };
    if version.document(&mut file, check)? != VERSION_BYTES {
        return Err(DAMAGED.into());
    }
    let otio = content.document(&mut file, check)?;
    let mut captions = Vec::with_capacity(subtitles.len());
    // 저장 순서에서 건너뛰기만 허용하면 같은 언어를 두 번 선택할 수 없다.
    let mut allowed = SUBTITLES.into_iter();
    for entry in subtitles {
        let (lang, _) = allowed
            .find(|(_, name)| *name == entry.header.name)
            .ok_or(DAMAGED)?;
        captions.push((lang, entry.document(&mut file, check)?));
    }

    check()?;
    unchanged(input, &original)?;
    let mut output = create(movie)?;
    let mut digest = Sha256::new();
    video.copy(&mut file, check, |bytes| {
        digest.update(bytes);
        output.write_all(bytes).map_err(|_| STORE.into())
    })?;
    check()?;
    output.sync_all().map_err(|_| STORE)?;
    let saved = output.metadata().map_err(msg)?;
    let movie_hash = ws::hex(&digest.finalize());
    // 쓴 도중 다른 파일로 바뀌었거나 앞쪽이 덮였는지 확인한다.
    let mut stored = unchanged(movie, &saved)?.take(video.size);
    if saved.len() != video.size
        || stream_hash(&mut stored, check)? != movie_hash
        || stored.limit() != 0
    {
        return Err(TAMPER.into());
    }
    check()?;
    unchanged(movie, &saved)?;
    unchanged(input, &original)?;
    Ok(Received {
        otio,
        captions,
        movie_hash,
    })
}
