//! A link only changes where we look. The original camera record remains the approval.
use super::*;
use sha2::{Digest, Sha256};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    id: String,
    proof: String,
    link_rev: i64,
    rev: i64,
    name: String,
    approved: bool,
}

pub(super) fn location(
    db: &Connection,
    project: &str,
    id: &str,
    proof: &str,
    original: &str,
) -> Res<(String, i64)> {
    let key = format!("camera-link/{id}");
    let doc = storage::doc(db, project, &key)?;
    let rev = doc["rev"].as_i64().ok_or(CHANGED)?;
    let receipt: Option<String> = db
        .query_row(
            "SELECT artifact_sha256 FROM audit_events
             WHERE project_id=? AND target_id=? AND event_type='timeline_edited'
             ORDER BY id DESC LIMIT 1",
            params![project, key],
            |r| r.get(0),
        )
        .optional()
        .map_err(msg)?;
    if rev == 0 && receipt.is_none() {
        return Ok((original.into(), 0));
    }
    let link = &doc["value"];
    if rev < 1
        || link["proof"] != proof
        || link["linkRev"] != rev
        || receipt != Some(ws::sha(link.to_string().as_bytes()))
    {
        return Err(CHANGED.into());
    }
    Ok((string(&link["name"])?.into(), rev))
}

// Keep the descriptor open through commit. Never follow a replaced parent directory.
struct Candidate {
    path: PathBuf,
    file: fs::File,
    before: fs::Metadata,
    hash: String,
}

impl Candidate {
    fn open(path: PathBuf, hash: String) -> Res<Self> {
        let file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
            .open(&path)
            .map_err(|_| "선택한 파일을 열 수 없습니다. 목록을 다시 확인하세요.")?;
        let before = file.metadata().map_err(msg)?;
        if !knowledge::regular_original(&before) || before.len() > 512 << 20 {
            return Err(DENIED.into());
        }
        Ok(Self {
            path,
            file,
            before,
            hash,
        })
    }

    fn verify(&mut self) -> Res<()> {
        let mut digest = Sha256::new();
        let mut reader = (&mut self.file).take(self.before.len());
        let mut buf = vec![0; 128 * 1024];
        while reader.limit() > 0 {
            let n = reader.read(&mut buf).map_err(msg)?;
            if n == 0 {
                return Err(CHANGED.into());
            }
            digest.update(&buf[..n]);
        }
        if ws::hex(&digest.finalize()) != self.hash {
            return Err("등록한 촬영 원본과 내용이 다릅니다. 같은 파일을 선택하세요.".into());
        }
        Ok(())
    }

    fn unchanged(&self) -> Res<()> {
        let current = fs::symlink_metadata(&self.path).map_err(|_| CHANGED)?;
        let identity = |m: &fs::Metadata| {
            (
                m.dev(),
                m.ino(),
                m.len(),
                m.ctime(),
                m.ctime_nsec(),
                m.mtime(),
                m.mtime_nsec(),
            )
        };
        if !knowledge::regular_original(&current) || identity(&current) != identity(&self.before) {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}

impl Selection {
    fn check(&self, db: &Connection, w: &Workspace, project: &str) -> Res<(plan::Source, PathBuf)> {
        if !self.approved {
            return Err("다시 연결할 파일을 직접 선택하세요.".into());
        }
        if storage::doc(db, project, DOC)?["rev"] != self.rev {
            return Err("저장한 편집판이 바뀌었습니다. 작품을 다시 열고 확인하세요.".into());
        }
        let (source, link_rev) = footage::missing(db, w, project, &self.id)?;
        if self.proof != source.proof || self.link_rev != link_rev {
            return Err("촬영 원본 기록이 바뀌었습니다. 확정 영상 목록을 새로고침하세요.".into());
        }
        let (rel, path) = footage::path(db, w, project, &self.name)?;
        footage::unused(db, project, &rel, &source.take.hash)?;
        Ok((source, path))
    }

    fn commit(
        &self,
        db: &mut Connection,
        w: &Workspace,
        project: &str,
        candidate: &Candidate,
    ) -> Res<Value> {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(msg)?;
        let (source, path) = self.check(&tx, w, project)?;
        if path != candidate.path || source.take.hash != candidate.hash {
            return Err(CHANGED.into());
        }
        let key = format!("camera-link/{}", self.id);
        let link = json!({
            "name":self.name, "previous":source.label, "proof":self.proof,
            "linkRev":self.link_rev.checked_add(1).ok_or(CHANGED)?, "rev":self.rev
        });
        let rev = storage::cas(&tx, project, &key, &link, self.link_rev)?;
        storage::audit(
            &tx,
            project,
            "timeline_edited",
            &key,
            "촬영 원본 재연결",
            &link,
            Some(&ws::sha(link.to_string().as_bytes())),
        )?;
        if footage::path(&tx, w, project, &self.name)?.1 != path
            || !matches!(fs::symlink_metadata(&source.take.path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
        {
            return Err(CHANGED.into());
        }
        candidate.unchanged()?;
        tx.commit().map_err(msg)?;
        Ok(json!({"id":self.id, "name":self.name, "linkRev":rev}))
    }

    pub(super) fn run(&self, backend: &Backend, profile: &str, project: &str) -> Res<Value> {
        let _guard = backend
            .producer
            .try_lock()
            .map_err(|_| "다른 작업이 끝난 뒤 다시 연결하세요.")?;
        let mut candidate = backend.production_scope(Some(profile), project, |db, w| {
            let (source, path) = self.check(db, w, project)?;
            Candidate::open(path, source.take.hash)
        })?;
        // Hash only the selected file, outside both the session lock and the write transaction.
        candidate.verify()?;
        backend.production_scope(Some(profile), project, |db, w| {
            self.commit(db, w, project, &candidate)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    const ORIGINAL: &str = "촬영.mp4";
    const MOVED: &str = "이동한 촬영.MP4";
    const BYTES: &[u8] = b"confirmed camera bytes";

    struct Fixture {
        backend: Backend,
        profile: String,
        project: String,
        dir: PathBuf,
        id: String,
        proof: String,
        tmp: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let tmp = tempfile::Builder::new()
                .prefix("studio-relink-")
                .tempdir_in(env!("OUT_DIR"))
                .unwrap();
            let backend = Backend::new(tmp.path().join("studio.sqlite")).unwrap();
            let mut session = backend.lock().unwrap();
            let db = &session.db;
            let mut p = ws::blank(db, tmp.path(), "재연결").unwrap();
            ws::store(db, &p).unwrap();
            let (project, _) = ws::create_project(
                db,
                &p,
                &ws::NewWork {
                    title: "촬영 시험".into(),
                    area: String::new(),
                    series: false,
                    parent: None,
                    summary: String::new(),
                },
            )
            .unwrap();
            p.prefs.project = Some(project.clone());
            let profile = p.id.clone();
            let w = Workspace::index(db, p).unwrap();
            let dir = w.locate(db, Some(&project)).unwrap().join(ws::SLOTS[2]);
            // Seed the existing registration format, with no link document.
            let id = uid();
            let hash = ws::sha(BYTES);
            let data = json!({"id":id,"project":project,"name":ORIGINAL,"hash":hash,
                "frames":144,"width":640,"height":480,"fps":24.0,"start":5,"end":125,"confirmed":now()});
            let proof = ws::sha(data.to_string().as_bytes());
            storage::cas(
                db,
                &project,
                &format!("camera/{id}"),
                &json!({"data":data,"proof":proof}),
                0,
            )
            .unwrap();
            storage::audit(
                db,
                &project,
                "timeline_edited",
                &id,
                "촬영 원본 구간 확인",
                &json!({"start":5,"end":125,"source":hash}),
                Some(&proof),
            )
            .unwrap();
            let edit = json!({"aspect":"16:9","size":480,"burn":true,
                "clips":[{"take":id,"start":10,"end":120,"script":"대사","volume":80,
                    "captions":["","",""],"level":90,"sound":null,"patches":[],"fadeIn":5,"audioOut":10}],
                "cues":[{"lang":"ko","start":1,"end":12,"text":"대사"}],
                "overlays":[{"take":id,"at":2,"start":5,"end":10,"x":0,"y":0,"scale":90,"opacity":75}]});
            storage::cas(db, &project, DOC, &json!({"timeline":edit}), 0).unwrap();
            fs::write(dir.join(MOVED), BYTES).unwrap();
            session.workspace = Some(w);
            drop(session);
            Self {
                backend,
                profile,
                project,
                dir,
                id,
                proof,
                tmp,
            }
        }

        fn with<T>(&self, f: impl FnOnce(&mut Connection, &Workspace) -> T) -> T {
            let mut session = self.backend.lock().unwrap();
            let (db, w) = session.active(Some(&self.profile)).unwrap();
            f(db, w)
        }

        fn doc(&self, key: &str) -> Value {
            self.with(|db, _| storage::doc(db, &self.project, key).unwrap())
        }

        fn catalog(&self) -> Value {
            self.with(|db, w| plan::catalog(db, w, &self.project).unwrap())
        }

        fn pick(&self, name: &str) -> Selection {
            Selection {
                id: self.id.clone(),
                proof: self.proof.clone(),
                name: name.into(),
                rev: 1,
                link_rev: 0,
                approved: true,
            }
        }

        fn run(&self, pick: &Selection) -> Res<Value> {
            pick.run(&self.backend, &self.profile, &self.project)
        }

        fn verified(&self) -> Candidate {
            let mut file = Candidate::open(self.dir.join(MOVED), ws::sha(BYTES)).unwrap();
            file.verify().unwrap();
            file
        }
    }

    #[test]
    fn wrong_content_then_retry_preserves_approval_edit_and_restore_bounds() {
        let f = Fixture::new();
        let key = format!("camera/{}", f.id);
        let approval = f.doc(&key);
        let doc = f.doc(DOC);
        let catalog = f.catalog();
        let missing = &catalog["missing"][0];
        assert_eq!(catalog["invalid"], 1);
        assert_eq!(missing["name"], ORIGINAL);
        assert_eq!(missing["linkRev"], 0);
        assert_eq!(missing["proof"], f.proof);
        let mut wrong = BYTES.to_vec();
        wrong[0] ^= 1;
        fs::write(f.dir.join("wrong.mp4"), &wrong).unwrap();
        assert!(f.run(&f.pick("wrong.mp4")).unwrap_err().contains("내용"));
        assert_eq!(f.catalog(), catalog);
        assert_eq!(fs::read(f.dir.join("wrong.mp4")).unwrap(), wrong);

        let mut request = json!({"kind":"relink_footage", "id":missing["id"], "name":MOVED,
            "rev":doc["rev"],"proof":missing["proof"], "linkRev":missing["linkRev"], "approved":true});
        let Request::RelinkFootage(pick) = serde_json::from_value(request.clone()).unwrap() else {
            panic!()
        };
        request["hash"] = json!(ws::sha(b"other"));
        assert!(serde_json::from_value::<Request>(request).is_err());
        assert_eq!(
            f.run(&pick).unwrap(),
            json!({"id":f.id,"name":MOVED,"linkRev":1})
        );
        assert_eq!(f.doc(DOC), doc);
        assert_eq!(f.doc(&key), approval);
        assert_eq!(fs::read(f.dir.join(MOVED)).unwrap(), BYTES);
        assert!(!f.dir.join(ORIGINAL).exists());
        let now = f.catalog();
        assert_eq!(now["missing"], json!([]));
        assert_eq!(now["invalid"], 0);
        assert_eq!(now["list"][0]["label"], MOVED);
        f.with(|_, w| {
            let db = storage::open(&f.tmp.path().join("studio.sqlite")).unwrap();
            let plan = Plan::load(&db, w, &f.project, 1).unwrap();
            let s = &plan.sources[&f.id];
            assert_eq!(s.proof, f.proof);
            assert_eq!(s.take.report, approval["value"]["data"]);
            assert_eq!(s.take.path, f.dir.join(MOVED));
            assert_eq!((s.first, s.frames), (5, 125));
            let mut body = doc["value"].clone();
            check_restore(&db, w, &f.project, &body).unwrap();
            body["timeline"]["overlays"][0]["start"] = json!(4);
            assert!(check_restore(&db, w, &f.project, &body).is_err());
        });
    }

    #[test]
    fn rejects_unapproved_foreign_stale_and_live_targets() {
        let f = Fixture::new();
        let pick = f.pick(MOVED);
        assert!(pick.run(&f.backend, &uid(), &f.project).is_err());
        assert!(pick.run(&f.backend, &f.profile, &uid()).is_err());
        for bad in [
            Selection {
                approved: false,
                ..f.pick(MOVED)
            },
            Selection {
                proof: ws::sha(b"foreign"),
                ..f.pick(MOVED)
            },
            Selection {
                id: uid(),
                ..f.pick(MOVED)
            },
            Selection {
                rev: 0,
                ..f.pick(MOVED)
            },
            Selection {
                link_rev: 1,
                ..f.pick(MOVED)
            },
        ] {
            assert!(f.run(&bad).is_err());
        }
        fs::write(f.dir.join(ORIGINAL), BYTES).unwrap();
        assert!(f.run(&pick).is_err());
        assert_eq!(f.catalog()["list"][0]["label"], ORIGINAL);
        fs::write(f.dir.join(ORIGINAL), b"different").unwrap();
        assert!(f.run(&pick).is_err());
        assert_eq!(f.catalog()["missing"], json!([]));
        assert_eq!(f.doc(&format!("camera-link/{}", f.id))["rev"], 0);
    }

    #[test]
    fn same_file_different_approvals_only_relinks_the_selected_id() {
        let f = Fixture::new();
        let other = uid();
        let key = format!("camera/{other}");
        let mut data = f.doc(&format!("camera/{}", f.id))["value"]["data"].clone();
        data["id"] = json!(other);
        data["start"] = json!(30);
        let proof = ws::sha(data.to_string().as_bytes());
        f.with(|db, _| {
            storage::cas(db, &f.project, &key, &json!({"data":data,"proof":proof}), 0).unwrap();
            storage::audit(
                db,
                &f.project,
                "timeline_edited",
                &other,
                "촬영 원본 구간 확인",
                &json!({"start":30,"end":125,"source":data["hash"]}),
                Some(&proof),
            )
            .unwrap();
        });
        assert_eq!(f.catalog()["missing"].as_array().unwrap().len(), 2);
        f.run(&f.pick(MOVED)).unwrap();
        let catalog = f.catalog();
        assert_eq!(catalog["list"][0]["id"], f.id);
        assert_eq!(catalog["invalid"], 1);
        assert_eq!(catalog["missing"][0]["id"], other);
        assert_eq!(catalog["missing"][0]["first"], 30);
        assert_eq!(f.doc(&key)["rev"], 1);

        // Editing the data and recomputing its digest cannot confer a wider approval.
        data["start"] = json!(0);
        let forged = ws::sha(data.to_string().as_bytes());
        f.with(|db, _| {
            storage::cas(
                db,
                &f.project,
                &key,
                &json!({"data":data,"proof":forged}),
                1,
            )
            .unwrap()
        });
        assert_eq!(f.catalog()["missing"], json!([]));
        assert!(f
            .run(&Selection {
                id: other,
                proof: forged,
                ..f.pick(MOVED)
            })
            .is_err());
    }

    #[test]
    fn refuses_links_traversal_and_non_files_including_a_dangling_original() {
        let f = Fixture::new();
        let outside = f.dir.parent().unwrap().join("outside.mp4");
        fs::write(&outside, BYTES).unwrap();
        symlink(&outside, f.dir.join("link.mp4")).unwrap();
        fs::hard_link(&outside, f.dir.join("hard.mp4")).unwrap();
        fs::create_dir(f.dir.join("dir.mp4")).unwrap();
        for name in [
            "../outside.mp4",
            outside.to_str().unwrap(),
            "hard.mp4",
            "link.mp4",
            "dir.mp4",
            "absent.mp4",
            "sub/file.mp4",
            "sub\\file.mp4",
        ] {
            assert!(f.run(&f.pick(name)).is_err());
        }
        symlink("absent.mp4", f.dir.join(ORIGINAL)).unwrap();
        assert!(f.run(&f.pick(MOVED)).is_err());
        assert_eq!(f.catalog()["missing"], json!([]));
        assert_eq!(fs::read(outside).unwrap(), BYTES);
    }

    #[test]
    fn rejects_a_racing_save_original_reappearance_and_candidate_replacement() {
        let f = Fixture::new();
        let candidate = f.verified();
        let pick = f.pick(MOVED);
        let commit = || f.with(|db, w| pick.commit(db, w, &f.project, &candidate));
        fs::write(f.dir.join(ORIGINAL), BYTES).unwrap();
        assert!(commit().is_err());
        fs::rename(f.dir.join(ORIGINAL), f.dir.join("returned.mp4")).unwrap();
        fs::rename(f.dir.join(MOVED), f.dir.join("previous.mp4")).unwrap();
        fs::write(f.dir.join(MOVED), BYTES).unwrap();
        assert!(commit().is_err());
        assert_eq!(f.catalog()["missing"][0]["linkRev"], 0);
        let fresh = f.verified();
        let saved = f.doc(DOC);
        f.with(|db, w| {
            storage::cas(db, &f.project, DOC, &saved["value"], 1).unwrap();
            assert!(pick.commit(db, w, &f.project, &fresh).is_err());
        });
        assert_eq!(f.doc(DOC)["rev"], 2);
        assert_eq!(f.catalog()["missing"][0]["linkRev"], 0);
        assert!(f.run(&Selection { rev: 2, ..pick }).is_ok());
    }

    #[test]
    fn rejects_a_linked_slot_even_if_it_points_to_the_verified_file() {
        let f = Fixture::new();
        let candidate = f.verified();
        let pick = f.pick(MOVED);
        let alternate = f.dir.with_file_name("alternate");
        fs::rename(&f.dir, &alternate).unwrap();
        symlink(&alternate, &f.dir).unwrap();
        assert!(f
            .with(|db, w| pick.commit(db, w, &f.project, &candidate))
            .is_err());
        assert!(f.run(&pick).is_err());
        assert_eq!(f.doc(&format!("camera-link/{}", f.id))["rev"], 0);
        assert_eq!(fs::read(alternate.join(MOVED)).unwrap(), BYTES);
    }

    #[test]
    fn second_move_needs_the_latest_link_and_never_accepts_an_unaudited_path() {
        let f = Fixture::new();
        f.run(&f.pick(MOVED)).unwrap();
        let next = "again.mp4";
        fs::rename(f.dir.join(MOVED), f.dir.join(next)).unwrap();
        assert_eq!(f.catalog()["missing"][0]["name"], MOVED);
        assert!(f.run(&f.pick(next)).is_err());
        let pick = Selection {
            link_rev: 1,
            ..f.pick(next)
        };
        assert_eq!(f.run(&pick).unwrap()["linkRev"], 2);
        let key = format!("camera-link/{}", f.id);
        let mut link = f.doc(&key)["value"].clone();
        link["linkRev"] = json!(3);
        link["name"] = json!(ORIGINAL);
        f.with(|db, _| storage::cas(db, &f.project, &key, &link, 2).unwrap());
        let catalog = f.catalog();
        assert_eq!(catalog["invalid"], 1);
        assert_eq!(catalog["missing"], json!([]));
        assert!(f
            .run(&Selection {
                link_rev: 3,
                ..pick
            })
            .is_err());
    }
}
