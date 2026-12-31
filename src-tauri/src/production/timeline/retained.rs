//! Only a complete registered handoff can supply the picture for a new final.
//! Every sidecar and every publication still belongs to the current edit.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Master,
    Video,
}

fn classify(edit: &plan::Edit, id: &str, frames: u32, size: (u32, u32)) -> Option<Mode> {
    if edit.burn || !edit.overlays.is_empty() || edit.dimensions(false) != size {
        return None;
    }
    let mut at = 0;
    let mut mode = Mode::Master;
    for c in &edit.clips {
        if c.take != id
            || c.start != at
            || c.end <= at
            || !c.motion.is_empty()
            || c.fade_in != 0
            || c.fade_out != 0
        {
            return None;
        }
        if c.volume != 100
            || c.sound.is_some()
            || !c.patches.is_empty()
            || c.audio_in != 0
            || c.audio_out != 0
        {
            mode = Mode::Video;
        }
        at = c.end;
    }
    (at > 0 && at == frames).then_some(mode)
}

pub(super) struct Choice<'a> {
    source: &'a plan::Source,
    mode: Mode,
}

pub(super) fn select(plan: &Plan) -> Option<Choice<'_>> {
    let source = plan.sources.get(&plan.edit.clips.first()?.take)?;
    let record = &source.take.report;
    if source.adapter != "camera"
        || source.first != 0
        || record["frames"] != source.frames
        || record["fps"].as_f64() != Some(24.)
        || !digest(record["received"]["sha256"].as_str()?)
    {
        return None;
    }
    let mode = classify(
        &plan.edit,
        &source.take.id,
        source.frames,
        (source.width, source.height),
    )?;
    Some(Choice { source, mode })
}

impl Choice<'_> {
    fn receipt(&self) -> Value {
        json!({
            "mode": match self.mode { Mode::Master => "master", Mode::Video => "video" },
            "source": self.source.take.id,
            "sha256": self.source.take.hash,
            "archive": self.source.take.report["received"]["sha256"],
        })
    }

    pub(super) fn export(
        &self,
        ctx: &render::Job,
        plan: &Plan,
        movie: &Path,
    ) -> Res<(Value, Vec<f64>)> {
        let take = &self.source.take;
        let (_, before) = player::verified(&take.path, &take.hash)?;
        let gaps = match self.mode {
            Mode::Master => {
                ctx.copy_file(&take.path, movie)?;
                player::verified(movie, &take.hash)?;
                audio::movie_silence(ctx, movie, plan.edit.frames())?
            }
            Mode::Video => {
                let wav = ctx.dir.join("mix.wav");
                let gaps = audio::mix_received(ctx, plan, &wav, self.source)?;
                render::with_new_audio(ctx, &take.path, &wav, movie)?;
                gaps
            }
        };
        let mut info = render::inspect(ctx, plan, false, movie)?;
        if player::verified(&take.path, &take.hash)?.1 != before {
            return Err(CHANGED.into());
        }
        info["retained"] = self.receipt();
        Ok((info, gaps))
    }

    pub(super) fn confirm(
        &self,
        current: &Plan,
        dir: &Path,
        info: &Value,
        subs: &[String],
    ) -> Res<()> {
        let next = select(current).ok_or(CHANGED)?;
        if next.source.proof != self.source.proof || next.receipt() != self.receipt() {
            return Err(CHANGED.into());
        }
        let name = "최종.mp4";
        if self.mode == Mode::Master && info["hash"] != self.source.take.hash {
            return Err(TAMPER.into());
        }
        let list = intact(
            dir,
            &json!({"file":name, "hash":info["hash"], "manifest":info["manifest"]}),
        )?;
        if list.as_object().ok_or(TAMPER)?.len() != subs.len() + 1
            || !subs.iter().all(|s| list.get(s).is_some())
            || fs::read_dir(dir).map_err(msg)?.count() != subs.len() + 2
        {
            return Err(TAMPER.into());
        }
        render::check_subtitles((&current.edit, &dir.join(name), subs))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit() -> plan::Edit {
        let clip = |a: u32, b: u32| {
            json!({"take":"a","start":a,"end":b,"script":"","volume":100,
            "level":100,"captions":["","",""],"patches":[]})
        };
        serde_json::from_value(json!({"clips":[clip(0,10),clip(10,30),clip(30,48)],
            "aspect":"9:16","size":480,"burn":false}))
        .unwrap()
    }
    fn mode(edit: &plan::Edit) -> Option<Mode> {
        classify(edit, "a", 48, (480, 854))
    }

    #[test]
    fn external_cues_and_new_boundaries_keep_the_whole_movie() {
        let mut v = edit();
        v.clips[0].script = "다른 대본".into();
        v.clips[0].captions[0] = "새 문구".into();
        v.clips[1].level = 0;
        v.clips[1].end = 29;
        v.clips[2].start = 29;
        v.cues = Some(vec![plan::Cue {
            lang: "ko".into(),
            start: 2,
            end: 32,
            text: "자막".into(),
        }]);
        assert_eq!(mode(&v), Some(Mode::Master));
        assert_eq!(classify(&v, "a", 49, (480, 854)), None);
        assert_eq!(classify(&v, "a", 48, (854, 480)), None);
    }

    #[test]
    fn picture_changes_always_outweigh_a_new_mix() {
        let mut base = serde_json::to_value(edit()).unwrap();
        base["clips"][1]["volume"] = json!(0);
        for (key, value) in [
            ("/size", json!(720)),
            ("/aspect", json!("1:1")),
            ("/burn", json!(true)),
            ("/clips/0/start", json!(1)),
            ("/clips/1/end", json!(31)),
            ("/clips/1/start", json!(11)),
            ("/clips/2/end", json!(47)),
            ("/clips/2/take", json!("b")),
        ] {
            let mut v = base.clone();
            *v.pointer_mut(key).unwrap() = value;
            assert_eq!(mode(&serde_json::from_value(v).unwrap()), None, "{key}");
        }
        for (key, value) in [
            ("fadeIn", json!(1)),
            ("fadeOut", json!(1)),
            (
                "motion",
                json!([{"at":0,"x":4,"y":4,"opacity":100,"rotation":0,"scale":110,"speed":100}]),
            ),
        ] {
            let mut v = base.clone();
            v["clips"][2][key] = value;
            assert_eq!(mode(&serde_json::from_value(v).unwrap()), None);
        }
        let mut v = edit();
        v.clips.swap(0, 1);
        assert_eq!(mode(&v), None);
        base["overlays"] =
            json!([{"take":"a","at":0,"start":0,"end":5,"x":0,"y":0,"scale":50,"opacity":40}]);
        assert_eq!(mode(&serde_json::from_value(base).unwrap()), None);
    }

    #[test]
    fn every_sound_edit_keeps_only_picture() {
        for (key, value) in [
            ("volume", json!(96)),
            ("audioIn", json!(2)),
            ("audioOut", json!(1)),
            ("sound", json!({"hash":"sample","rel":"extra.wav"})),
            (
                "patches",
                json!([{"start":11,"end":14,"word":"말","reading":"말","sound":null}]),
            ),
        ] {
            let mut v = serde_json::to_value(edit()).unwrap();
            v["clips"][1][key] = value;
            assert_eq!(
                mode(&serde_json::from_value(v).unwrap()),
                Some(Mode::Video),
                "{key}"
            );
        }
    }

    #[test]
    fn neither_partial_footage_nor_a_camera_without_a_receipt_qualifies() {
        let id = "a".to_owned();
        let mut plan = Plan {
            root: PathBuf::new(),
            title: String::new(),
            stamp: String::new(),
            edit: edit(),
            sounds: Default::default(),
            sources: Default::default(),
        };
        let source = plan::Source {
            take: takes::Take {
                id: id.clone(),
                scene: id.clone(),
                version: String::new(),
                code: String::new(),
                kind: "video".into(),
                path: PathBuf::new(),
                hash: ws::sha(b"mp4"),
                status: "camera".into(),
                locked: false,
                tier: "other".into(),
                refs: json!([]),
                report: json!({"frames":48,"fps":24.0}),
            },
            model: String::new(),
            platform: String::new(),
            label: String::new(),
            first: 0,
            frames: 48,
            width: 480,
            height: 854,
            rel: String::new(),
            version_no: 0,
            adapter: "camera".into(),
            proof: String::new(),
        };
        plan.sources.insert(id.clone(), source);
        assert!(select(&plan).is_none());
        plan.sources.get_mut(&id).unwrap().take.report["received"] =
            json!({"sha256":ws::sha(b"bundle")});
        assert_eq!(select(&plan).unwrap().mode, Mode::Master);
        plan.sources.get_mut(&id).unwrap().first = 1;
        assert!(select(&plan).is_none());
        let s = plan.sources.get_mut(&id).unwrap();
        s.first = 0;
        s.adapter = "manual_import".into();
        assert!(select(&plan).is_none());
    }
}
