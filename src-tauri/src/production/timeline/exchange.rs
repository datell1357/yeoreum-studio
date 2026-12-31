use super::*;
use std::fmt::Write as _;
const SOUND: &str = "편집음성.wav";
fn time(n: u32) -> Value {
    json!({"OTIO_SCHEMA":"RationalTime.1","rate":24.0,"value":n})
}
fn range(start: u32, frames: u32) -> Value {
    json!({"OTIO_SCHEMA":"TimeRange.1","start_time":time(start),"duration":time(frames)})
}
fn clip(name: &str, url: &str, start: u32, frames: u32, available: u32, metadata: Value) -> Value {
    let reference = json!({"OTIO_SCHEMA":"ExternalReference.1","name":name,"target_url":url,
        "metadata":{},"available_range":range(0,available),"available_image_bounds":null});
    json!({"OTIO_SCHEMA":"Clip.2","name":name,"markers":[],"effects":[],"enabled":true,"metadata":metadata,
        "source_range":range(start,frames),"media_references":{"DEFAULT_MEDIA":reference},"active_media_reference_key":"DEFAULT_MEDIA"})
}
fn track(name: &str, kind: &str, items: Vec<Value>) -> Value {
    json!({"OTIO_SCHEMA":"Track.1","metadata":{},"source_range":null,"name":name,"kind":kind,
        "effects":[],"markers":[],"enabled":true,"children":items})
}
// Portable edits expose only the combined picture, sound and cut boundaries.
pub(super) fn portable(edit: &plan::Edit) -> Res<Vec<u8>> {
    const MEDIA: &str = "media/final.mp4";
    let duration = edit.frames();
    let (width, height) = edit.dimensions(false);
    let mut offset = 0;
    let video = edit
        .clips
        .iter()
        .enumerate()
        .map(|(i, cut)| {
            let item = clip(
                &format!("Cut {}", i + 1),
                MEDIA,
                offset,
                cut.len(),
                duration,
                json!({}),
            );
            offset += cut.len();
            item
        })
        .collect();
    let sound = clip("Sound", MEDIA, 0, duration, duration, json!({}));
    serde_json::to_vec(&json!({"OTIO_SCHEMA":"Timeline.1","name":"Delivery",
        "metadata":{"studio":{"width":width,"height":height}},"global_start_time":time(0),
        "tracks":{"OTIO_SCHEMA":"Stack.1","metadata":{},"name":"tracks","source_range":null,
        "effects":[],"markers":[],"enabled":true,"children":[track("Video","Video",video),track("Audio","Audio",vec![sound])]}})).map_err(msg)
}
fn escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
fn url(path: &Path) -> Res<String> {
    reqwest::Url::from_file_path(path)
        .map(|u| u.to_string())
        .map_err(|_| DENIED.into())
}
// The exchange directory lives two levels below the episode. Only the references
// change. The edit and source timing are shared with the local-path document.
fn relative(source: &Path, root: &Path) -> Res<String> {
    let suffix = source.strip_prefix(root).map_err(|_| DENIED)?;
    if suffix.as_os_str().is_empty()
        || suffix
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(DENIED.into());
    }
    let path = reqwest::Url::from_file_path(Path::new("/").join(suffix)).map_err(|_| DENIED)?;
    Ok(format!("../..{}", path.path()))
}
fn at(frames: u32) -> String {
    if frames == 0 {
        "0s".into()
    } else {
        format!("{frames}/24s")
    }
}

fn documents(plan: &Plan, out: &Path, dest: &Path, screen: Option<&Path>) -> Res<()> {
    let (w, h) = plan.edit.dimensions(false);
    let duration = plan.edit.frames();
    let end = at(duration);
    let audio = url(&dest.join(SOUND))?;
    let mut resources = format!(
        r#"<format id="f0" frameDuration="1/24s" width="{w}" height="{h}"/>
    <asset id="mix" name="편집음성" src="{}" start="0s" duration="{end}" hasVideo="0" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000">
      <metadata><md key="com.yeoreum.audio" value="stereo"/></metadata>
    </asset>
"#,
        escape(&audio)
    );
    let mut spine = String::new();
    let mut video = vec![];
    let mut offset = 0;
    for (i, c) in plan.edit.clips.iter().enumerate() {
        let s = &plan.sources[&c.take];
        let (label, path, begin, available, width, height, metadata) = match screen {
            Some(movie) => (
                format!("발행 화면 · {}번 컷", i + 1),
                movie,
                offset,
                duration,
                w,
                h,
                json!({}),
            ),
            None => (
                format!("{} · {}", s.label, s.take.code),
                s.take.path.as_path(),
                c.start,
                s.frames,
                s.width,
                s.height,
                json!({"studio":{
                    "take":s.take.id,"sha256":s.take.hash,"captions":plan.edit.cues.is_none().then_some(&c.captions),"script":c.script
                }}),
            ),
        };
        let name = escape(&label);
        let src = url(path)?;
        video.push(clip(&label, &src, begin, c.len(), available, metadata));
        writeln!(
            &mut resources,
            r#"    <format id="f{}" frameDuration="1/24s" width="{}" height="{}"/>
    <asset id="v{i}" name="{name}" src="{}" start="0s" duration="{}" hasVideo="1" format="f{}"/>"#,
            i + 1,
            width,
            height,
            escape(&src),
            at(available),
            i + 1
        )
        .map_err(msg)?;
        // Parent time starts at the in point. Only video is enabled on the
        // source, otherwise dialogue from the original would play twice.
        let start = at(begin);
        writeln!(&mut spine,r#"        <asset-clip ref="v{i}" name="{name}" offset="{}" start="{start}" duration="{}" srcEnable="video">"#,at(offset),at(c.len())).map_err(msg)?;
        if i == 0 {
            writeln!(&mut spine,r#"          <asset-clip ref="mix" name="편집음성" lane="-1" offset="{start}" start="0s" duration="{end}" srcEnable="audio"/>"#).map_err(msg)?;
        }
        spine.push_str("        </asset-clip>\n");
        offset += c.len();
    }
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.8">
  <resources>
    {resources}  </resources>
  <project name="{}">
    <sequence format="f0" duration="{end}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
      <spine>
{spine}      </spine>
    </sequence>
  </project>
</fcpxml>
"#,
        escape(&plan.title)
    );
    let sound = clip("편집음성", &audio, 0, duration, duration, json!({}));
    let mut otio = json!({"OTIO_SCHEMA":"Timeline.1","name":plan.title,"metadata":{"studio":{"width":w,"height":h}},
        "global_start_time":time(0),"tracks":{"OTIO_SCHEMA":"Stack.1","metadata":{},"name":"tracks","source_range":null,
        "effects":[],"markers":[],"enabled":true,"children":[track("영상","Video",video),track("편집음성","Audio",vec![sound])] }});
    if screen.is_none() {
        write_new(
            &out.join("편집.otio"),
            &serde_json::to_vec_pretty(&otio).map_err(msg)?,
        )?;
    }
    let tracks = &mut otio["tracks"]["children"];
    for (index, c) in plan.edit.clips.iter().enumerate() {
        let path = screen.unwrap_or(&plan.sources[&c.take].take.path);
        tracks[0]["children"][index]["media_references"]["DEFAULT_MEDIA"]["target_url"] =
            json!(relative(path, &plan.root)?);
    }
    tracks[1]["children"][0]["media_references"]["DEFAULT_MEDIA"]["target_url"] =
        json!(url(&Path::new("/").join(SOUND))?.trim_start_matches("file:///"));
    write_new(
        &out.join(if screen.is_some() {
            "발행화면.otio"
        } else {
            "이동용.otio"
        }),
        &serde_json::to_vec_pretty(&otio).map_err(msg)?,
    )?;
    write_new(
        &out.join(if screen.is_some() {
            "발행화면.fcpxml"
        } else {
            "편집.fcpxml"
        }),
        xml.as_bytes(),
    )
}

pub(super) fn write(
    plan: &Plan,
    out: &Path,
    dest: &Path,
    sheet: &Value,
    screen: Option<&Path>,
) -> Res<Value> {
    let (w, h) = plan.edit.dimensions(false);
    documents(plan, out, dest, None)?;
    if screen.is_some() {
        documents(plan, out, dest, screen)?;
    }
    let table = serde_json::to_vec_pretty(sheet).map_err(msg)?;
    write_new(&out.join("인계점검.json"), &table)?;
    if plan.edit.cues.is_some()
        || !plan.edit.overlays.is_empty()
        || plan
            .edit
            .clips
            .iter()
            .any(|c| !c.motion.is_empty() || c.fade_in + c.fade_out + c.audio_in + c.audio_out > 0)
    {
        write_new(&out.join("상세편집.json"),&serde_json::to_vec_pretty(&json!({"fps":24,"edit":plan.edit,"sources":plan.provenance(),"notice":"외부 편집본은 원본 컷과 혼합 음향입니다. 영상 효과와 겹침은 이 파일, 자막은 SRT를 참조하세요."})).map_err(msg)?)?;
    }
    Ok(
        json!({"portable":"이동용.otio","xml":"편집.fcpxml","sound":SOUND,"width":w,"height":h,"fps":24,
            "handoff":{"version":1,"screen":sheet["screen"],"hash":ws::sha(&table)}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relative_path_tracks_the_moved_episode() {
        let root = Path::new("/before/work");
        let name = "03_테이크/바다 #2 & 50%.mp4";
        let rel = relative(&root.join(name), root).unwrap();
        assert!(rel.starts_with("../../") && rel.contains("%23") && !rel.contains("before"));
        let base = reqwest::Url::parse("file:///after/new/edit/output/").unwrap();
        assert_eq!(
            base.join(&rel).unwrap().to_file_path().unwrap(),
            Path::new("/after/new").join(name)
        );
        assert!(relative(Path::new("/other/source.mp4"), root).is_err());
        assert!(relative(&root.join("../other/source.mp4"), root).is_err());
    }
    #[test]
    fn file_locations_and_xml_names_are_separate() {
        let name = "컷 #1 & <바다> '바람' \"봄\"";
        assert_eq!(
            escape(name),
            "컷 #1 &amp; &lt;바다&gt; &apos;바람&apos; &quot;봄&quot;"
        );
        let location = Path::new("/").join(name);
        let u = url(&location).unwrap();
        assert!(u.contains("%23") && !u.contains(' '));
        assert_eq!(
            reqwest::Url::parse(&u).unwrap().to_file_path().unwrap(),
            location
        );
    }
}
