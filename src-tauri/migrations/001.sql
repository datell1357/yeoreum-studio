CREATE TABLE profiles(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, config_json TEXT NOT NULL CHECK(json_valid(config_json)),
 is_active INTEGER NOT NULL CHECK(is_active IN (0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX one_active_profile ON profiles(is_active) WHERE is_active=1;
CREATE TABLE projects(
 id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id), title TEXT NOT NULL, genre TEXT NOT NULL,
 series_group TEXT, episode_code TEXT, work_dir TEXT NOT NULL UNIQUE, status_md_hash TEXT NOT NULL,
 cover_thumbs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(cover_thumbs_json)),
 one_line_summary TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX project_list ON projects(profile_id,updated_at DESC);
CREATE TABLE docs(
 project_id TEXT NOT NULL REFERENCES projects(id), k TEXT NOT NULL CHECK(length(k) BETWEEN 1 AND 200),
 v TEXT NOT NULL CHECK(length(CAST(v AS BLOB))<=33554432 AND json_valid(v)),
 rev INTEGER NOT NULL CHECK(rev>0), PRIMARY KEY(project_id,k)
) STRICT;
CREATE TABLE asset_index(
 id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id), rel_path TEXT NOT NULL,
 area TEXT NOT NULL, work_name TEXT NOT NULL, category TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('image','video','audio')),
 bytes INTEGER NOT NULL, sha1 TEXT, sha256 TEXT, width INTEGER, height INTEGER, duration_sec REAL,
 mtime_ms INTEGER NOT NULL, favorite INTEGER NOT NULL DEFAULT 0, missing INTEGER NOT NULL DEFAULT 0,
 UNIQUE(profile_id,rel_path)
) STRICT;
CREATE INDEX asset_work ON asset_index(profile_id,work_name,missing);
CREATE INDEX asset_digest ON asset_index(profile_id,sha256);
CREATE TABLE blocks(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), code TEXT NOT NULL, title TEXT NOT NULL,
 order_index INTEGER NOT NULL, target_duration_sec REAL, created_at INTEGER NOT NULL, UNIQUE(project_id,code)
) STRICT;
CREATE TABLE scenes(
 id TEXT PRIMARY KEY, block_id TEXT NOT NULL REFERENCES blocks(id), code TEXT NOT NULL, title TEXT NOT NULL,
 order_index INTEGER NOT NULL, location_asset_id TEXT REFERENCES asset_index(id), wide_anchor_asset_id TEXT REFERENCES asset_index(id),
 directing_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(directing_json)), previs_clip_path TEXT, previs_depth_path TEXT, UNIQUE(block_id,code)
) STRICT;
CREATE TABLE prompt_versions(
 id TEXT PRIMARY KEY, scene_id TEXT NOT NULL REFERENCES scenes(id), version_no INTEGER NOT NULL CHECK(version_no>0),
 parent_version_id TEXT REFERENCES prompt_versions(id), mode TEXT NOT NULL CHECK(mode IN ('blocks','raw')),
 blocks_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(blocks_json)), raw_text TEXT NOT NULL, target_model TEXT NOT NULL,
 target_platform TEXT NOT NULL, diff_from_parent_json TEXT CHECK(json_valid(diff_from_parent_json)),
 change_summary_line TEXT, ref_snapshot_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(ref_snapshot_json)),
 preflight_report_json TEXT NOT NULL CHECK(json_valid(preflight_report_json)), created_at INTEGER NOT NULL,
 UNIQUE(scene_id,version_no), UNIQUE(scene_id,id)
) STRICT;
CREATE TABLE takes(
 id TEXT PRIMARY KEY, scene_id TEXT NOT NULL REFERENCES scenes(id), prompt_version_id TEXT NOT NULL, take_code TEXT NOT NULL,
 lineage_kind TEXT NOT NULL CHECK(lineage_kind IN ('fresh_root','incremental_edit','upscale_promote')),
 parent_take_id TEXT REFERENCES takes(id), adapter_kind TEXT NOT NULL CHECK(adapter_kind IN ('local_comfyui','mcp_cli','web_bridge','manual_import')),
 media_kind TEXT NOT NULL CHECK(media_kind IN ('image','video','audio')), file_rel_path TEXT NOT NULL,
 file_sha256 TEXT NOT NULL, width INTEGER, height INTEGER, fps REAL, duration_sec REAL,
 resolution_tier TEXT NOT NULL CHECK(resolution_tier IN ('draft_480p','final_1080p','other')),
 qa_status TEXT NOT NULL DEFAULT 'pending' CHECK(qa_status IN ('pending','passed','needs_edit','rejected')),
 qa_scores_json TEXT CHECK(json_valid(qa_scores_json)),
 failure_category TEXT CHECK(failure_category IN ('censorship','copyright','duration','quota','network','other')), refund_note TEXT,
 is_locked INTEGER NOT NULL DEFAULT 0 CHECK(is_locked IN (0,1)), locked_sha256 TEXT, locked_at INTEGER,
 CHECK(is_locked=0 OR (locked_sha256 IS NOT NULL AND locked_sha256=file_sha256 AND length(locked_sha256)=64 AND locked_at IS NOT NULL)),
 FOREIGN KEY(scene_id,prompt_version_id) REFERENCES prompt_versions(scene_id,id), UNIQUE(scene_id,take_code)
) STRICT;
CREATE TRIGGER locked_take_update BEFORE UPDATE ON takes WHEN OLD.is_locked=1
 BEGIN SELECT RAISE(ABORT,'확정 테이크 변경 불가'); END;
CREATE TRIGGER locked_take_delete BEFORE DELETE ON takes WHEN OLD.is_locked=1
 BEGIN SELECT RAISE(ABORT,'확정 테이크 삭제 불가'); END;
CREATE TRIGGER locked_take_replace BEFORE INSERT ON takes WHEN EXISTS(
 SELECT 1 FROM takes WHERE is_locked=1 AND (id=NEW.id OR (scene_id=NEW.scene_id AND take_code=NEW.take_code)))
 BEGIN SELECT RAISE(ABORT,'확정 테이크 교체 불가'); END;
CREATE TABLE canvas_boards(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, layout_version INTEGER NOT NULL,
 graph_json TEXT NOT NULL CHECK(json_valid(graph_json)), layout_verified INTEGER NOT NULL DEFAULT 0 CHECK(layout_verified IN (0,1)),
 updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE audit_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), step_no INTEGER NOT NULL CHECK(step_no BETWEEN 1 AND 6),
 actor TEXT NOT NULL CHECK(actor IN ('human','agent_assisted','system_gate')), event_type TEXT NOT NULL,
 target_id TEXT NOT NULL, summary_ko TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 artifact_sha256 TEXT, created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX audit_list ON audit_events(project_id,id DESC);
CREATE TRIGGER audit_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT,'감사 이력 변경 불가'); END;
CREATE TRIGGER audit_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT,'감사 이력 삭제 불가'); END;
CREATE TRIGGER audit_replace BEFORE INSERT ON audit_events WHEN EXISTS(SELECT 1 FROM audit_events WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'감사 이력 대체 불가'); END;
CREATE TABLE calendar_events(
 id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id), project_id TEXT REFERENCES projects(id),
 title TEXT NOT NULL, channel TEXT NOT NULL, scheduled_at INTEGER NOT NULL, status TEXT NOT NULL, ics_uid TEXT, notes TEXT
) STRICT;
CREATE TABLE pending_feedback(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), source_take_id TEXT REFERENCES takes(id),
 kind TEXT NOT NULL CHECK(kind IN ('keep','ban','direction','rule_candidate')), summary_ko TEXT NOT NULL,
 target_files_json TEXT NOT NULL CHECK(json_valid(target_files_json)),
 approval_state TEXT NOT NULL CHECK(approval_state IN ('pending','approved','dismissed')), created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE backup_snapshots(
 id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id), snapshot_path TEXT NOT NULL, sha256 TEXT NOT NULL,
 created_at INTEGER NOT NULL, size_bytes INTEGER NOT NULL
) STRICT;
