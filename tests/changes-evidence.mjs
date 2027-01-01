// Phases 9–12, task A. Decode both audited publications independently of the app's comparison.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'

const qa = join(import.meta.dirname, '..', '_검수')
const restoreRun = /^P3-s12(picture|sound|captions)01$/
const legacyFrames = 164
const maxFrames = 512 // Short fixtures only. Bounds both the LCS table and the raw PCM pipe.
const longFrames = 43212 // 300 cuts plus one 12-frame insertion.
const fps = 24
const samples = 48000 / fps
const pcmBytes = samples * 2 * 2
const bits = { video: 1, audio: 2, ko: 4, en: 8, ja: 16 }
const alignedBits = { ...bits, added: 32, removed: 64 }
const languages = ['ko', 'en', 'ja']
const movie = '최종.mp4'
const list = '파일목록.json'
const subtitle = (lang) => '자막.' + lang + '.srt'
const allowed = [movie, ...languages.map(subtitle)]
const sha = (data) => createHash('sha256').update(data).digest('hex')
const digest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const utf8 = new TextDecoder('utf-8', { fatal: true })

function folder(path) {
  assert(lstatSync(path).isDirectory() && realpathSync(path).normalize() === path.normalize(), '격리 폴더 이탈 또는 링크')
  return path
}

function regular(path) {
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.nlink === 1, '일반 파일이 아니거나 다른 파일과 연결됨')
  return stat
}

function read(path) {
  regular(path)
  return readFileSync(path)
}

function traceAt(dir, aligned, record, scope) {
  const long = !record && aligned && existsSync(join(dir, 'editalignstretch.json'))
  const name = scope ? 'editrestoreverify.json' : record ? 'editrecord.json'
    : long ? 'editalignstretch.json' : aligned ? 'editalign.json' : 'editchanges.json'
  const trace = JSON.parse(utf8.decode(read(join(dir, name))))
  assert(trace.ok === true && trace.background !== false && !trace.errors?.length, '앱 검사 실패')
  const { frames, masks, spans, repeated } = trace
  if (record) {
    // Audit the reported lengths and values against the files, including malformed or missing arrays.
    assert(trace.background === true && Array.isArray(trace.errors), '앱 편집 기록 검사 실패')
    if (scope) assert(['rev', 'currentFrames', 'priorFrames'].every((k) => Object.hasOwn(trace, k)),
      '복원판 번호 또는 발행 길이 누락')
  } else if (aligned) {
    assert(trace.background === true && Array.isArray(trace.errors) &&
      Number.isSafeInteger(frames) && frames > 0 && (long ? frames === longFrames : frames <= 2 * maxFrames) &&
      Array.isArray(spans) && spans.length > 0 && spans.length <= frames && typeof repeated === 'boolean',
      '앱 원본 기준 대조 결과 오류')
  } else {
    assert(frames === legacyFrames, '앱 164프레임 판독 결과 오류')
  }
  if (!record) assert(Array.isArray(masks) && masks.length === frames && masks.every((m) =>
    Number.isInteger(m) && m >= 0 && (m <= 31 || (aligned && (m === 32 || m === 64)))), '앱 위치별 마스크 오류')
  for (const ref of [trace.current, trace.prior]) {
    assert(Number.isSafeInteger(ref?.id) && ref.id > 0 && digest(ref.hash), '발행 기록 번호 또는 지문 오류')
  }
  assert(trace.prior.id < trace.current.id, '기준판과 현재판의 발행 순서 오류')
  return trace
}

// A reissue may share both the revision and MP4 hash. Never select by latest revision or edit stamp.
function publications(dir, trace, aligned, record, scope) {
  const file = join(dir, 'studio.sqlite')
  regular(file)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) regular(file + suffix)
  }
  // Read pending WAL commits without creating or rewriting the shared index on the isolated copy.
  const wal = lstatSync(file + '-wal', { throwIfNoEntry: false })
  const mode = wal?.size ? 'readonly_shm=1' : 'immutable=1'
  const db = new DatabaseSync(pathToFileURL(file).href + '?mode=ro&' + mode, { readOnly: true })
  try {
    db.exec('BEGIN')
    const query = db.prepare(
      'SELECT a.project_id, p.work_dir, a.target_id, a.payload_json, a.actor FROM audit_events a ' +
      'JOIN projects p ON p.id=a.project_id WHERE a.id=? AND a.artifact_sha256=? ' +
      "AND a.event_type='timeline_exported' AND a.step_no=6"
    )
    function select({ id, hash }) {
      const row = query.get(id, hash)
      assert(row, '발행 기록 번호와 지문에 맞는 감사 기록 없음')
      const data = JSON.parse(row.payload_json)
      const { file, stamp, rev, manifest, timeline, frames } = data
      const long = record ? frames > maxFrames : trace.frames === longFrames
      assert(Number.isSafeInteger(frames) && frames > 0 &&
        (long ? frames === 43200 || frames === longFrames : frames <= maxFrames) &&
        (aligned || frames === legacyFrames), '시험 발행본 프레임 수 오류')
      assert(data.kind === 'final' && digest(stamp) &&
        Number.isSafeInteger(rev) && rev > 0 && row.target_id === file &&
        /^06_최종\/최종_v\d+_[a-f0-9-]+\/최종\.mp4$/.test(file) &&
        file.startsWith('06_최종/최종_v' + String(rev).padStart(3, '0') + '_'), '최종 발행 기록 오류')
      if (timeline != null) assert(sha(JSON.stringify(timeline)) === stamp, '저장된 편집 지문 불일치')
      const work = row.work_dir
      assert(work === resolve(work) && work.normalize().startsWith(dir.normalize() + '/'), '다른 작업실의 발행 기록')
      const event = { id, hash, rev, file, stamp, manifest, frames, timeline, project: row.project_id, work: folder(work) }
      if (record) {
        assert(row.actor === 'human', '발행 주체 불일치')
        event.audit = data
      }
      return event
    }
    const current = select(trace.current)
    const prior = select(trace.prior)
    assert(current.project === prior.project && current.file !== prior.file, '같은 회차의 서로 다른 발행본 필요')
    assert(prior.timeline != null || prior.stamp === current.stamp, '다른 편집판의 발행 당시 편집 내용 누락')
    if (record) {
      for (const event of [current, prior]) {
        const { origin } = event.audit
        if (origin === undefined) continue
        assert(integer(origin?.id, 1, event.id - 1) && origin.hash === event.hash, '재납품 원본 번호 또는 지문 불일치')
        const base = origin.id === prior.id ? prior : select(origin)
        assert(base.project === event.project && base.file !== event.file && base.rev === origin.rev &&
          base.hash === event.hash && base.stamp === event.stamp && base.frames === event.frames &&
          same(base.manifest, event.manifest), '재납품 원발행 기록 불일치')
      }
      verifyRecords(db, dir, current, prior)
      if (scope) verifyRestore(db, current, prior, scope, select)
    }
    return [current, prior]
  } finally {
    db.close()
  }
}

const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max

// Bind the pre-restore snapshot to the final export between the source and the restored edition.
function verifyRestore(db, current, prior, scope, select) {
  assert(prior.rev === 32 && current.rev === 34 && current.savedRev === current.rev &&
    prior.audit.timeline && current.audit.timeline && !current.audit.origin, '부분 복원 발행판 오류')
  const events = db.prepare(
    "SELECT id, payload_json FROM audit_events WHERE project_id=? AND step_no=6 AND actor='human' " +
    "AND event_type='timeline_edited' AND id>? AND id<? AND json_type(payload_json,'$.restore') IS NOT NULL"
  ).all(current.project, prior.id, current.id)
  assert(events.length === 1, '부분 복원 이력 누락 또는 중복')
  const { rev, restore } = JSON.parse(events[0].payload_json)
  assert(restore?.scope === scope && restore.id === prior.id && restore.hash === prior.hash &&
    restore.stamp === prior.stamp && restore.result === current.stamp &&
    (rev === undefined || rev === current.rev) && restore.beforeRev === current.rev - 1, '복원 대상·범위·결과 불일치')
  const row = db.prepare(
    "SELECT id, artifact_sha256 hash FROM audit_events WHERE project_id=? AND event_type='timeline_exported' " +
    "AND id>? AND id<? AND json_extract(payload_json,'$.kind')='final' ORDER BY id DESC LIMIT 1"
  ).get(current.project, prior.id, events[0].id)
  assert(row && digest(row.hash), '복원 직전 발행 기록 누락')
  const previous = select(row)
  const before = previous.timeline
  const source = prior.timeline
  assert(before && previous.rev === restore.beforeRev && previous.stamp === restore.beforeStamp &&
    same(before, restore.before) && sha(JSON.stringify(restore.before)) === restore.beforeStamp,
    '복원 직전 편집 원문 또는 지문 불일치')
  assert(same(before.clips.map((c) => [c.take, c.start, c.end]), prior.audit.takes) &&
    same(sourceFrames(previous), sourceFrames(prior)), '부분 복원 컷 구성 또는 속도 불일치')

  // Preserve omission as well as explicit empty, null and default values.
  const [globalKeys, clipKeys] = {
    picture: [['overlays'], ['motion', 'fadeIn', 'fadeOut']],
    sound: [[], ['script', 'patches', 'volume', 'sound', 'level', 'audioIn', 'audioOut']],
    captions: [['cues', 'burn'], ['captions']],
  }[scope]
  function copyFields(target, from, keys) {
    for (const key of keys) {
      if (Object.hasOwn(from, key)) target[key] = from[key]
      else delete target[key]
    }
  }
  const expected = structuredClone(before)
  copyFields(expected, source, globalKeys)
  expected.clips.forEach((clip, i) => copyFields(clip, source.clips[i], clipKeys))
  assert(!same(expected, before) && same(expected, current.timeline), '선택 항목 복원 또는 선택 밖 설정 보존 실패')
  current.restore = { id: events[0].id, scope, previous }
}

function verifiedBytes(root, rel, hash) {
  assert(digest(hash) && rel.split('/').every((part) => part && part !== '.' && part !== '..' &&
    !/[\\\0]/.test(part)), '원본 상대 경로 또는 지문 오류')
  const path = join(root, rel)
  folder(dirname(path))
  const bytes = read(path)
  assert(sha(bytes) === hash, '원본 또는 검수 자료 지문 불일치')
  return bytes
}

// Camera approvals and generated-take locks have separate evidence. Bind both to the episode.
function sourceRange(db, { project, work }, id) {
  const latest = (kind, target = id) => db.prepare(
    'SELECT id, payload_json, artifact_sha256 FROM audit_events WHERE project_id=? AND target_id=? ' +
    "AND actor='human' AND event_type=? ORDER BY id DESC LIMIT 1"
  ).get(project, target, kind)
  // Keep the original JSON number spelling (in particular the camera's floating-point fps).
  const camera = db.prepare("SELECT json_extract(v,'$.data') data, json_extract(v,'$.proof') proof " +
    'FROM docs WHERE project_id=? AND k=?').get(project, 'camera/' + id)
  if (camera) {
    const data = JSON.parse(camera.data)
    assert(data.id === id && data.project === project && sha(camera.data) === camera.proof &&
      latest('timeline_edited')?.artifact_sha256 === camera.proof &&
      integer(data.frames, 1, 14400) && integer(data.start, 0, data.frames - 1) &&
      integer(data.end, data.start + 1, data.frames), '촬영 원본 승인 범위 오류')
    const key = 'camera-link/' + id
    const link = db.prepare('SELECT v, rev FROM docs WHERE project_id=? AND k=?').get(project, key)
    const receipt = latest('timeline_edited', key)
    let name = data.name
    if (link || receipt) {
      const entry = JSON.parse(link?.v)
      assert(entry.proof === camera.proof && entry.linkRev === link.rev &&
        sha(link.v) === receipt?.artifact_sha256, '촬영 원본 재연결 기록 불일치')
      name = entry.name
    }
    assert(/^[^/]+\.mp4$/i.test(name), '촬영 원본 이름 오류')
    verifiedBytes(work, '03_테이크/' + name, data.hash)
    return { start: data.start, end: data.end, proof: camera.proof, name }
  }
  const take = db.prepare(
    'SELECT t.*, v.target_model, v.raw_text, v.preflight_report_json, d.v proof FROM takes t JOIN scenes s ON s.id=t.scene_id ' +
    'JOIN blocks b ON b.id=s.block_id JOIN prompt_versions v ON v.id=t.prompt_version_id AND v.scene_id=s.id ' +
    "JOIN docs d ON d.project_id=b.project_id AND d.k='proof/'||t.id WHERE b.project_id=? AND t.id=?"
  ).get(project, id)
  assert(take?.media_kind === 'video' && take.qa_status === 'passed' && take.is_locked === 1 &&
    take.locked_at != null && take.locked_sha256 === take.file_sha256 &&
    /^03_테이크\/[^/]+\.mp4$/i.test(take.file_rel_path.normalize()), '확정 테이크 또는 잠금 불일치')
  const { file_sha256: hash, prompt_version_id: version } = take
  verifiedBytes(work, take.file_rel_path, hash)
  const meta = JSON.parse(take.proof)
  const scores = JSON.parse(take.qa_scores_json)
  const review = latest('take_reviewed')
  const lock = latest('take_locked')
  assert(review && lock && lock.id > review.id && lock.artifact_sha256 === hash, '테이크 채택·잠금 기록 오류')
  const verdict = JSON.parse(review.payload_json)
  const frozen = JSON.parse(lock.payload_json)
  assert(frozen.unlock === false && frozen.at === take.locked_at && frozen.code === take.take_code &&
    verdict.status === 'passed' && same(verdict.scores, scores) && scores.proof === meta.proof &&
    meta.id === id && meta.version === version && meta.hash === hash && meta.fps === fps &&
    /^05_검수\/[^/]+$/.test(meta.folder.normalize()) && verdict.file.startsWith(meta.folder + '/') &&
    verdict.file.endsWith('.json'), '테이크 검수 근거 불일치')
  const body = JSON.parse(utf8.decode(verifiedBytes(work, verdict.file, review.artifact_sha256)))
  const proof = JSON.parse(utf8.decode(verifiedBytes(work, meta.folder + '/frames.json', meta.proof)))
  const { range } = scores
  const standalone = range?.choice === 'standalone'
  const common = Math.min(meta.left, meta.right)
  assert(body.take === id && body.digest === hash && body.version === version && same(body.frames, meta) &&
    body.review.proof === meta.proof && body.review.status === 'passed' && same(body.range, scores.range) &&
    proof.id === id && proof.source === hash && proof.version === version && proof.fps === fps &&
    integer(meta.right, 1, 14400) && [proof.a, proof.b, proof.s].every(Array.isArray) &&
    proof.a.length === meta.left && proof.b.length === meta.right && proof.s.length === meta.right,
    '검수 파일 또는 프레임 수 불일치')
  if (standalone) {
    assert(meta.left === 0 && meta.preview === null && proof.preview === null && meta.count === meta.right &&
      typeof range.id === 'string' && range.id.length > 0 &&
      same(scores, { ...body.review.scores, proof: meta.proof, at: body.at, range }), '단독 검수 판정 불일치')
    // Only a publication that never had a preview can authorize standalone review.
    const report = JSON.parse(take.preflight_report_json)
    const issued = db.prepare(
      "SELECT artifact_sha256 FROM audit_events WHERE project_id=? AND target_id=? AND event_type='prompt_versioned' " +
      'ORDER BY id DESC LIMIT 1'
    ).get(project, version)
    assert(issued && report.preview == null && /^02_프롬프트\/[^/]+\.json$/.test(report.file.normalize()),
      '프리비즈 없는 발행 기록 필요')
    const original = JSON.parse(utf8.decode(verifiedBytes(work, report.file, issued.artifact_sha256)))
    assert(original.id === version && original.scene === take.scene_id && original.draft?.id === take.scene_id &&
      original.raw === take.raw_text && same(original.receipt, report), '단독 검수 발행 원문 불일치')
  } else {
    assert(integer(meta.left, 1, 14400) && common === meta.count &&
      (!range || (common === meta.right ? range.choice === 'common' : ['include', 'exclude'].includes(range.choice))),
      '비교 검수 공통 구간 불일치')
  }
  const end = standalone || range?.choice === 'include' ? meta.right : common
  if (range) {
    assert(range.version === version && range.hash === hash && range.proof === meta.proof &&
      range.common === common && range.right === meta.right && range.end === end,
      '사용 가능 범위 불일치')
    if (end > common) {
      assert(range.last?.frame === end - 1 && range.last.hash === proof.b[end - 1], '끝 프레임 승인 불일치')
      verifiedBytes(work, meta.folder + '/b' + String(end - 1).padStart(5, '0') + '.png', range.last.hash)
    }
  }
  if (range || frozen.approval) {
    assert(same(frozen.approval, { review_id: review.id, digest: review.artifact_sha256, version, hash,
      proof: meta.proof, range: range ?? null, allowed_end: end }), '검수 범위와 잠금 기록 불일치')
  }
  const kling = /(?:^|[^a-z0-9])(?:kling|클링)(?:[\s_-]*(?:ai|video|v))*[\s_-]*4[._-]5(?:$|[^0-9])/i
  return { start: kling.test(take.target_model) ? 12 : 0, end, lock: lock.id, name: take.file_rel_path }
}

function verifyRecords(db, dir, current, prior) {
  const doc = db.prepare('SELECT v, rev FROM docs WHERE project_id=? AND k=?')
  const production = doc.get(current.project, 'production')
  const saved = JSON.parse(production.v).timeline
  const delivery = doc.get(current.project, 'delivery')
  const receipt = JSON.parse(delivery.v).final
  assert(saved && sha(JSON.stringify(saved)) === current.stamp && receipt &&
    ['file', 'hash', 'rev', 'stamp', 'frames', 'manifest'].every((k) => same(receipt[k], current[k])) &&
    same(receipt.origin, current.audit.origin), '현재 편집 또는 최종 영수증 불일치')
  current.savedRev = production.rev
  current.deliveryRev = delivery.rev
  current.receipt = receipt
  const sources = new Map()
  current.sources = sources
  const sounds = new Map()
  for (const event of [current, prior]) {
    // An older issue may have no snapshot, including the original of a later redelivery.
    if (event.timeline == null) {
      assert(event.stamp === current.stamp, '구형 편집 지문 불일치')
      event.timeline = saved
    }
    const { clips, cues, overlays = [], aspect, size, burn } = event.timeline
    assert(Array.isArray(clips) && integer(clips.length, 1, 512) && Array.isArray(overlays) && overlays.length <= 32 &&
      (cues == null || (Array.isArray(cues) && cues.length <= 4096 && cues.every((c) => languages.includes(c.lang)))) &&
      typeof burn === 'boolean' &&
      ['9:16', '16:9', '1:1'].includes(aspect) && [480, 720, 1080].includes(size) &&
      same(event.audit.takes, clips.map((c) => [c.take, c.start, c.end])) &&
      event.audit.overlayCount === overlays.length && event.audit.independentCues === (cues?.length ?? null),
      '발행 컷·겹침·자막 기록 불일치')
    const long = Math.round(size * 8 / 9) * 2
    event.size = { width: aspect === '16:9' ? long : size, height: aspect === '9:16' ? long : size }
    for (const { take, start, end } of [...clips, ...overlays]) {
      if (!sources.has(take)) sources.set(take, sourceRange(db, event, take))
      const range = sources.get(take)
      assert(integer(start, range.start, range.end - 1) && integer(end, start + 1, range.end), '사용 가능 범위 이탈')
    }
    for (const clip of clips) {
      for (const { sound } of [clip, ...clip.patches]) {
        if (!sound) continue
        const { rel, hash } = sound
        if (!sounds.has(rel)) {
          const asset = db.prepare(
            "SELECT json_extract(p.config_json,'$.assets_root') root, a.sha256 FROM profiles p " +
            'JOIN projects w ON p.id=w.profile_id JOIN asset_index a ON p.id=a.profile_id ' +
            "WHERE w.id=? AND a.rel_path=? AND a.kind='audio' AND a.missing=0"
          ).get(current.project, rel)
          assert(asset && asset.root === resolve(asset.root) && asset.root.normalize().startsWith(dir.normalize() + '/') &&
            /\.(wav|mp3|m4a|flac|aac|aiff|ogg)$/i.test(rel) && (asset.sha256 == null || asset.sha256 === hash),
            '작업실 음원 연결 오류')
          verifiedBytes(folder(asset.root), rel, hash)
          sounds.set(rel, hash)
        }
        assert(sounds.get(rel) === hash, '연결 음원 지문 불일치')
      }
    }
  }
  assert(same(current.size, prior.size) && receipt.width === current.size.width && receipt.height === current.size.height &&
    receipt.fps === fps && receipt.burn === saved.burn && receipt.count === saved.clips.length, '편집판 출력 규격 불일치')
}

// SRT times are rounded once from absolute frame boundaries. Reject off-grid times and overlaps.
function boundary(value, frames) {
  const match = /^(\d{2}):([0-5]\d):([0-5]\d),(\d{3})$/.exec(value)
  assert(match, 'SRT 시각 형식 오류')
  const [, h, m, s, ms] = match.map(Number)
  const time = ((h * 60 + m) * 60 + s) * 1000 + ms
  const frame = Math.round(time * fps / 1000)
  assert(frame <= frames && Math.round(frame * 1000 / fps) === time, 'SRT 프레임 경계 오류')
  return frame
}

function plannedCues({ clips, cues }, lang) {
  if (cues != null) return cues.filter((c) => c.lang === lang).sort((a, b) => a.start - b.start)
  const list = []
  let start = 0
  for (const clip of clips) {
    const end = start + clip.end - clip.start
    const text = clip.captions[languages.indexOf(lang)].trim()
    if (text) list.push({ start, end, text })
    start = end
  }
  return list
}

function captions(bytes, frames, path, planned) {
  const track = Array(frames).fill('')
  if (planned) assert(Boolean(bytes) === (planned.length > 0), '발행 편집과 자막 파일 유무 불일치')
  if (!bytes) return track
  const srt = utf8.decode(bytes).replaceAll('\r\n', '\n').replace(/\n+$/, '')
  const blocks = srt.split('\n\n')
  if (planned) assert(blocks.length === planned.length && bytes.equals(Buffer.from(srt.replaceAll('\n', '\r\n') +
    '\r\n\r\n')), '발행 자막 구간 수 또는 형식 불일치')
  // Cross-check the strict text reader with the external SubRip demuxer, including cue boundaries.
  let packets
  if (path) {
    const result = JSON.parse(media('ffprobe', [
      '-threads', '1', '-protocol_whitelist', 'file', '-f', 'srt', '-show_entries',
      'stream=codec_name,time_base:packet=pts,duration,data_hash', '-show_data_hash', 'sha256', '-of', 'json', path,
    ]))
    packets = result.packets
    assert(result.streams?.length === 1 && result.streams[0].codec_name === 'subrip' &&
      result.streams[0].time_base === '1/1000' && packets?.length === blocks.length, 'SRT 스트림 또는 구간 수 오류')
  }
  let previousEnd = 0
  for (const [i, block] of blocks.entries()) {
    const [number, timing, ...lines] = block.split('\n')
    const text = lines.join('\n')
    const span = timing?.split(' --> ')
    assert(number === String(i + 1) && span?.length === 2 && text.trim() && !/[\r\0]/.test(text), 'SRT 구간 형식 오류')
    const [start, end] = span.map((time) => boundary(time, frames))
    assert(start >= previousEnd && start < end, 'SRT 구간 겹침 또는 역순')
    if (planned) assert(planned[i].start === start && planned[i].end === end && planned[i].text === text,
      '편집과 SRT 시각 또는 문구 불일치 ' + i)
    if (packets) {
      const { pts, duration, data_hash } = packets[i]
      assert(pts === Math.round(start * 1000 / fps) && pts + duration === Math.round(end * 1000 / fps) &&
        data_hash === 'SHA256:' + sha(text), 'FFprobe와 SRT 시각 또는 문구 불일치 ' + i)
    }
    track.fill(text, start, end)
    previousEnd = end
  }
  return track
}

function inspect(event, probeSrt = false) {
  const dir = folder(join(event.work, dirname(event.file)))
  const raw = read(join(dir, list))
  assert(sha(raw) === event.manifest?.hash, '감사 기록과 파일목록 지문 불일치')
  const files = JSON.parse(utf8.decode(raw))
  const names = Object.keys(files)
  assert(names.length === event.manifest.count && names.every((name) => allowed.includes(name)) &&
    files[movie]?.sha256 === event.hash &&
    same(readdirSync(dir).map((name) => name.normalize()).sort(), [...names, list].sort()), '발행 파일 누락 또는 목록 오류')
  function checked(name) {
    const bytes = read(join(dir, name))
    assert(files[name].bytes === bytes.length && files[name].sha256 === sha(bytes), name + ' 크기 또는 지문 불일치')
    return bytes
  }
  checked(movie)
  if (event.receipt) assert(same([...event.receipt.captions].sort(), names.filter((n) => n !== movie).sort()),
    '현재 영수증과 자막 목록 불일치')
  const tracks = {}
  for (const lang of languages) {
    const name = subtitle(lang)
    tracks[lang] = captions(names.includes(name) ? checked(name) : null, event.frames, probeSrt && join(dir, name),
      event.audit && plannedCues(event.timeline, lang))
  }
  return { path: join(dir, movie), tracks, frames: event.frames }
}

// Use only external CLI tools. One process at a time, one thread, file input and pipe output.
function external(tool) {
  const root = dirname(qa).normalize() + '/'
  for (const dir of process.env.PATH.split(delimiter)) {
    const path = join(dir, tool)
    if (!isAbsolute(dir) || !existsSync(path)) continue
    const bin = realpathSync(path)
    if (!bin.normalize().startsWith(root) && !/\.app\//i.test(bin)) return bin
  }
  assert.fail('외부 ' + tool + ' 실행 파일 없음')
}

function media(tool, args) {
  const result = spawnSync(external(tool), ['-v', 'error', '-cpucount', '1', ...args], {
    env: { PATH: process.env.PATH, LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120000,
    maxBuffer: 8 * 1024 ** 2,
  })
  assert(!result.error && result.status === 0 && !result.stderr.length,
    tool + ' 판독 실패 ' + (result.error?.code ?? result.signal ?? result.status))
  return result.stdout
}

const input = ['-threads', '1', '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0']

function probe({ path, frames }) {
  const fields = 'codec_type,codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,' +
    'nb_frames,start_time,duration,sample_rate,channels'
  const { streams } = JSON.parse(media('ffprobe', [
    ...input, '-show_entries', 'stream=' + fields, '-of', 'json', path,
  ]))
  const video = streams.find((s) => s.codec_type === 'video')
  const audio = streams.find((s) => s.codec_type === 'audio')
  assert(streams.length === 2 && video?.codec_name === 'h264' && video.pix_fmt === 'yuv420p' &&
    video.avg_frame_rate === '24/1' && video.r_frame_rate === '24/1' && +video.nb_frames === frames &&
    +video.start_time === 0 && Math.abs(+video.duration - frames / fps) < 0.001, 'MP4 영상 규격 또는 길이 오류')
  assert(audio?.codec_name === 'aac' && audio.sample_rate === '48000' && audio.channels === 2 &&
    +audio.start_time === 0 && Math.abs(+audio.duration - frames / fps) < 0.023, 'MP4 음성 규격 또는 길이 오류')
  const { width, height } = video
  assert(width > 0 && height > 0 && width % 2 === 0 && height % 2 === 0, 'YUV420p 화면 크기 오류')
  return { width, height }
}

function decode({ path, tracks, frames }, { width, height }) {
  const run = (...args) => media('ffmpeg', [
    '-nostdin', '-xerror', '-filter_threads', '1', ...input, '-noautorotate', '-i', path, '-threads', '1', ...args, 'pipe:1',
  ])
  // Hash each complete raw Y, U and V frame in presentation order, without storing raw pictures.
  const lines = run('-map', '0:v:0', '-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-pix_fmt', 'yuv420p',
    '-f', 'framehash', '-hash', 'sha256').toString().trim().split(/\r?\n/)
  assert(lines.includes('#tb 0: 1/24'), '영상 시간 기준 오류')
  const video = lines.filter((line) => !line.startsWith('#')).map((line, i) => {
    const [stream, , pts, duration, size, hash] = line.trim().split(/\s*,\s*/)
    assert(stream === '0' && +pts === i && +duration === 1 && +size === width * height * 3 / 2 &&
      digest(hash), 'YUV 프레임 시각·크기·지문 오류 ' + i)
    return hash
  })
  assert(video.length === frames, '영상 프레임 수 불일치')
  if (frames > maxFrames) {
    // Avoid buffering hundreds of MiB. One complete stereo PCM block per 24 fps video frame.
    const pcm = run('-map', '0:a:0', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
      '-af', 'asetnsamples=n=2000:p=0', '-f', 'framehash', '-hash', 'sha256').toString().trim().split(/\r?\n/)
    assert(pcm.includes('#tb 0: 1/48000'), '장편 PCM 시간 기준 오류')
    const blocks = pcm.filter((line) => !line.startsWith('#'))
    assert(blocks.length === frames || blocks.length === frames + 1, '장편 PCM 표본 수 불일치')
    const audio = blocks.map((line, i) => {
      const [stream, , pts, duration, size, hash] = line.trim().split(/\s*,\s*/)
      assert(stream === '0' && +pts === i * samples && +size === +duration * 4 && digest(hash) &&
        (i < frames ? +duration === samples : +duration > 0 && +duration < 1024), '장편 PCM 시각·크기 오류 ' + i)
      return Buffer.from(hash, 'hex')
    })
    return { video, audio: audio.slice(0, frames), ...tracks }
  }
  const pcm = run('-map', '0:a:0', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', '-f', 's16le')
  const padding = pcm.length / 4 - frames * samples
  assert(Number.isInteger(padding) && padding >= 0 && padding < 1024, 'PCM 표본 부족 또는 패딩 초과')
  const audio = video.map((_, i) => pcm.subarray(i * pcmBytes, (i + 1) * pcmBytes))
  return { video, audio, ...tracks }
}

// Reuse is measured on the original footage, even for a cut with its own speed curve.
function sourceFrames({ timeline, frames, audit }) {
  assert(Array.isArray(timeline?.clips) && timeline.clips.length > 0, '발행 당시 컷 목록 누락')
  const keys = []
  const used = new Set()
  for (const { take, start, end, motion = [] } of timeline.clips) {
    assert(typeof take === 'string' && take.trim() && Number.isSafeInteger(start) && start >= 0 &&
      Number.isSafeInteger(end) && end > start && end - start <= frames - keys.length, '발행 컷 원본 또는 구간 오류')
    if (!audit) assert(Array.isArray(motion) && motion.every((key) => key.speed === 100), '변속 컷은 이 시험의 대상이 아님')
    const variable = end - start > 2 && motion.some((k) => k.speed !== motion[0].speed)
    const curve = variable && JSON.stringify([take, start, end, motion.map((k) => [k.at, k.speed])])
    for (let f = start; f < end; f++) {
      const source = take + ':' + f
      used.add(source)
      keys.push(variable ? curve + ':' + (f - start) : source)
    }
  }
  assert(keys.length === frames, '발행 컷 합계와 출력 길이 불일치')
  return { keys, reused: used.size !== frames }
}

// Independent suffix LCS for short inputs. Match immediately on equality and break skip ties
// prior-first, so a replacement always lists the removed frames before the added ones.
function alignment(current, prior) {
  const { keys: a, reused: left } = sourceFrames(current)
  const { keys: b, reused: right } = sourceFrames(prior)
  const repeated = left || right
  if (a.length > maxFrames || b.length > maxFrames) {
    // One known insertion. Prove that removing the extra range reproduces the whole reference,
    // reaching the upper bound of min(a.length, b.length), without allocating a quadratic table.
    assert(a.length === 43212 && b.length === 43200 && current.timeline.clips.length === 301 &&
      prior.timeline.clips.length === 300 && repeated, '장편 사본의 길이·컷 수 오류')
    const offset = a.findIndex((frame, i) => frame !== b[i])
    const added = a.length - b.length
    assert(offset === 21600 && b.every((frame, i) => frame === a[i < offset ? i : i + added]),
      '중간 삽입 구간을 제외한 장편 원본 순서 불일치')
    const positions = a.map((_, i) => ({ current: i, prior: i < offset ? i : i < offset + added ? null : i - added }))
    return { positions, paired: b.length, repeated }
  }
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const positions = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      positions.push({ current: i++, prior: j++ })
    } else if (i === a.length || (j < b.length && dp[i][j + 1] >= dp[i + 1][j])) {
      positions.push({ current: null, prior: j++ })
    } else {
      positions.push({ current: i++, prior: null })
    }
  }
  return { positions, paired: dp[0][0], repeated }
}

const placement = (k) => integer(k.x, -100, 100) && integer(k.y, -100, 100) &&
  integer(k.scale, 10, 300) && integer(k.opacity, 0, 100)
const neutral = [0, 0, 100, 0, 100]
const axes = ['x', 'y', 'scale', 'rotation', 'opacity']

function transform(keys, at) {
  if (!keys?.length) return neutral
  const i = keys.findIndex((k) => k.at >= at)
  const right = keys.at(i)
  if (i <= 0 || at === right.at) return axes.map((key) => right[key])
  const left = keys[i - 1]
  // Sum integer weights before dividing. Do not round the interpolated settings to display units.
  return axes.map((key) => (left[key] * (right.at - at) + right[key] * (at - left.at)) / (right.at - left.at))
}

function fade(at, length, incoming = 0, outgoing = 0) {
  if (at < incoming) return ['in', incoming, at]
  if (length - at <= outgoing) return ['out', outgoing, length - at]
  return null
}

// Index the two real output clocks separately. A split by itself never becomes a reason.
function settingsAt({ timeline, frames }, tracks) {
  const cuts = Array(frames)
  const layers = Array(frames)
  let start = 0
  for (const clip of timeline.clips) {
    const { motion = [], fadeIn = 0, fadeOut = 0, audioIn = 0, audioOut = 0 } = clip
    const length = clip.end - clip.start
    assert(Array.isArray(motion) && motion.length <= 32 && motion.every((k, i) =>
      integer(k.at, i ? motion[i - 1].at + 1 : 0, length - 1) && placement(k) &&
      integer(k.rotation, -360, 360) && integer(k.speed, 25, 400)), '화면 키프레임 오류')
    assert([fadeIn, fadeOut, audioIn, audioOut].every((n) => integer(n, 0, length)) &&
      fadeIn + fadeOut <= length && audioIn + audioOut <= length, '페이드 구간 오류')
    assert(integer(clip.volume, 0, 150) && integer(clip.level, 0, 150) && clip.patches.length <= 16 &&
      clip.patches.every((p, i) => integer(p.start, i ? clip.patches[i - 1].end : clip.start, clip.end - 1) &&
        integer(p.end, p.start + 1, clip.end) && (p.sound || p.reading.trim())), '음량 또는 교체 구간 오류')
    cuts.fill({ clip, start, length }, start, start + length)
    start += length
  }
  for (const layer of timeline.overlays ?? []) {
    const end = layer.at + layer.end - layer.start
    assert(integer(layer.at, 0, frames - 1) && end <= frames && placement(layer), '겹침 영상 구간 또는 배치 오류')
    for (let i = layer.at; i < end; i++) {
      assert(!layers[i], '겹침 영상 중복')
      layers[i] = [layer.take, layer.start + i - layer.at, layer.x, layer.y, layer.scale, layer.opacity]
    }
  }
  return (frame) => {
    const { clip, start, length } = cuts[frame]
    const local = frame - start
    const source = clip.start + local
    const patch = clip.patches.find((p) => p.start <= source && source < p.end)
    // Each slot corresponds to a reason bit, from 1 (motion) through 128 (audio fade).
    return [
      transform(clip.motion, local),
      fade(local, length, clip.fadeIn, clip.fadeOut),
      layers[frame],
      languages.map((lang) => timeline.burn ? tracks[lang][frame] : ''),
      clip.volume,
      patch && [patch.sound ? 'file' : 'speech', patch.sound?.hash ?? patch.reading.trim(),
        patch.end - patch.start, source - patch.start],
      clip.sound ? [clip.sound.hash, clip.level, local] : null,
      fade(local, length, clip.audioIn, clip.audioOut),
    ]
  }
}

function editComparison(pair, a, b, positions, masks) {
  const left = settingsAt(pair[0], a)
  const right = settingsAt(pair[1], b)
  const reasons = Array(positions.length).fill(0)
  const edits = positions.map(({ current, prior }, frame) => {
    if (current === null) return alignedBits.removed
    if (prior === null) return alignedBits.added
    const x = left(current)
    const y = right(prior)
    let reason = 0
    for (let k = 0; k < x.length; k++) if (!same(x[k], y[k])) reason |= 1 << k
    reasons[frame] = reason
    let edit = (reason & 15 ? bits.video : 0) | (reason & 240 ? bits.audio : 0)
    for (const lang of languages) if (a[lang][current] !== b[lang][prior]) edit |= bits[lang]
    return edit
  })
  const editChanged = edits.filter(Boolean).length
  const outputOnly = masks.filter((mask, i) => mask && !edits[i]).length
  return { edits, reasons, editChanged, outputOnly }
}

// Expand the app's spans only to audit them. Never use them to index the decoded media.
function checkPositions(trace, expected, mismatches) {
  assert(trace.frames === expected.positions.length, '앱과 독립 대조 위치 수 불일치')
  let frame = 0
  for (const { current, prior, length } of trace.spans) {
    assert(Number.isSafeInteger(length) && length > 0 && length <= trace.frames - frame &&
      (current !== null || prior !== null) && [current, prior].every((n) =>
        n === null || (Number.isSafeInteger(n) && n >= 0 && n + length <= trace.frames)), '앱 대응 구간 형식 오류')
    for (let k = 0; k < length; k++, frame++) {
      const app = { current: current === null ? null : current + k, prior: prior === null ? null : prior + k }
      const measured = expected.positions[frame]
      const fields = ['current', 'prior'].filter((key) => app[key] !== measured[key])
      if (fields.length) mismatches.push({ frame, fields, measured, app })
    }
  }
  assert(frame === trace.frames, '앱 대응 구간 누락')
  if (trace.repeated !== expected.repeated) {
    mismatches.push({ fields: ['repeated'], measured: expected.repeated, app: trace.repeated })
  }
}

// Compare each report with the independent measurements. Agreement between two wrong reports
// is not sufficient. Never include untrusted strings or arbitrary trace objects in diagnostics.
function checkRecord(trace, expected, result, rev) {
  const { frames, mismatches } = result
  const check = (field, measured, app, frame) => {
    if (app !== measured) mismatches.push({ frame, fields: [field], measured,
      app: Number.isSafeInteger(app) || typeof app === 'boolean' ? app : null })
  }
  check('aligned', true, trace.aligned)
  if ('rev' in trace) check('rev', rev, trace.rev)
  for (const key of ['currentFrames', 'priorFrames']) if (key in trace) check(key, result[key], trace[key])
  const spans = []
  for (const { current, prior } of expected.positions) {
    const last = spans.at(-1)
    if (last && (current === null) === (last.current === null) && (prior === null) === (last.prior === null)) {
      last.length++
    } else spans.push({ current, prior, length: 1 })
  }
  for (const [prefix, report] of [['', trace], ['quick.', trace.quick]]) {
    check(prefix + 'frames', frames, report?.frames)
    check(prefix + 'repeated', expected.repeated, report?.repeated)
    const actual = Array.isArray(report?.spans) ? report.spans : []
    check(prefix + 'spans.length', spans.length, actual.length)
    let frame = 0
    for (const [i, span] of spans.entries()) {
      for (const key of ['current', 'prior', 'length']) {
        check(prefix + 'spans.' + key, span[key], actual[i]?.[key], frame)
      }
      if (Object.keys(actual[i] ?? {}).some((key) => !Object.hasOwn(span, key))) {
        mismatches.push({ frame, fields: [prefix + 'spans'] })
      }
      frame += span.length
    }
    if (prefix && report) {
      for (const key of Object.keys(report)) {
        if (!['frames', 'spans', 'repeated', 'edits', 'reasons'].includes(key)) {
          mismatches.push({ fields: [key === 'masks' ? 'quick.masks' : 'quick'] })
        }
      }
    }
    for (const key of prefix ? ['edits', 'reasons'] : ['masks', 'edits', 'reasons']) {
      const values = report?.[key]
      check(prefix + key + '.length', frames, Array.isArray(values) ? values.length : null)
      if (!Array.isArray(values)) continue
      for (let i = 0; i < frames; i++) check(prefix + key, result[key][i], values[i], i)
    }
  }
}

function compare(a, b, trace, expected, pair) {
  const positions = expected?.positions ?? a.video.map((_, i) => ({ current: i, prior: i }))
  const masks = positions.map(({ current: i, prior: j }) => {
    if (i === null) return alignedBits.removed
    if (j === null) return alignedBits.added
    let mask = a.video[i] === b.video[j] ? 0 : bits.video
    if (!a.audio[i].equals(b.audio[j])) mask |= bits.audio
    for (const lang of languages) if (a[lang][i] !== b[lang][j]) mask |= bits[lang]
    return mask
  })
  const flags = expected ? alignedBits : bits
  const counts = {}
  for (const [name, bit] of Object.entries(flags)) counts[name] = masks.filter((m) => m & bit).length
  const mismatches = []
  const detail = expected
    ? { paired: expected.paired, repeated: expected.repeated, currentFrames: a.video.length, priorFrames: b.video.length }
    : { outside: masks.filter((m, i) => m && (i < 60 || i > 79)).length }
  const result = { frames: masks.length, masks, ...counts, changed: masks.filter(Boolean).length, ...detail, mismatches }
  if (pair) {
    Object.assign(result, editComparison(pair, a, b, positions, masks))
    checkRecord(trace, expected, result, pair[0].savedRev)
    if (pair[0].restore) {
      // The cut clocks are identical. Burned text belongs to captions, even when it changes pixels.
      const { scope, previous } = pair[0].restore
      const before = editComparison([previous, pair[1]], inspect(previous).tracks, b, positions, [])
      const removed = { picture: 7, sound: 240, captions: 8 }[scope]
      for (const [frame, reason] of before.reasons.entries()) {
        const subtitles = scope === 'captions' ? 0 : before.edits[frame] & 28
        if (result.reasons[frame] !== (reason & ~removed) || (result.edits[frame] & 28) !== subtitles) {
          mismatches.push({ frame, fields: ['restore'] })
        }
      }
    }
    return result
  }
  if (expected) checkPositions(trace, expected, mismatches)
  for (const [frame, measured] of masks.entries()) {
    const app = trace.masks[frame]
    const fields = Object.keys(flags).filter((key) => (measured ^ app) & flags[key])
    if (fields.length) mismatches.push({ frame, fields, measured, app })
  }
  return result
}

function verify(run) {
  const dir = folder(join(qa, '앱-' + run))
  const scope = restoreRun.exec(run)?.[1]
  const record = run.startsWith('P3-s11') || Boolean(scope)
  const aligned = record || (run.startsWith('P3-s10') && (existsSync(join(dir, 'editalign.json')) ||
    existsSync(join(dir, 'editalignstretch.json')) || !existsSync(join(dir, 'editchanges.json'))))
  const readTrace = () => traceAt(dir, aligned, record, scope)
  const trace = readTrace()
  const readPair = () => publications(dir, trace, aligned, record, scope)
  const pair = readPair()
  const expected = aligned ? alignment(...pair) : null
  const [current, prior] = pair.map((event) => inspect(event, aligned))
  const size = probe(current)
  assert(same(size, probe(prior)), '두 영상의 화면 크기 불일치')
  if (record) assert(same(size, pair[0].size), '편집과 MP4 화면 크기 불일치')
  const measured = compare(decode(current, size), decode(prior, size), trace, expected, record ? pair : null)
  assert(same(trace, readTrace()) && same(pair, readPair()),
    '판독 중 앱 결과 또는 발행 기록 변경')
  for (const event of pair) inspect(event)
  const [now, then] = pair.map(({ id, rev, hash }) => ({ id, rev, hash }))
  const result = {
    run, ok: measured.mismatches.length === 0, ...measured, current: now, prior: then, mp4Equal: now.hash === then.hash,
  }
  if (!result.ok) result.error = aligned ? '앱과 독립 판독의 대응 위치 또는 변경 항목 불일치' : '앱과 독립 판독의 프레임별 변경 항목 불일치'
  return result
}

const runs = process.argv.slice(2)
const report = { ok: false, total: runs.length, passed: 0, results: [] }
if (!runs.length || runs.some((run) => !/^P3-s(?:9|10|11)[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(run) &&
  !restoreRun.test(run)) || new Set(runs).size !== runs.length) {
  report.error = '중복 없이 9~11단계 또는 12단계 부분 복원 시험 이름을 하나 이상 지정하세요.'
} else {
  for (const run of runs) {
    try {
      const result = verify(run)
      report.results.push(result)
      if (result.ok) report.passed++
    } catch (error) {
      // Native errors can contain private paths or raw subtitle text.
      const reason = error.code === 'ERR_ASSERTION' ? error.message : error.code || '시험 자료 형식 오류'
      report.results.push({ run, ok: false, error: reason })
    }
  }
  report.ok = report.passed === report.total
}
console.log(JSON.stringify(report))
if (!report.ok) process.exitCode = 1
