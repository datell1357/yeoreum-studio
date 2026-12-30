use super::*;

fn sample(bytes: &[u8]) -> (tempfile::TempDir, PathBuf, PathBuf) {
    let (temp, root, movie, target) = fixture();
    fs::write(&movie, bytes).unwrap();
    let captions = [("ko", b"one".to_vec()), ("en", b"two".to_vec())];
    pack(
        &root,
        &target,
        &movie,
        &ws::sha(bytes),
        &documents(OTIO, &captions).unwrap(),
        || Ok(()),
        run,
    )
    .unwrap();
    (temp, target, root.join("final.mp4"))
}

// 저장기가 실제로 기록한 중앙 헤더에서 변조할 위치를 찾는다.
fn positions(zip: &[u8], name: &str) -> (usize, usize) {
    let central = zip
        .windows(name.len())
        .rposition(|w| w == name.as_bytes())
        .unwrap()
        - 46;
    assert_eq!(&zip[central..central + 4], b"PK\x01\x02");
    (word(zip, central + 42) as usize, central)
}

#[track_caller]
fn reject(zip: &[u8]) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let input = root.join(OUTPUT_NAME);
    fs::write(&input, zip).unwrap();
    let result = read_received(&input, &root.join("final.mp4"), &|| Ok(()));
    assert_eq!(result.err().as_deref(), Some(DAMAGED));
}

#[test]
fn every_payload_and_both_crc_fields_are_checked() {
    let (_temp, input, _) = sample(MOVIE);
    let zip = fs::read(input).unwrap();
    for name in [
        VERSION,
        CONTENT,
        VIDEO,
        "captions/ko.srt",
        "captions/en.srt",
    ] {
        let (local, central) = positions(&zip, name);
        for at in [local + 30 + name.len(), local + 14, central + 16] {
            let mut bad = zip.clone();
            bad[at] ^= 1;
            reject(&bad);
        }
        let mut bad = zip.clone();
        bad[local + 14] ^= 1;
        bad[central + 16] ^= 1;
        reject(&bad);
    }
    // CRC가 맞아도 1.0.1은 지원하지 않는다.
    let (local, central) = positions(&zip, VERSION);
    let mut bad = zip;
    bad[local + 30 + VERSION.len() + 4] = b'1';
    for at in [local + 14, central + 16] {
        bad[at..at + 4].copy_from_slice(&0x643c52a0u32.to_le_bytes());
    }
    reject(&bad);
}

#[test]
fn refuse_paths_duplicate_languages_extra_members_and_reordered_captions() {
    let (_temp, input, _) = sample(MOVIE);
    let zip = fs::read(input).unwrap();
    let rename = |data: &mut [u8], name: &str, replacement: &str| {
        let (local, central) = positions(&zip, name);
        for at in [local + 30, central + 46] {
            data[at..at + name.len()].copy_from_slice(replacement.as_bytes());
        }
    };
    for name in [
        "../outside/file",
        "/abs/folder.srt",
        "captions\\en.srt",
        "captions/fr.srt",
        "captions/ko.srt",
        "captions/EN.srt",
        VIDEO,
    ] {
        let mut bad = zip.clone();
        rename(&mut bad, "captions/en.srt", name);
        reject(&bad);
    }
    let mut swapped = zip.clone();
    rename(&mut swapped, "captions/ko.srt", "captions/en.srt");
    rename(&mut swapped, "captions/en.srt", "captions/ko.srt");
    reject(&swapped);
    let mut missing = zip.clone();
    rename(&mut missing, VIDEO, "captions/ja.srt");
    reject(&missing);
}

#[test]
fn refuse_compression_flags_links_zip64_and_inconsistent_directory() {
    let (_temp, input, _) = sample(MOVIE);
    let zip = fs::read(input).unwrap();
    let (local, central) = positions(&zip, VIDEO);
    for (field, value) in [
        (0, 45u16),
        (2, 1),
        (2, 8),
        (2, 0x800),
        (4, 8),
        (14, 0),
        (24, 20),
    ] {
        let mut bad = zip.clone();
        for at in [local + 4 + field, central + 6 + field] {
            bad[at..at + 2].copy_from_slice(&value.to_le_bytes());
        }
        reject(&bad);
    }
    for field in [0, 5, 12, 20, 24, 28, 30, 32, 34, 42, 46] {
        let mut bad = zip.clone();
        bad[central + field] ^= 1;
        reject(&bad);
    }
    for attr in [0x08u16, 0x10, 0x400] {
        let mut bad = zip.clone();
        bad[central + 38..central + 40].copy_from_slice(&attr.to_le_bytes());
        reject(&bad);
    }
    for mode in [libc::S_IFLNK, libc::S_IFDIR, libc::S_IFIFO] {
        let mut bad = zip.clone();
        bad[central + 40..central + 42].copy_from_slice(&mode.to_le_bytes());
        reject(&bad);
    }
    for at in zip.len() - 22..zip.len() {
        let mut bad = zip.clone();
        bad[at] ^= 1;
        reject(&bad);
    }
    for end in [0, 11, local + 30, central + 8, zip.len() - 1] {
        reject(&zip[..end]);
    }
    reject(&[zip.as_slice(), b"x"].concat());
    reject(&[b"x", zip.as_slice()].concat());
}

#[test]
fn valid_zip64_end_is_only_accepted_by_the_writer() {
    let (_temp, input, _) = sample(MOVIE);
    let mut zip = fs::read(&input).unwrap();
    let end = zip.split_off(zip.len() - 22);
    let offset = zip.len() as u64;
    let count = u64::from(short(&end, 10));
    let directory = u64::from(word(&end, 16));
    zip.extend_from_slice(b"PK\x06\x06");
    zip.extend_from_slice(&44u64.to_le_bytes());
    zip.extend_from_slice(&[45, 3, 45, 0]);
    for value in [0, count, count, offset - directory, directory] {
        zip.extend_from_slice(&value.to_le_bytes());
    }
    zip.extend_from_slice(b"PK\x06\x07\0\0\0\0");
    zip.extend_from_slice(&offset.to_le_bytes());
    zip.extend_from_slice(&1u32.to_le_bytes());
    zip.extend_from_slice(&end);
    fs::write(&input, &zip).unwrap();
    let mut file = fs::File::open(input).unwrap();
    file.seek(std::io::SeekFrom::Start(offset)).unwrap();
    verify_end(&mut file, directory, count, true).unwrap();
    reject(&zip);
}

#[test]
fn enforce_per_member_limits_before_copying() {
    let (_temp, input, movie) = sample(MOVIE);
    let zip = fs::read(&input).unwrap();
    for (name, limit) in [
        (CONTENT, 8u32 << 20),
        (VIDEO, 512 << 20),
        ("captions/ko.srt", 4 << 20),
    ] {
        let (local, central) = positions(&zip, name);
        for size in [0, limit + 1, u32::MAX] {
            let mut bad = zip.clone();
            for at in [local + 18, local + 22, central + 20, central + 24] {
                bad[at..at + 4].copy_from_slice(&size.to_le_bytes());
            }
            fs::write(&input, bad).unwrap();
            let error = read_received(&input, &movie, &|| Ok(())).err().unwrap();
            if size > limit {
                assert!(error.contains("MiB"));
            }
            assert!(!movie.exists());
        }
    }
}

#[test]
fn reject_filesystem_links_traversal_and_existing_output() {
    let (_temp, input, movie) = sample(MOVIE);
    let dir = movie.parent().unwrap();
    let link = dir.join("alias");
    symlink(dir, &link).unwrap();
    let linked_input = dir.join("linked.otioz");
    symlink(&input, &linked_input).unwrap();
    let linked_movie = dir.join("linked.mp4");
    symlink(&movie, &linked_movie).unwrap();
    for path in [
        linked_input,
        link.join("publish").join(OUTPUT_NAME),
        dir.join("publish/../publish").join(OUTPUT_NAME),
    ] {
        assert!(read_received(&path, &movie, &|| Ok(())).is_err());
    }
    for path in [
        linked_movie,
        link.join("final.mp4"),
        dir.join("publish/../final.mp4"),
    ] {
        assert!(read_received(&input, &path, &|| Ok(())).is_err());
    }
    assert!(!movie.exists());
    let occupied = dir.join("existing.mp4");
    fs::write(&occupied, b"existing").unwrap();
    assert!(read_received(&input, &occupied, &|| Ok(())).is_err());
    assert_eq!(fs::read(occupied).unwrap(), b"existing");
    fs::hard_link(&input, dir.join("other.otioz")).unwrap();
    assert!(read_received(&input, &movie, &|| Ok(())).is_err());
    assert!(!movie.exists());
}

#[test]
fn interrupt_or_replace_files_between_movie_chunks() {
    let bytes = vec![0x51; 600_000];
    let (_temp, input, output) = sample(&bytes);
    let original = fs::read(&input).unwrap();
    let stopped = read_received(&input, &output, &|| Err(crate::agents::STOPPED.into()));
    assert_eq!(stopped.err().as_deref(), Some(crate::agents::STOPPED));
    assert!(!output.exists());
    for case in ["stop", "input", "output", "overwrite", "source-overwrite"] {
        let movie = output.with_file_name(case);
        let changed = Cell::new(false);
        let result = read_received(&input, &movie, &|| {
            if movie
                .metadata()
                .is_ok_and(|m| (1..bytes.len() as u64).contains(&m.len()))
                && !changed.replace(true)
            {
                match case {
                    "stop" => return Err(crate::agents::STOPPED.into()),
                    "input" => {
                        let other = input.with_extension("tmp");
                        fs::write(&other, &original).unwrap();
                        fs::rename(other, &input).unwrap();
                    }
                    "output" => {
                        fs::rename(&movie, movie.with_extension("tmp")).unwrap();
                        fs::write(&movie, &bytes).unwrap();
                    }
                    "overwrite" | "source-overwrite" => fs::OpenOptions::new()
                        .write(true)
                        .open(if case == "overwrite" { &movie } else { &input })
                        .unwrap()
                        .write_all(b"x")
                        .unwrap(),
                    _ => unreachable!(),
                }
            }
            Ok(())
        });
        assert!(changed.get(), "{case}");
        let error = result.err().unwrap();
        assert_eq!(
            error,
            if case == "stop" {
                crate::agents::STOPPED
            } else {
                TAMPER
            }
        );
        if case != "source-overwrite" {
            assert_eq!(fs::read(&input).unwrap(), original);
        }
    }
}
