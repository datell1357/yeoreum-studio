//! 현재 발행본과 선택한 자막만 담는 OTIOZ 1.0.0 저장기와 판독기.
use super::*;
use std::{
    io::Seek,
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    process::{Command, Stdio},
};

mod receive;
pub(super) use self::receive::read_received;

pub(super) struct Received {
    pub(super) otio: Vec<u8>,
    pub(super) captions: Vec<(&'static str, Vec<u8>)>,
    pub(super) movie_hash: String,
}

const ARCHIVE: &str = "bundle.zip";
const VERSION: &str = "version.txt";
const VERSION_BYTES: &[u8] = b"1.0.0";
const CONTENT: &str = "content.otio";
const VIDEO: &str = "media/final.mp4";
const OUTPUT_NAME: &str = "발행본.otioz";
const STORE: &str = "인계 파일을 만들 수 없습니다. 저장 공간과 폴더를 확인하세요.";
const DAMAGED: &str = "인계 파일의 구성이나 내용이 다릅니다. 발행본을 다시 확인하세요.";
const SUBTITLES: [(&str, &str); 3] = [
    ("ko", "captions/ko.srt"),
    ("en", "captions/en.srt"),
    ("ja", "captions/ja.srt"),
];

type Document<'a> = (&'static str, &'a [u8]);

fn documents<'a>(otio: &'a [u8], captions: &'a [(&str, Vec<u8>)]) -> Res<Vec<Document<'a>>> {
    if otio.is_empty() || captions.len() > SUBTITLES.len() {
        return Err(DAMAGED.into());
    }
    let mut docs: Vec<Document<'a>> = vec![(VERSION, VERSION_BYTES), (CONTENT, otio)];
    for (lang, name) in SUBTITLES {
        if let Some((_, bytes)) = captions.iter().find(|(key, _)| *key == lang) {
            if bytes.is_empty() {
                return Err(DAMAGED.into());
            }
            docs.push((name, bytes));
        }
    }
    // 알 수 없는 언어와 중복 선택 모두 거절한다. 언어 입력을 경로로 쓰지 않는다.
    if docs.len() != 2 + captions.len() {
        return Err(DENIED.into());
    }
    Ok(docs)
}

fn check_path(path: &Path) -> Res<()> {
    if !path.is_absolute()
        || path
            .components()
            .any(|p| p == std::path::Component::ParentDir)
    {
        return Err(DENIED.into());
    }
    Ok(())
}

fn open(path: &Path, directory: bool) -> Res<fs::File> {
    check_path(path)?;
    let mut flags = libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK;
    if directory {
        flags |= libc::O_DIRECTORY;
    }
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(flags)
        .open(path)
        .map_err(|_| DENIED)?;
    if !directory && !knowledge::regular_original(&file.metadata().map_err(msg)?) {
        return Err(DENIED.into());
    }
    Ok(file)
}

fn create(path: &Path) -> Res<fs::File> {
    check_path(path)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW_ANY)
        .open(path)
        .map_err(|_| STORE.into())
}

fn unchanged(path: &Path, before: &fs::Metadata) -> Res<fs::File> {
    let file = open(path, before.is_dir())?;
    let after = file.metadata().map_err(msg)?;
    if before.dev() != after.dev()
        || before.ino() != after.ino()
        || (!before.is_dir()
            && (before.len() != after.len()
                || before.mtime() != after.mtime()
                || before.mtime_nsec() != after.mtime_nsec()
                || before.ctime() != after.ctime()
                || before.ctime_nsec() != after.ctime_nsec()))
    {
        return Err(TAMPER.into());
    }
    Ok(file)
}

// 파일이 읽는 도중 늘어나도 처음 확인한 길이까지만 처리한다.
fn chunks(
    input: &mut impl Read,
    mut remaining: u64,
    check: &impl Fn() -> Res<()>,
    mut consume: impl FnMut(&[u8]) -> Res<()>,
) -> Res<()> {
    let mut buffer = vec![0; 256 * 1024];
    while remaining > 0 {
        check()?;
        let len = remaining.min(buffer.len() as u64) as usize;
        input.read_exact(&mut buffer[..len]).map_err(|_| DAMAGED)?;
        consume(&buffer[..len])?;
        remaining -= len as u64;
    }
    Ok(())
}

fn stage_movie(
    dir: &Path,
    input: &mut fs::File,
    len: u64,
    check: &impl Fn() -> Res<()>,
) -> Res<()> {
    check()?;
    let media = dir.join("media");
    fs::create_dir(&media).map_err(|_| STORE)?;
    let folder = open(&media, true)?;
    // APFS에서는 별도 파일로 복제하되 변경 전 블록은 공유한다. 두 핸들은 호출 중 열려 있다.
    let cloned = unsafe {
        libc::fclonefileat(
            input.as_raw_fd(),
            folder.as_raw_fd(),
            c"final.mp4".as_ptr(),
            0,
        )
    };
    if cloned != 0 {
        let mut out = create(&dir.join(VIDEO))?;
        chunks(input, len, check, |bytes| {
            out.write_all(bytes).map_err(|_| STORE.into())
        })?;
        out.sync_all().map_err(|_| STORE)?;
    }
    check()
}

struct Member {
    name: &'static str,
    size: u64,
    hash: String,
}

fn block<const N: usize>(file: &mut impl Read) -> Res<[u8; N]> {
    let mut bytes = [0; N];
    file.read_exact(&mut bytes).map_err(|_| DAMAGED)?;
    Ok(bytes)
}

fn short(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn word(bytes: &[u8], at: usize) -> u32 {
    u32::from(short(bytes, at)) | (u32::from(short(bytes, at + 2)) << 16)
}

struct Header {
    name: &'static str,
    fields: [u8; 26],
    offset: Option<u32>,
}

// 로컬과 중앙 헤더의 공통 필드와 허용된 이름만 읽는다. 확장 필드는 저장기에서만 처리한다.
fn read_header(file: &mut impl Read, central: bool) -> Res<Header> {
    let magic = block::<4>(file)?;
    if central {
        if &magic != b"PK\x01\x02" || block::<2>(file)?[1] != 3 {
            return Err(DAMAGED.into());
        }
    } else if &magic != b"PK\x03\x04" {
        return Err(DAMAGED.into());
    }
    let h = block::<26>(file)?;
    if short(&h, 2) & !0x0806 != 0 || short(&h, 4) != 0 {
        return Err(DAMAGED.into());
    }
    let offset = if central {
        let tail = block::<14>(file)?;
        // 주석, 다른 디스크, 볼륨·디렉터리·재분석 지점, Unix 링크와 특수 파일을 거부한다.
        if word(&tail, 0) != 0
            || short(&tail, 6) & 0x418 != 0
            || short(&tail, 8) & libc::S_IFMT != libc::S_IFREG
        {
            return Err(DAMAGED.into());
        }
        Some(word(&tail, 10))
    } else {
        None
    };
    let mut buf = [0; 32];
    let bytes = buf.get_mut(..usize::from(short(&h, 22))).ok_or(DAMAGED)?;
    file.read_exact(bytes).map_err(|_| DAMAGED)?;
    let name = [VERSION, CONTENT, VIDEO]
        .into_iter()
        .chain(SUBTITLES.map(|(_, name)| name))
        .find(|name| name.as_bytes() == bytes)
        .ok_or(DAMAGED)?;
    Ok(Header {
        name,
        fields: h,
        offset,
    })
}

// ZIP64의 확장 값은 원본 길이, 저장 길이, 로컬 헤더 위치 중 32비트를 넘는 순서다.
fn header(file: &mut impl Read, member: &Member, offset: Option<u64>) -> Res<()> {
    let entry = read_header(file, offset.is_some())?;
    if entry.name != member.name {
        return Err(DAMAGED.into());
    }
    let h = entry.fields;
    let mut sizes = vec![(word(&h, 18), member.size), (word(&h, 14), member.size)];
    if let Some(pair) = entry.offset.zip(offset) {
        sizes.push(pair);
    }
    let extra = short(&h, 24);
    let mut remaining = extra;
    if extra != 0 {
        let field = block::<4>(file)?;
        if extra < 4 || short(&field, 0) != 1 || short(&field, 2) != extra - 4 {
            return Err(DAMAGED.into());
        }
        remaining -= 4;
    }
    for (value, expected) in sizes {
        let actual = if value == u32::MAX && remaining >= 8 {
            remaining -= 8;
            u64::from_le_bytes(block(file)?)
        } else {
            u64::from(value)
        };
        if actual != expected {
            return Err(DAMAGED.into());
        }
    }
    if remaining != 0 {
        return Err(DAMAGED.into());
    }
    Ok(())
}

fn verify(file: &mut fs::File, members: &[Member], check: &impl Fn() -> Res<()>) -> Res<()> {
    let mut offsets = Vec::with_capacity(members.len());
    for member in members {
        check()?;
        offsets.push(file.stream_position().map_err(msg)?);
        header(file, member, None)?;
        let mut payload = file.take(member.size);
        if stream_hash(&mut payload, check)? != member.hash || payload.limit() != 0 {
            return Err(DAMAGED.into());
        }
    }
    let directory = file.stream_position().map_err(msg)?;
    for (member, offset) in members.iter().zip(offsets) {
        header(file, member, Some(offset))?;
    }
    verify_end(file, directory, members.len() as u64, true)?;
    check()
}

fn verify_end(file: &mut fs::File, directory: u64, count: u64, allow_zip64: bool) -> Res<()> {
    let end = file.stream_position().map_err(msg)?;
    let mut magic = block::<4>(file)?;
    let zip64 = allow_zip64 && &magic == b"PK\x06\x06";
    if zip64 {
        if u64::from_le_bytes(block(file)?) != 44 {
            return Err(DAMAGED.into());
        }
        block::<4>(file)?; // 작성 및 판독 버전
        for value in [0, count, count, end - directory, directory] {
            if u64::from_le_bytes(block(file)?) != value {
                return Err(DAMAGED.into());
            }
        }
        let locator = block::<20>(file)?;
        if &locator[..4] != b"PK\x06\x07"
            || word(&locator, 4) != 0
            || locator[8..16] != end.to_le_bytes()
            || word(&locator, 16) != 1
        {
            return Err(DAMAGED.into());
        }
        magic = block(file)?;
    }
    let trailer = block::<18>(file)?;
    let count_ok = |n: u16| u64::from(n) == count || (zip64 && n == u16::MAX);
    let size_ok = |n: u32, size: u64| u64::from(n) == size || (zip64 && n == u32::MAX);
    if &magic != b"PK\x05\x06"
        || word(&trailer, 0) != 0
        || !count_ok(short(&trailer, 4))
        || !count_ok(short(&trailer, 6))
        || !size_ok(word(&trailer, 8), end - directory)
        || !size_ok(word(&trailer, 12), directory)
        || short(&trailer, 16) != 0
        || file.stream_position().map_err(msg)? != file.metadata().map_err(msg)?.len()
    {
        return Err(DAMAGED.into());
    }
    Ok(())
}

fn command(tool: &str, dir: &Path) -> Command {
    let mut cmd = Command::new(tool);
    cmd.env_clear().current_dir(dir).stdin(Stdio::null());
    cmd
}

pub(super) fn write(
    ctx: &render::Job,
    target: &Path,
    movie: &Path,
    expected: &str,
    otio: &[u8],
    captions: &[(&str, Vec<u8>)],
) -> Res<()> {
    ctx.check()?;
    pack(
        ctx.dir,
        target,
        movie,
        expected,
        &documents(otio, captions)?,
        || ctx.check(),
        |cmd, error| ctx.execute(cmd, error),
    )
}

fn pack(
    root: &Path,
    target: &Path,
    movie: &Path,
    expected: &str,
    docs: &[Document<'_>],
    check: impl Fn() -> Res<()>,
    execute: impl Fn(&mut Command, &str) -> Res<()>,
) -> Res<()> {
    check()?;
    let out = root.join("publish");
    if target.as_os_str() != out.join(OUTPUT_NAME).as_os_str() || !digest(expected) {
        return Err(DENIED.into());
    }
    let dest = open(&out, true)?;
    let dest_id = dest.metadata().map_err(msg)?;
    if fs::read_dir(&out).map_err(msg)?.next().is_some() {
        return Err(STORE.into());
    }
    let mut input = open(movie, false)?;
    let original = input.metadata().map_err(msg)?;
    if original.len() == 0 {
        return Err(TAMPER.into());
    }
    let scratch = tempfile::Builder::new()
        .prefix(".otioz-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(root)
        .map_err(|_| STORE)?;
    let dir = scratch.path();
    let work = open(dir, true)?;
    let work_id = work.metadata().map_err(msg)?;
    if docs.len() > 2 {
        fs::create_dir(dir.join("captions")).map_err(|_| STORE)?;
    }
    let mut members = Vec::with_capacity(docs.len() + 1);
    for &(name, bytes) in docs {
        check()?;
        create(&dir.join(name))?
            .write_all(bytes)
            .map_err(|_| STORE)?;
        members.push(Member {
            name,
            size: bytes.len() as u64,
            hash: ws::sha(bytes),
        });
    }
    stage_movie(dir, &mut input, original.len(), &check)?;
    members.insert(
        2,
        Member {
            name: VIDEO,
            size: original.len(),
            hash: expected.into(),
        },
    );

    let archive = dir.join(ARCHIVE);
    let mut zip = command("/usr/bin/zip", dir);
    // 새 .zip 이름과 정해진 파일만 넘긴다. 폴더 재귀, 셸, 기존 묶음 갱신은 사용하지 않는다.
    zip.args(["-X", "-0", "-q", "-MM", "-y", ARCHIVE]);
    for member in &members {
        if open(&dir.join(member.name), false)?
            .metadata()
            .map_err(msg)?
            .len()
            != member.size
        {
            return Err(TAMPER.into());
        }
        zip.arg(member.name);
    }
    unchanged(movie, &original)?;
    unchanged(dir, &work_id)?;
    if !matches!(fs::symlink_metadata(&archive), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    {
        return Err(STORE.into());
    }
    execute(&mut zip, STORE)?;
    let mut file = open(&archive, false)?;
    file.sync_all().map_err(|_| STORE)?;
    let saved = file.metadata().map_err(msg)?;
    verify(&mut file, &members, &check)?;
    execute(
        command("/usr/bin/unzip", dir).args(["-tqq", ARCHIVE]),
        DAMAGED,
    )?;

    unchanged(movie, &original)?;
    unchanged(dir, &work_id)?;
    unchanged(&archive, &saved)?;
    unchanged(&out, &dest_id)?;
    if fs::read_dir(&out).map_err(msg)?.next().is_some() {
        return Err(STORE.into());
    }
    check()?;
    // 양쪽 부모를 연 채 고정된 파일명만 이동한다. 같은 이름이 먼저 생기면 교체하지 않는다.
    let rc = unsafe {
        libc::renameatx_np(
            work.as_raw_fd(),
            c"bundle.zip".as_ptr(),
            dest.as_raw_fd(),
            c"발행본.otioz".as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    if rc != 0 {
        return Err(STORE.into());
    }
    // 이동으로 ctime은 달라질 수 있다. 검증한 파일이 실제 인계 위치의 유일한 항목인지 확인한다.
    let moved = open(target, false)?.metadata().map_err(msg)?;
    if moved.dev() != saved.dev()
        || moved.ino() != saved.ino()
        || moved.len() != saved.len()
        || moved.modified().map_err(msg)? != saved.modified().map_err(msg)?
        || fs::read_dir(&out).map_err(msg)?.count() != 1
    {
        return Err(TAMPER.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, os::unix::fs::symlink};

    mod received;

    const MOVIE: &[u8] = b"test\x00\xffPK\x03\x04";
    const OTIO: &[u8] = br#"{"test":"media/final.mp4"}"#;

    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let movie = root.join("원본 이름.mp4");
        fs::write(&movie, MOVIE).unwrap();
        fs::create_dir(root.join("publish")).unwrap();
        let target = root.join("publish").join(OUTPUT_NAME);
        (temp, root, movie, target)
    }

    fn run(cmd: &mut Command, error: &str) -> Res<()> {
        if cmd
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(msg)?
            .success()
        {
            Ok(())
        } else {
            Err(error.into())
        }
    }

    #[test]
    fn all_eight_subtitle_selections_have_only_the_promised_names_and_bytes() {
        for mask in 0..8 {
            let (_temp, root, movie, target) = fixture();
            let mut captions = Vec::new();
            let mut names = String::from("version.txt\ncontent.otio\nmedia/final.mp4\n");
            let mut bytes = [b"1.0.0".as_slice(), OTIO, MOVIE].concat();
            for (i, lang) in ["ko", "en", "ja"].into_iter().enumerate() {
                if mask & (1 << i) != 0 {
                    let text = format!("1\r\n00:00:00,000 --> 00:00:01,000\r\n{lang} 자막\r\n\r\n");
                    names.push_str(&format!("captions/{lang}.srt\n"));
                    bytes.extend_from_slice(text.as_bytes());
                    captions.push((lang, text.into_bytes()));
                }
            }
            captions.reverse();
            let docs = documents(OTIO, &captions).unwrap();
            pack(
                &root,
                &target,
                &movie,
                &ws::sha(MOVIE),
                &docs,
                || Ok(()),
                run,
            )
            .unwrap();
            for (option, expected) in [("-Z1", names.as_bytes()), ("-p", bytes.as_slice())] {
                let result = command("/usr/bin/unzip", target.parent().unwrap())
                    .args([option, OUTPUT_NAME])
                    .output()
                    .unwrap();
                assert!(result.status.success());
                assert_eq!(result.stdout, expected);
            }
            assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
            assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);

            let extracted = root.join("받은 영상.mp4");
            let received = read_received(&target, &extracted, &|| Ok(())).unwrap();
            captions.reverse();
            assert_eq!(received.otio, OTIO);
            assert_eq!(received.captions, captions);
            assert_eq!(received.movie_hash, ws::sha(MOVIE));
            assert_eq!(fs::read(extracted).unwrap(), MOVIE);
            assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
        }
    }

    #[test]
    fn filenames_cannot_be_supplied_by_the_caller() {
        for lang in ["", "../ko", "-@", "ja.srt", "ko/en", "EN", "fr"] {
            assert!(documents(OTIO, &[(lang, vec![1])]).is_err());
        }
        assert!(documents(OTIO, &[("ko", vec![1]), ("ko", vec![2])]).is_err());
        assert!(documents(OTIO, &[("ja", vec![])]).is_err());
        assert!(documents(&[], &[]).is_err());
    }

    #[test]
    fn reject_escaped_paths_links_and_occupied_destinations_before_launch() {
        let (_temp, root, movie, target) = fixture();
        let attempt = |from: &Path, to: &Path| {
            pack(
                &root,
                to,
                from,
                &ws::sha(MOVIE),
                &documents(OTIO, &[]).unwrap(),
                || Ok(()),
                |_, _| panic!("잘못된 경로로 압축을 시작했습니다."),
            )
        };
        assert!(attempt(&movie, &root.join("publish/../발행본.otioz")).is_err());
        let link = root.join("link");
        symlink(&movie, &link).unwrap();
        assert!(attempt(&link, &target).is_err());
        let parent = root.join("alias");
        symlink(&root, &parent).unwrap();
        assert!(attempt(&parent.join("원본 이름.mp4"), &target).is_err());
        fs::hard_link(&movie, root.join("other")).unwrap();
        assert!(attempt(&movie, &target).is_err());
        fs::write(&target, b"old").unwrap();
        assert!(attempt(&movie, &target).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"old");
    }

    #[test]
    fn wrong_movie_digest_changed_document_or_extra_member_leaves_no_output() {
        for case in ["digest", "content", "extra", "source", "damaged"] {
            let (_temp, root, movie, target) = fixture();
            let expected = if case == "digest" {
                ws::sha(b"other")
            } else {
                ws::sha(MOVIE)
            };
            let result = pack(
                &root,
                &target,
                &movie,
                &expected,
                &documents(OTIO, &[]).unwrap(),
                || Ok(()),
                |cmd, error| {
                    let dir = cmd.get_current_dir().unwrap().to_path_buf();
                    if cmd.get_program() == "/usr/bin/zip" {
                        if case == "content" {
                            fs::write(dir.join("content.otio"), vec![b'x'; OTIO.len()]).unwrap();
                        }
                        if case == "extra" {
                            fs::write(dir.join("other"), b"extra").unwrap();
                            cmd.arg("other");
                        }
                    }
                    run(cmd, error)?;
                    if cmd.get_program() == "/usr/bin/unzip" {
                        if case == "source" {
                            fs::write(&movie, b"changed").unwrap();
                        }
                        if case == "damaged" {
                            fs::write(dir.join(ARCHIVE), b"broken").unwrap();
                        }
                    }
                    Ok(())
                },
            );
            assert!(result.is_err(), "{case}");
            assert!(!target.exists());
            assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        }
    }

    #[test]
    fn cancellation_and_competing_output_are_not_published_over() {
        for cancel in [true, false] {
            let (_temp, root, movie, target) = fixture();
            let stopped = Cell::new(false);
            let result = pack(
                &root,
                &target,
                &movie,
                &ws::sha(MOVIE),
                &documents(OTIO, &[]).unwrap(),
                || {
                    if stopped.get() {
                        Err(crate::agents::STOPPED.into())
                    } else {
                        Ok(())
                    }
                },
                |cmd, error| {
                    run(cmd, error)?;
                    if cancel {
                        stopped.set(true);
                    } else if cmd.get_program() == "/usr/bin/unzip" {
                        fs::write(&target, b"first").unwrap();
                    }
                    Ok(())
                },
            );
            assert!(result.is_err());
            assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
            if cancel {
                assert_eq!(result.unwrap_err(), crate::agents::STOPPED);
                assert!(!target.exists());
            } else {
                assert_eq!(fs::read(&target).unwrap(), b"first");
            }
        }
    }

    #[test]
    fn large_streams_observe_stop_between_bounded_reads() {
        let consumed = Cell::new(0);
        let result = chunks(
            &mut std::io::repeat(1),
            5u64 << 30,
            &|| {
                if consumed.get() == 0 {
                    Ok(())
                } else {
                    Err(crate::agents::STOPPED.into())
                }
            },
            |bytes| {
                consumed.set(bytes.len());
                Ok(())
            },
        );
        assert_eq!(result.unwrap_err(), crate::agents::STOPPED);
        assert_eq!(consumed.get(), 256 * 1024);
        assert!(chunks(&mut &b"x"[..], 2, &|| Ok(()), |_| Ok(())).is_err());
    }
}
