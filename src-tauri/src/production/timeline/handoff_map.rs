//! 검증한 편집판에서 외부 인계에 필요한 컷별 설정만 집계한다.
use super::*;

const LANGS: [&str; 3] = ["ko", "en", "ja"];

struct Span {
    start: u32,
    end: u32,
    overlay: bool,
    languages: [bool; 3],
}

// 컷과 독립 트랙 모두 끝을 제외한다. 인계표에 쓸 때만 끝 번호를 하나 줄인다.
fn intersecting(spans: &mut [Span], start: u32, end: u32) -> &mut [Span] {
    let first = spans.partition_point(|s| s.end <= start);
    let past = spans.partition_point(|s| s.start < end);
    &mut spans[first..past]
}

fn spans(edit: &plan::Edit) -> Vec<Span> {
    let mut spans = Vec::with_capacity(edit.clips.len());
    let mut start = 0;
    for clip in &edit.clips {
        let end = start + clip.len();
        // 렌더러처럼 독립 자막이 빈 목록이어도 구형 컷 자막으로 돌아가지 않는다.
        let languages = if edit.cues.is_none() {
            clip.captions.each_ref().map(|text| !text.trim().is_empty())
        } else {
            [false; 3]
        };
        spans.push(Span {
            start,
            end,
            overlay: false,
            languages,
        });
        start = end;
    }
    if let Some(cues) = &edit.cues {
        for cue in cues {
            if let Some(i) = LANGS.iter().position(|&lang| lang == cue.lang) {
                for span in intersecting(&mut spans, cue.start, cue.end) {
                    span.languages[i] = true;
                }
            }
        }
    }
    // 인계할 설정이므로 완전히 투명한 겹침도 포함한다.
    for layer in &edit.overlays {
        let end = layer.at + (layer.end - layer.start);
        for span in intersecting(&mut spans, layer.at, end) {
            span.overlay = true;
        }
    }
    spans
}

fn enabled(items: impl IntoIterator<Item = (&'static str, bool)>) -> Vec<&'static str> {
    items
        .into_iter()
        .filter_map(|(name, on)| on.then_some(name))
        .collect()
}

pub(super) fn report(plan: &Plan) -> Value {
    let edit = &plan.edit;
    let (width, height) = edit.dimensions(false);
    let spans = spans(edit);
    let mut rows = Vec::with_capacity(spans.len());
    let (mut picture, mut sound, mut captions, mut fit) = (0u32, 0u32, 0u32, 0u32);
    for (i, (clip, span)) in edit.clips.iter().zip(&spans).enumerate() {
        let source = &plan.sources[&clip.take];
        let resize = (source.width, source.height) != (width, height);
        let languages = enabled(LANGS.into_iter().zip(span.languages));
        let keys = &clip.motion;
        let variable = clip.len() > 2 && keys.windows(2).any(|p| p[0].speed != p[1].speed);
        let video = enabled([
            ("position", keys.iter().any(|k| k.x != 0 || k.y != 0)),
            ("scale", keys.iter().any(|k| k.scale != 100)),
            ("rotation", keys.iter().any(|k| k.rotation != 0)),
            ("opacity", keys.iter().any(|k| k.opacity != 100)),
            ("speed", variable),
            ("fade", clip.fade_in != 0 || clip.fade_out != 0),
            ("overlay", span.overlay),
            ("burn", edit.burn && !languages.is_empty()),
        ]);
        let audio = enabled([
            ("mute", clip.volume == 0),
            ("volume", !matches!(clip.volume, 0 | 100)),
            ("added", clip.sound.is_some()),
            ("patch", !clip.patches.is_empty()),
            ("fade", clip.audio_in != 0 || clip.audio_out != 0),
        ]);
        picture += u32::from(!video.is_empty());
        sound += u32::from(!audio.is_empty());
        captions += u32::from(!languages.is_empty());
        fit += u32::from(resize);
        rows.push(json!({
            "cut": i + 1, "start": span.start, "end": span.end - 1,
            "picture": video, "sound": audio, "languages": languages, "fit": resize
        }));
    }
    let languages = enabled(
        LANGS
            .into_iter()
            .enumerate()
            .map(|(i, lang)| (lang, spans.iter().any(|s| s.languages[i]))),
    );
    // Plan::build가 주 영상과 겹침의 테이크를 같은 키로 한 번씩 등록한다.
    json!({
        "frames": edit.frames(), "clips": rows.len(), "sources": plan.sources.len(),
        "width": width, "height": height, "burn": edit.burn, "languages": languages,
        "picture": picture, "sound": sound, "captions": captions, "fit": fit, "rows": rows
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(id: &str, width: u32, height: u32) -> plan::Source {
        plan::Source {
            take: takes::Take {
                id: id.into(),
                scene: String::new(),
                version: String::new(),
                code: String::new(),
                kind: "video".into(),
                path: "비공개.mp4".into(),
                hash: String::new(),
                status: String::new(),
                locked: true,
                tier: String::new(),
                refs: json!([]),
                report: Value::Null,
            },
            model: String::new(),
            platform: String::new(),
            label: "원본 이름".into(),
            first: 0,
            frames: 1440,
            width,
            height,
            rel: "비공개.mp4".into(),
            version_no: 1,
            adapter: String::new(),
            proof: String::new(),
        }
    }

    fn fixture(lengths: &[u32]) -> Plan {
        let clips: Vec<_> = lengths
            .iter()
            .map(|&len| {
                json!({
                    "take":"a", "start":12, "end":12+len, "script":"대본", "captions":["","",""],
                    "volume":100, "level":100, "patches":[]
                })
            })
            .collect();
        Plan {
            title: "작품명".into(),
            root: Default::default(),
            stamp: String::new(),
            edit: serde_json::from_value(json!({
                "clips":clips, "aspect":"16:9", "size":480, "burn":true
            }))
            .unwrap(),
            sources: [("a".into(), source("a", 854, 480))].into(),
            sounds: Default::default(),
        }
    }

    fn key(at: u32, speed: u32) -> plan::Motion {
        plan::Motion {
            at,
            speed,
            x: 0,
            y: 0,
            scale: 100,
            rotation: 0,
            opacity: 100,
        }
    }

    fn overlay(take: &str, at: u32, len: u32) -> plan::Overlay {
        plan::Overlay {
            take: take.into(),
            at,
            start: 25,
            end: 25 + len,
            x: 10,
            y: 0,
            scale: 40,
            opacity: 0,
        }
    }

    fn cue(lang: &str, start: u32, end: u32) -> plan::Cue {
        plan::Cue {
            lang: lang.into(),
            start,
            end,
            text: "내용".into(),
        }
    }

    #[test]
    fn default_keys_constant_speed_and_fit_do_not_count_as_picture() {
        let mut p = fixture(&[6, 1, 2]);
        p.sources.insert("b".into(), source("b", 854, 482));
        let clips = &mut p.edit.clips;
        clips[0].motion = vec![key(0, 125), key(5, 125)];
        clips[0].captions[1] = "　 ".into();
        clips[0].level = 35;
        clips[1].take = "b".into();
        clips[1].motion = vec![key(0, 100)];
        clips[2].motion = vec![key(0, 50), key(1, 200)];
        assert_eq!(
            report(&p),
            json!({
                "frames":9, "clips":3, "sources":2, "width":854, "height":480,
                "burn":true, "languages":[], "picture":0, "sound":0, "captions":0, "fit":1,
                "rows":[
                    {"cut":1,"start":0,"end":5,"picture":[],"sound":[],"languages":[],"fit":false},
                    {"cut":2,"start":6,"end":6,"picture":[],"sound":[],"languages":[],"fit":true},
                    {"cut":3,"start":7,"end":8,"picture":[],"sound":[],"languages":[],"fit":false}
                ]
            })
        );
    }

    #[test]
    fn all_effects_keep_order_count_once_and_exclude_private_text() {
        let mut p = fixture(&[8]);
        let c = &mut p.edit.clips[0];
        c.motion = vec![key(0, 100), key(3, 150), key(7, 100)];
        c.motion[1].y = -8;
        c.motion[1].scale = 85;
        c.motion[2].rotation = -10;
        c.motion[2].opacity = 70;
        c.fade_out = 2;
        c.captions = ["한글".into(), " ".into(), "日本語".into()];
        c.volume = 0;
        c.sound = Some(plan::Sound {
            rel: "소리.wav".into(),
            hash: "0".repeat(64),
        });
        c.level = 0;
        c.patches.push(plan::Patch {
            start: 13,
            end: 16,
            word: "대본".into(),
            reading: "대본".into(),
            sound: None,
        });
        c.audio_in = 1;
        p.edit.overlays = vec![overlay("b", 1, 2), overlay("a", 5, 3)];
        p.sources.insert("b".into(), source("b", 1920, 1080));
        assert_eq!(
            report(&p),
            json!({
                "frames":8,"clips":1,"sources":2,"width":854,"height":480,"burn":true,
                "languages":["ko","ja"],"picture":1,"sound":1,"captions":1,"fit":0,
                "rows":[{
                    "cut":1,"start":0,"end":7,"fit":false,
                    "picture":["position","scale","rotation","opacity","speed","fade","overlay","burn"],
                    "sound":["mute","added","patch","fade"],"languages":["ko","ja"]
                }]
            })
        );
    }

    #[test]
    fn audio_and_picture_settings_are_independent() {
        let mut p = fixture(&[4; 5]);
        let clips = &mut p.edit.clips;
        clips[0].volume = 125;
        clips[0].audio_out = 1;
        clips[1].fade_in = 1;
        clips[2].motion = vec![key(0, 100)];
        clips[2].motion[0].x = 1;
        clips[3].patches.push(plan::Patch {
            start: 12,
            end: 15,
            word: "대본".into(),
            reading: String::new(),
            sound: Some(plan::Sound {
                rel: "교체.wav".into(),
                hash: "1".repeat(64),
            }),
        });
        clips[4].volume = 0;
        let r = report(&p);
        assert_eq!(r["sound"], 3);
        assert_eq!(r["picture"], 2);
        assert_eq!(r["rows"][0]["sound"], json!(["volume", "fade"]));
        assert_eq!(r["rows"][0]["picture"], json!([]));
        assert_eq!(r["rows"][1]["picture"], json!(["fade"]));
        assert_eq!(r["rows"][1]["sound"], json!([]));
        assert_eq!(r["rows"][2]["picture"], json!(["position"]));
        assert_eq!(r["rows"][3]["sound"], json!(["patch"]));
        assert_eq!(r["rows"][4]["sound"], json!(["mute"]));
    }

    #[test]
    fn independent_cues_override_legacy_even_when_empty_or_not_burned() {
        let mut p = fixture(&[4, 1, 5, 2]);
        p.edit.clips[3].captions[0] = "구형".into();
        p.edit.cues = Some(vec![]);
        let empty = report(&p);
        assert_eq!(empty["languages"], json!([]));
        assert_eq!(empty["captions"], 0);
        assert_eq!(empty["picture"], 0);

        p.edit.cues = Some(vec![
            cue("ja", 4, 10),
            cue("en", 8, 9),
            cue("ko", 3, 5),
            cue("en", 5, 6),
        ]);
        p.edit.burn = false;
        let r = report(&p);
        assert_eq!(r["burn"], Value::Bool(false));
        assert_eq!(r["picture"], 0);
        assert_eq!(r["captions"], 3);
        assert_eq!(r["languages"], json!(["ko", "en", "ja"]));
        assert_eq!(r["rows"][0]["languages"], json!(["ko"]));
        assert_eq!(r["rows"][1]["languages"], json!(["ko", "ja"]));
        assert_eq!(r["rows"][2]["languages"], json!(["en", "ja"]));
        assert_eq!(r["rows"][3]["languages"], json!([]));
        p.edit.burn = true;
        let burned = report(&p);
        assert_eq!(burned["picture"], 3);
        assert_eq!(burned["rows"][1]["picture"], json!(["burn"]));
        assert_eq!(burned["rows"][3]["picture"], json!([]));
    }

    #[test]
    fn every_half_open_range_matches_rendered_cues_and_tracks_transparent_overlays() {
        let mut p = fixture(&[2, 1, 3, 2]);
        for start in 0..8 {
            for end in start + 1..=8 {
                p.edit.overlays = vec![overlay("a", start, end - start)];
                p.edit.cues = Some(vec![cue("ko", start, end)]);
                let r = report(&p);
                let mut count = 0u32;
                for (i, mut range) in [0..2, 2..3, 3..6, 6..8].into_iter().enumerate() {
                    let visible = range
                        .clone()
                        .any(|f| render::captions_at(&p.edit, f).unwrap()["ko"] == "내용");
                    assert_eq!(visible, range.any(|f| (start..end).contains(&f)));
                    let expected = if visible {
                        json!(["overlay", "burn"])
                    } else {
                        json!([])
                    };
                    assert_eq!(r["rows"][i]["picture"], expected);
                    count += u32::from(visible);
                }
                assert_eq!(r["picture"], count);
                assert_eq!(r["captions"], count);
            }
        }
    }

    #[test]
    fn thirty_minutes_keep_every_cut_on_the_output_clock() {
        let mut p = fixture(&[144; 300]);
        p.edit.size = 1080;
        p.edit.aspect = "9:16".into();
        p.edit.cues = Some(vec![cue("en", 21_599, 21_601), cue("ja", 43_199, 43_200)]);
        p.edit.overlays = vec![overlay("a", 0, 144)];
        let r = report(&p);
        assert_eq!(r["frames"], 43_200);
        assert_eq!(r["clips"], 300);
        assert_eq!(r["sources"], 1);
        assert_eq!(r["width"], 1080);
        assert_eq!(r["height"], 1920);
        assert_eq!(r["fit"], 300);
        assert_eq!(r["captions"], 3);
        assert_eq!(r["picture"], 4);
        let rows = r["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 300);
        for (i, row) in rows.iter().enumerate() {
            assert_eq!(row["cut"], i + 1);
            assert_eq!(row["start"], i * 144);
            assert_eq!(row["end"], (i + 1) * 144 - 1);
        }
        assert_eq!(rows[299]["languages"], json!(["ja"]));
    }
}
