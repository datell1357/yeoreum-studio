//! Read only the exact, self-contained delivery layout produced by this app.
use super::*;
const OTIO: &str = "여름스튜디오에서 내보낸 원래 인계본을 선택하세요. 컷이나 소리 정보가 다릅니다.";
const SRT: &str = "별도 자막의 순서나 시각이 올바르지 않습니다. 인계본을 다시 받으세요.";

fn frame(time: &str) -> Res<u32> {
    // Only timestamps on the writer's 24 Hz grid are unambiguous.
    let number = |a: usize, b| {
        time.get(a..b)
            .and_then(|s| s.parse::<u32>().ok())
            .ok_or(SRT)
    };
    if time.len() != 12 {
        return Err(SRT.into());
    }
    let ms = ((number(0, 2)? * 60 + number(3, 5)?) * 60 + number(6, 8)?) * 1000 + number(9, 12)?;
    if ms > 3_600_000 {
        return Err(SRT.into());
    }
    let index = (ms * 24 + 500) / 1000;
    if render::subtitle_stamp(index) != time {
        return Err(SRT.into());
    }
    Ok(index)
}

fn subtitles(lang: &str, bytes: &[u8], cues: &mut Vec<plan::Cue>) -> Res<()> {
    let text = std::str::from_utf8(bytes).map_err(|_| SRT)?;
    let mut last = 0;
    for (i, block) in text
        .strip_suffix("\r\n\r\n")
        .ok_or(SRT)?
        .split("\r\n\r\n")
        .enumerate()
    {
        let (number, lines) = block.split_once("\r\n").ok_or(SRT)?;
        let (range, body) = lines.split_once("\r\n").ok_or(SRT)?;
        let (from, to) = range.split_once(" --> ").ok_or(SRT)?;
        let (start, end) = (frame(from)?, frame(to)?);
        if number != (i + 1).to_string()
            || cues.len() >= 4096
            || last > start
            || start >= end
            || body.len() > 640
            || body
                .split("\r\n")
                .any(|s| s.is_empty() || s.chars().any(char::is_control))
        {
            return Err(SRT.into());
        }
        cues.push(plan::Cue {
            lang: lang.into(),
            start,
            end,
            text: body.replace("\r\n", "\n"),
        });
        last = end;
    }
    Ok(())
}

pub(super) fn parse(otio: &[u8], captions: &[(&str, Vec<u8>)], source: &str) -> Res<plan::Edit> {
    let doc: Value = serde_json::from_slice(otio).map_err(|_| OTIO)?;
    let dim = |k: &str| {
        doc["metadata"]["studio"][k]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or(OTIO)
    };
    let (w, h) = (dim("width")?, dim("height")?);
    let cuts = doc["tracks"]["children"][0]["children"]
        .as_array()
        .ok_or(OTIO)?;
    if !(1..=512).contains(&cuts.len()) {
        return Err(OTIO.into());
    }
    let mut clips = Vec::with_capacity(cuts.len());
    let mut start = 0u32;
    for cut in cuts {
        let len = cut["source_range"]["duration"]["value"]
            .as_u64()
            .filter(|n| (1..=86_400).contains(n))
            .ok_or(OTIO)? as u32;
        let end = start + len;
        if end > 86_400 {
            return Err(OTIO.into());
        }
        clips.push(plan::Clip {
            take: source.into(),
            start,
            end,
            script: String::new(),
            captions: Default::default(),
            volume: 100,
            level: 100,
            sound: None,
            patches: vec![],
            motion: vec![],
            fade_in: 0,
            fade_out: 0,
            audio_in: 0,
            audio_out: 0,
        });
        start = end;
    }
    let mut cues = Vec::new();
    for (language, bytes) in captions {
        subtitles(language, bytes, &mut cues)?;
    }
    let edit = plan::Edit {
        clips,
        cues: Some(cues),
        overlays: vec![],
        burn: false,
        size: w.min(h),
        aspect: if w > h {
            "16:9"
        } else if w < h {
            "9:16"
        } else {
            "1:1"
        }
        .into(),
    };
    edit.validate()?;
    // Regeneration covers the audio track, all rates, names, references and
    // time ranges. It also rules out duplicate JSON keys and extra metadata.
    if exchange::portable(&edit)? != otio {
        return Err(OTIO.into());
    }
    Ok(edit)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn original() -> Vec<u8> {
        let clip = |n: u32| json!({"take":uid(),"start":12,"end":12+n,"script":"","captions":["","",""],"volume":100,"level":100,"patches":[]});
        let edit: plan::Edit = serde_json::from_value(
            json!({"clips":[clip(20),clip(29),clip(3)],"aspect":"9:16","size":480,"burn":true}),
        )
        .unwrap();
        exchange::portable(&edit).unwrap()
    }
    #[test]
    fn preserve_time_and_newlines_without_baking() {
        let srt=b"1\r\n00:00:00,042 --> 00:00:01,000\r\nOne\r\nTwo\r\n\r\n2\r\n00:00:01,000 --> 00:00:02,167\r\nThree\r\n\r\n".to_vec();
        let id = uid();
        let e = parse(&original(), &[("en", srt)], &id).unwrap();
        assert_eq!(e.aspect, "9:16");
        assert!(!e.burn);
        assert_eq!(
            e.clips.iter().map(|c| (c.start, c.end)).collect::<Vec<_>>(),
            [(0, 20), (20, 49), (49, 52)]
        );
        assert!(e
            .clips
            .iter()
            .all(|c| c.take == id && c.volume == 100 && c.sound.is_none()));
        let cues = e.cues.unwrap();
        assert_eq!(cues[0].text, "One\nTwo");
        assert_eq!((cues[0].start, cues[1].end), (1, 52));
    }
    #[test]
    fn writer_grid_roundtrips_at_every_frame() {
        for n in 0..=86_400 {
            assert_eq!(frame(&render::subtitle_stamp(n)).unwrap(), n);
        }
    }
    #[test]
    fn no_coercion_of_modified_ranges_or_references() {
        for (path, replacement) in [
            (
                "/tracks/children/0/children/0/media_references/DEFAULT_MEDIA/target_url",
                json!("../other.mp4"),
            ),
            (
                "/tracks/children/0/children/1/source_range/start_time/value",
                json!(21),
            ),
            (
                "/tracks/children/1/children/0/source_range/duration/value",
                json!(51),
            ),
            ("/global_start_time/rate", json!(30)),
            ("/metadata/studio/height", json!(720)),
        ] {
            let mut doc: Value = serde_json::from_slice(&original()).unwrap();
            *doc.pointer_mut(path).unwrap() = replacement;
            assert!(parse(&serde_json::to_vec(&doc).unwrap(), &[], &uid()).is_err());
        }
    }
    #[test]
    fn reject_wrong_subtitle_numbers_overlaps_lengths_and_off_grid_times() {
        let first = "1\r\n00:00:00,000 --> 00:00:01,000\r\nOne\r\n\r\n";
        for s in [
            first.replacen('1', "2", 1),
            first.replace("01,000", "01,001"),
            first.replace("01,000", "02,208"),
            first.replace("01,000", "00,000"),
            first.replace("One", "A\r\nB\r\nC"),
            first.replace("One", "A\nB"),
            format!("{}{}", first, first.replacen('1', "2", 1)),
            first.replace("01,000", "99,999"),
        ] {
            assert!(parse(&original(), &[("ko", s.into_bytes())], &uid()).is_err());
        }
    }
}
