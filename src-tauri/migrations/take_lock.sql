-- Compatible with 001. Only the three lock columns may change after a
-- matching, append-only human release receipt for this exact lock.
CREATE TRIGGER locked_take_contents BEFORE UPDATE OF
 id,scene_id,prompt_version_id,take_code,lineage_kind,parent_take_id,adapter_kind,
 media_kind,file_rel_path,file_sha256,width,height,fps,duration_sec,resolution_tier,
 qa_status,qa_scores_json,failure_category,refund_note ON takes WHEN OLD.is_locked=1
 BEGIN SELECT RAISE(ABORT,'확정 테이크 변경 불가'); END;
DROP TRIGGER locked_take_update;
CREATE TRIGGER locked_take_update BEFORE UPDATE ON takes WHEN OLD.is_locked=1 AND NOT (
 NEW.is_locked=0 AND NEW.locked_sha256 IS NULL AND NEW.locked_at IS NULL AND
 EXISTS (SELECT 1 FROM audit_events WHERE id=(SELECT max(id) FROM audit_events)
    AND target_id=OLD.id AND actor='human' AND event_type='take_locked'
    AND artifact_sha256=OLD.locked_sha256 AND json_extract(payload_json,'$.unlock')=1
    AND json_extract(payload_json,'$.at')=OLD.locked_at)
) BEGIN SELECT RAISE(ABORT,'직접 잠금 해제가 필요합니다.'); END;
