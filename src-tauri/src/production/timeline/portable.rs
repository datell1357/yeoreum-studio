//! A reviewed publication can be shared without its source paths, scripts or review history.
use super::*;

const REVIEW: &str = "발행본이나 선택한 자막을 다시 확인하세요.";
const LANGS: [&str; 3] = ["ko", "en", "ja"];

pub(super) fn inspect(db: &Connection, w: &Workspace, project: &str, rev: i64) -> Res<Value> {
    let plan = Plan::load(db, w, project, rev)?;
    plan.gate(db, w, project, &[])?;
    inspect_plan(db, project, rev, &plan)
}

// A stored ZIP entry has two headers, each containing the name. The final
// receipt uses the real file length, even if the writer needed ZIP64 fields.
fn entry(name: &str, size: u64) -> u64 {
    size + 76 + 2 * name.len() as u64
}

fn options(token: &str, otio: &[u8], files: &Value) -> Res<Vec<Value>> {
    let movie = files["최종.mp4"]["bytes"].as_u64().ok_or(TAMPER)?;
    let base = 22
        + entry("version.txt", 5)
        + entry("content.otio", otio.len() as u64)
        + entry("media/final.mp4", movie);
    let mut sets = vec![(Vec::new(), base)];
    for lang in LANGS {
        if let Some(row) = files.get(format!("자막.{lang}.srt")) {
            let extra = entry(
                &format!("captions/{lang}.srt"),
                row["bytes"].as_u64().ok_or(TAMPER)?,
            );
            for i in 0..sets.len() {
                let (mut selected, bytes) = sets[i].clone();
                selected.push(lang);
                sets.push((selected, bytes + extra));
            }
        }
    }
    let edit_hash = ws::sha(otio);
    Ok(sets
        .into_iter()
        .map(|(languages, bytes)| {
            let key = json!(["portable/v1", token, edit_hash, languages, bytes]);
            json!({"languages":languages,"bytes":bytes,"token":ws::sha(key.to_string().as_bytes())})
        })
        .collect())
}

fn inspect_plan(db: &Connection, project: &str, rev: i64, plan: &Plan) -> Res<Value> {
    let review = handoff::inspect_plan(db, project, rev, plan)?;
    let report = &review["report"];
    let choices = if let Some(token) = review["screenToken"].as_str() {
        let files = intact(&plan.root, &latest(db, project)?["final"])?;
        options(token, &exchange::portable(&plan.edit)?, &files)?
    } else {
        vec![]
    };
    Ok(
        json!({"rev":rev,"frames":report["frames"],"clips":report["clips"],
        "width":report["width"],"height":report["height"],
        "burned":plan.edit.burn && report["captions"] != 0,
        "final":review["final"],"unavailable":review["unavailable"],"options":choices}),
    )
}

pub(super) fn confirm(
    db: &Connection,
    project: &str,
    rev: i64,
    plan: &Plan,
    hash: Option<&str>,
) -> Res<Value> {
    let hash = hash.filter(|s| digest(s)).ok_or(REVIEW)?;
    let check = inspect_plan(db, project, rev, plan)?;
    let choice = check["options"]
        .as_array()
        .ok_or(REVIEW)?
        .iter()
        .find(|row| row["token"] == hash)
        .ok_or(REVIEW)?;
    Ok(json!({"version":1,"final":check["final"],"languages":choice["languages"]}))
}

pub(super) fn write(
    ctx: &render::Job,
    plan: &Plan,
    movie: &Path,
    target: &Path,
    sheet: &Value,
    receipt: &Value,
) -> Res<Value> {
    let files = intact(&plan.root, receipt)?;
    let dir = movie.parent().ok_or(DENIED)?;
    let mut captions = vec![];
    for selected in sheet["languages"].as_array().ok_or(REVIEW)? {
        let lang = string(selected)?;
        if !LANGS.contains(&lang) {
            return Err(DENIED.into());
        }
        let name = format!("자막.{lang}.srt");
        let bytes = read_blob(&resolve(dir, &name)?, 4 << 20)?;
        if files[&name]["sha256"] != ws::sha(&bytes) {
            return Err(TAMPER.into());
        }
        captions.push((lang, bytes));
    }
    let otio = exchange::portable(&plan.edit)?;
    portable_archive::write(
        ctx,
        target,
        movie,
        string(&sheet["final"]["hash"])?,
        &otio,
        &captions,
    )?;
    let mut bundle = sheet.clone();
    bundle["bytes"] = json!(knowledge::file(target)?.metadata().map_err(msg)?.len());
    Ok(json!({"bundle":bundle}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn choices_bind_publication_edit_and_only_present_languages() {
        let files = json!({"최종.mp4":{"bytes":1000},"자막.ko.srt":{"bytes":70},"자막.ja.srt":{"bytes":50}});
        let sets = options("first", b"otio", &files).unwrap();
        assert_eq!(sets.len(), 4);
        assert_eq!(sets[0]["languages"], json!([]));
        assert_eq!(sets[3]["languages"], json!(["ko", "ja"]));
        assert!(sets[1]["bytes"].as_u64() > sets[2]["bytes"].as_u64());
        let new_final = options("second", b"otio", &files).unwrap();
        let new_edit = options("first", b"else", &files).unwrap();
        for row in &sets {
            assert_eq!(
                sets.iter().filter(|s| s["token"] == row["token"]).count(),
                1
            );
            assert!(!new_final
                .iter()
                .chain(&new_edit)
                .any(|s| s["token"] == row["token"]));
        }
    }

    #[test]
    fn portable_uses_sequence_time_without_original_metadata() {
        let cut = |start, end| {
            json!({"take":"private-source","start":start,"end":end,"script":"private-line",
            "captions":["private-caption","",""],"volume":100,"level":100,"patches":[]})
        };
        let edit = serde_json::from_value(json!({"aspect":"9:16","size":480,"burn":true,
            "clips":[cut(21,29),cut(71,99)]}))
        .unwrap();
        let bytes = exchange::portable(&edit).unwrap();
        assert!(!std::str::from_utf8(&bytes).unwrap().contains("private-"));
        let doc: Value = serde_json::from_slice(&bytes).unwrap();
        let tracks = &doc["tracks"]["children"];
        assert_eq!(
            tracks[0]["children"][1]["source_range"]["start_time"]["value"],
            8
        );
        assert_eq!(
            tracks[1]["children"][0]["source_range"]["duration"]["value"],
            36
        );
    }
}
