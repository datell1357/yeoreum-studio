//! Receive a delivery into an empty, saved edit. Paths and edit data are
//! reconstructed locally, never accepted from the webview or the archive.
use super::*;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
mod cuts;

const MISSING: &str = "03_테이크 폴더에서 받은 인계 파일을 다시 선택하세요.";
const EMPTY: &str = "편집 중인 컷과 자막을 보호하려면 빈 회차에서 인계본을 여세요.";
const RECHECK: &str = "점검한 인계 파일이나 회차가 달라졌습니다. 다시 열어 확인하세요.";
const LIMIT: u64 = (512 + 8 + 3 * 4 + 1) << 20;

fn valid(name: &str) -> bool {
    knowledge::valid_part(name) && name.to_ascii_lowercase().ends_with(".otioz")
}

pub(super) fn list(db: &Connection, w: &Workspace, project: &str) -> Res<Value> {
    let root = w.locate(db, Some(project))?;
    let dir = resolve(&root, ws::SLOTS[2])?;
    let mut names = Vec::new();
    for entry in fs::read_dir(&dir).map_err(msg)? {
        let entry = entry.map_err(msg)?;
        let Some(raw) = entry.file_name().to_str().map(knowledge::nfc) else {
            continue;
        };
        if valid(&raw)
            && entry.file_type().is_ok_and(|t| t.is_file())
            && entry
                .metadata()
                .is_ok_and(|m| knowledge::regular_original(&m))
        {
            names.push(raw);
        }
    }
    names.sort();
    Ok(json!(names))
}

fn document(db: &Connection, project: &str, rev: i64) -> Res<Value> {
    let mut doc = storage::doc(db, project, DOC)?;
    if rev < 1 || doc["rev"] != rev || !doc["value"].is_object() {
        return Err(CHANGED.into());
    }
    let value = &doc["value"]["timeline"];
    if !value.is_null() {
        let edit: plan::Edit = serde_json::from_value(value.clone()).map_err(|_| INVALID)?;
        if !edit.clips.is_empty()
            || !edit.overlays.is_empty()
            || edit.cues.is_some_and(|c| !c.is_empty())
        {
            return Err(EMPTY.into());
        }
    }
    Ok(doc["value"].take())
}

fn open(path: &Path) -> Res<fs::File> {
    let f = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| MISSING)?;
    let meta = f.metadata().map_err(msg)?;
    if !knowledge::regular_original(&meta) || !(1..=LIMIT).contains(&meta.len()) {
        return Err("인계 파일의 크기와 위치를 확인하세요. 영상은 512MiB까지 지원합니다.".into());
    }
    Ok(f)
}

struct Receipt {
    input: PathBuf,
    meta: fs::Metadata,
    archive: String,
    token: String,
    rev: i64,
}

impl Receipt {
    fn new(input: PathBuf, profile: &str, project: &str, rev: i64, ctx: &render::Job) -> Res<Self> {
        let mut f = open(&input)?;
        let meta = f.metadata().map_err(msg)?;
        let archive = stream_hash(&mut Read::by_ref(&mut f).take(meta.len()), &|| ctx.check())?;
        let key = json!([
            "receive/v1",
            profile,
            project,
            rev,
            input,
            archive,
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec()
        ]);
        let token = ws::sha(key.to_string().as_bytes());
        let receipt = Self {
            input,
            meta,
            archive,
            token,
            rev,
        };
        receipt.check()?;
        Ok(receipt)
    }
    fn check(&self) -> Res<()> {
        let after = open(&self.input)?.metadata().map_err(msg)?;
        let before = &self.meta;
        if before.dev() != after.dev()
            || before.ino() != after.ino()
            || before.len() != after.len()
            || before.ctime() != after.ctime()
            || before.ctime_nsec() != after.ctime_nsec()
        {
            return Err(RECHECK.into());
        }
        Ok(())
    }
}

impl Backend {
    pub(super) fn receive(
        &self,
        app: &AppHandle,
        owner: &str,
        profile: &str,
        project: &str,
        request: Request,
    ) -> Res<Value> {
        let (name, rev, approval) = match request {
            Request::InspectReceived { name, rev } => (name, rev, None),
            Request::ReceiveEdit {
                name,
                rev,
                token,
                approved: true,
            } if digest(&token) => (name, rev, Some(token)),
            _ => return Err("인계본과 전체 사용 구간을 직접 확인하세요.".into()),
        };
        if !valid(&name) {
            return Err(MISSING.into());
        }
        let _guard = self
            .producer
            .try_lock()
            .map_err(|_| "다른 영상 작업이 끝나면 다시 시도하세요.")?;
        let turn = self.turns.start(&format!("{owner}/edit"))?;
        let p = Some(profile);
        let dir = self.production_scope(p, project, |db, w| {
            document(db, project, rev)?;
            let root = w.locate(db, Some(project))?;
            knowledge::root_dir(&resolve(&root, ws::SLOTS[2])?)
        })?;
        let input = resolve(&dir, &name)?;
        let temp = tempfile::Builder::new()
            .prefix(".receive-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(&dir)
            .map_err(|_| "인계본을 점검할 저장 공간을 확인하세요.")?;
        let ctx = render::Job {
            app,
            dir: temp.path(),
            stop: &turn.cancelled,
        };
        let receipt = Receipt::new(input, profile, project, rev, &ctx)?;
        if approval.as_ref().is_some_and(|s| s != &receipt.token) {
            return Err(RECHECK.into());
        }
        let movie = ctx.dir.join("final.mp4");
        let file = portable_archive::read_received(&receipt.input, &movie, &|| ctx.check())?;
        let source = uid();
        let edit = cuts::parse(&file.otio, &file.captions, &source)?;
        let (width, height) = edit.dimensions(false);
        let frames = edit.frames();
        let languages: Vec<_> = file
            .captions
            .iter()
            .map(|(lang, _)| {
                let count = edit
                    .cues
                    .iter()
                    .flatten()
                    .filter(|c| c.lang == *lang)
                    .count();
                json!({"lang":lang,"count":count})
            })
            .collect();
        let filename = format!("인계영상_{:03}_{}.mp4", rev.saturating_add(1), &source[..6]);
        let rel = format!("{}/{filename}", ws::SLOTS[2]);
        let check_scope = |db: &Connection, w: &Workspace| -> Res<Value> {
            let body = document(db, project, rev)?;
            let root = w.locate(db, Some(project))?;
            if knowledge::root_dir(&resolve(&root, ws::SLOTS[2])?)? != dir {
                return Err(RECHECK.into());
            }
            footage::unused(db, project, &rel, &file.movie_hash)?;
            receipt.check()?;
            ctx.check()?;
            Ok(body)
        };
        // Check the declared size before decoding. Full track counts are
        // measured only upon explicit confirmation, outside the database lock.
        render::inspect_tracks(&ctx, &edit, false, &movie, false)?;
        if approval.is_none() {
            let mut previews = Vec::new();
            let mut indices = vec![0, frames / 2, frames - 1];
            indices.dedup();
            for index in indices {
                ctx.check()?;
                let image = asset_watcher::preview_at(&movie, true, Some(index))?;
                previews.push(json!({"index":index,"image":image}));
            }
            self.production_scope(p, project, |db, w| check_scope(db, w))?;
            return Ok(
                json!({"bytes":receipt.meta.len(),"token":receipt.token,"width":width,"height":height,
                "frames":frames,"clips":edit.clips.len(),"languages":languages,"previews":previews}),
            );
        }
        render::inspect_tracks(&ctx, &edit, false, &movie, true)?;
        let dest = resolve(&dir, &filename)?;
        let data = json!({"name":filename,"hash":file.movie_hash,"frames":frames,"width":width,
            "height":height,"fps":24.0,"id":source,"project":project,"confirmed":now(),
            "start":0,"end":frames,"received":{"sha256":receipt.archive,"clips":edit.clips.len(),"languages":languages}});
        let proof = ws::sha(data.to_string().as_bytes());
        self.production_scope(p, project, |db, w| {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(msg)?;
            let mut body = check_scope(&tx, w)?;
            body["timeline"] = serde_json::to_value(&edit).map_err(msg)?;
            plan::validate_body(&body)?;
            let record = json!({"data":data,"proof":proof});
            storage::cas(&tx, project, &format!("camera/{source}"), &record, 0)?;
            let scope = json!({
                "start":0, "end":frames, "source":file.movie_hash, "received":data["received"]
            });
            storage::audit(
                &tx, project, "timeline_edited", &source, "인계 영상 전체 구간 확인", &scope, Some(&proof),
            )?;
            let next = storage::cas(&tx, project, DOC, &body, receipt.rev)?;
            let delivery = storage::doc(&tx, project, OUTPUT)?["rev"].as_i64().ok_or(CHANGED)?;
            if delivery > 0 {
                storage::cas(&tx, project, OUTPUT, &json!({}), delivery)?;
            }
            ctx.check()?;
            publish(&movie, &dest)?;
            let result = (|| -> Res<()> {
                let plan = Plan::build(&tx, w, project, &body["timeline"], true)?;
                plan.gate(&tx, w, project, &[])?;
                let event = json!({
                    "rev":next,"clips":edit.clips.len(),"received":data["received"],"source":source
                });
                storage::audit(
                    &tx, project, "timeline_edited", project, "받은 인계본으로 편집 시작", &event, Some(&plan.stamp),
                )?;
                receipt.check()?;
                ctx.check()?;
                tx.commit().map_err(msg)
            })();
            if let Err(e) = result {
                // Only roll back the file this request installed.
                let warning = "편집을 저장하지 못했습니다. 03_테이크의 새 영상을 확인하세요.";
                if file_hash(&dest).as_ref() != Ok(&file.movie_hash) {
                    return Err(warning.into());
                }
                publish(&dest, &movie).map_err(|_| warning)?;
                return Err(e);
            }
            schedule::automatic(db, w, project);
            let failed = w.profile.backup_dir.is_some() && schedule::failed(db, project).unwrap_or(true);
            Ok(json!({"rev":next,"timeline":body["timeline"],"source":source,"backupFailed":failed}))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn request_binds_only_reviewed_values() {
        let mut req =
            json!({"kind":"receive_edit","name":"예시.otioz","rev":1,"token":"x","approved":true});
        assert!(serde_json::from_value::<Request>(req.clone()).is_ok());
        req["timeline"] = json!({});
        assert!(serde_json::from_value::<Request>(req).is_err());
        for name in [
            "../a.otioz",
            "/a.otioz",
            "a.zip",
            "a.otioz.mp4",
            ".h.otioz",
            "sub/a.otioz",
        ] {
            assert!(!valid(name));
        }
        assert!(valid("받은 영상.OTIOZ"));
    }
}
