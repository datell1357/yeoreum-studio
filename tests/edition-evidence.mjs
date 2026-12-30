// Phase 8, task A. Read an isolated clone and its phase 7 baseline, never the live workspace.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual as same } from 'node:util'

const qa = join(import.meta.dirname, '..', '_검수')
const sha = (data) => createHash('sha256').update(data).digest('hex')
const frames = 164
const movie = '최종.mp4'
const srt = '자막.ko.srt'
const list = '파일목록.json'
const expectedSrt = Buffer.from([
  '1', '00:00:01,833 --> 00:00:02,667', '오늘은', '',
  '2', '00:00:02,667 --> 00:00:04,667', '날씨가 나쁩니다.', '', '',
].join('\r\n'))

function folder(path) {
  assert(lstatSync(path).isDirectory() && realpathSync(path).normalize() === path.normalize(), '격리 폴더 이탈 또는 링크')
  return path
}

function regular(path) {
  const stat = lstatSync(path, { bigint: true })
  assert(stat.isFile() && stat.nlink === 1n, '일반 파일이 아니거나 다른 파일과 연결됨')
  return stat
}

function snapshot(run) {
  const dir = folder(join(qa, '앱-' + run))
  const file = join(dir, 'studio.sqlite')
  regular(file)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) regular(file + suffix)
  }
  // WAL contains the latest exports. Do not open just the main file as immutable.
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('BEGIN')
    const projects = db.prepare('SELECT id, work_dir FROM projects').all()
    assert(projects.length === 1, '단일 시험 작품 필요')
    const [{ id, work_dir: work }] = projects
    assert(work === resolve(work) && work.normalize().startsWith(dir.normalize() + '/봄날 작업실/작품/'),
      '다른 작업실의 작품 경로')
    folder(work)
    const docs = db.prepare('SELECT k, v, rev FROM docs WHERE project_id=? ORDER BY k').all(id)
    const production = docs.find((d) => d.k === 'production')
    const delivery = docs.find((d) => d.k === 'delivery')
    assert(production?.rev === 31 && delivery, '복원한 31판 또는 납품 문서 누락')
    const { timeline } = JSON.parse(production.v)
    const audit = db.prepare('SELECT * FROM audit_events ORDER BY id').all()
    const takes = db.prepare('SELECT * FROM takes ORDER BY id').all()
    return {
      dir, id, work, audit, takes, timeline, docs: docs.filter((d) => d !== delivery),
      rev: delivery.rev, delivery: JSON.parse(delivery.v),
    }
  } finally {
    db.close()
  }
}

// Several runs share an edit stamp. Identify the pilot by its 29th publication.
function baseline(run, source) {
  const number = /^P3-s8cut(0[1-5])$/.exec(run)?.[1]
  if (number) return 'P3-s7cut' + number
  const matches = ['01', '02', '03', '04', '05'].filter((n) => {
    const dir = folder(join(qa, '앱-P3-s7cut' + n))
    const file = join(dir, 'editbenchchange.json')
    regular(file)
    const { original } = JSON.parse(readFileSync(file))
    return original.file === source.file && original.hash === source.hash
  })
  assert(matches.length === 1, '7단계 최초 발행본을 특정할 수 없음')
  return 'P3-s7cut' + matches[0]
}

function finalEvent(state, rev, redelivered) {
  const candidates = state.audit
    .filter((r) => r.project_id === state.id && r.event_type === 'timeline_exported')
    .map((r) => ({ row: r, data: JSON.parse(r.payload_json) }))
    .filter(({ data: d }) => d.kind === 'final' && d.rev === rev && Object.hasOwn(d, 'origin') === redelivered)
  assert(candidates.length === 1, rev + '판 ' + (redelivered ? '납품' : '렌더') + ' 감사 기록 누락 또는 중복')
  const [{ row, data }] = candidates
  assert(row.actor === 'human' && row.step_no === 6 && row.target_id === data.file, '발행 주체 또는 대상 불일치')
  assert(/^06_최종\/최종_v0\d\d_[a-f0-9-]+\/최종\.mp4$/.test(data.file) &&
    data.file.startsWith('06_최종/최종_v0' + rev + '_'), '발행 경로 또는 판 번호 불일치')
  const { timeline } = state
  const cuts = timeline.clips.map((c) => [c.take, c.start, c.end])
  assert(data.frames === frames && data.stamp === sha(JSON.stringify(timeline)) &&
    same(data.takes, cuts) && data.independentCues === 2 && data.overlayCount === 0, '편집 지문 또는 컷 기록 불일치')
  return { ...data, id: row.id, hash: row.artifact_sha256 }
}

function checkReceipt(receipt, event) {
  for (const key of ['file', 'hash', 'rev', 'stamp', 'frames', 'manifest', 'origin']) {
    assert(same(receipt?.[key], event[key]), '최종 영수증과 감사 기록 불일치 ' + key)
  }
  assert(receipt.count === 3 && receipt.fps === 24 && receipt.width === 480 && receipt.height === 854 &&
    receipt.burn === true && same(receipt.captions, [srt]), '최종 영수증 규격 또는 자막 불일치')
}

// A database-only inspection cannot attest to a restart. Cross-check the app traces when supplied.
function checkTraces(dir, source, previous, issued) {
  const traces = {}
  for (const scenario of ['editeditions', 'editreceipt']) {
    const file = join(dir, scenario + '.json')
    if (!lstatSync(file, { throwIfNoEntry: false })) {
      traces[scenario] = null
      continue
    }
    regular(file)
    const t = JSON.parse(readFileSync(file))
    assert(t.ok === true && t.background === true && t.errors?.length === 0, scenario + ' 검증 앱 실패')
    checkReceipt(t.receipt, issued)
    if (scenario === 'editeditions') {
      checkReceipt(t.before, previous)
      assert(t.choices?.length === 2 && [source, previous].every((event) =>
        t.choices.some((c) => ['id', 'rev', 'hash', 'file', 'frames'].every((k) => c[k] === event[k]))),
        '납품 전 선택 목록과 감사 이력 불일치')
    }
    traces[scenario] = true
  }
  return traces
}

function audit(before, after, source, previous, issued) {
  assert(before.id === after.id && same(before.docs, after.docs) && same(before.takes, after.takes),
    '기존 작품 문서 또는 테이크 변경')
  assert(same(after.audit.slice(0, before.audit.length), before.audit), '기존 감사 이력 변경')
  const added = after.audit.slice(before.audit.length)
  assert(source.id < previous.id && issued.id > before.audit.at(-1).id &&
    same(added.filter((r) => r.event_type !== 'gate_checked').map((r) => r.id), [issued.id]),
    '신규 납품 이력 순서 또는 건수 불일치')
  const origin = { id: source.id, rev: 29, hash: source.hash }
  assert(same(issued.origin, origin) && issued.hash === source.hash && same(issued.manifest, source.manifest),
    '최초 29판의 기록 번호, 지문 또는 파일목록 불일치')
  checkReceipt(before.delivery.final, previous)
  checkReceipt(after.delivery.final, issued)
  assert(after.rev === before.rev + 1, '납품 문서 갱신 횟수 불일치')
  const retained = Object.fromEntries(Object.entries(before.delivery).filter(([k, v]) =>
    !['final', 'listen', 'verify', 'evidence'].includes(k) && v.stamp === source.stamp))
  assert(same(after.delivery, { ...retained, final: after.delivery.final }), '무관한 영수증 변경 또는 이전 판정 승계')
  return { preserved: before.audit.length, added: added.length, issued: issued.id, origin, stamp: issued.stamp }
}

// Compare the whole episode, including the other finals, exchange files and original takes.
function inventory(root, omit) {
  const entries = new Map()
  function walk(rel) {
    for (const name of readdirSync(join(root, rel))) {
      const key = join(rel, name).normalize()
      if (key === omit) continue
      assert(!entries.has(key), '정규화된 파일명 중복')
      const path = join(root, rel, name)
      if (lstatSync(path).isDirectory()) {
        entries.set(key, null)
        walk(key)
      } else {
        regular(path)
        entries.set(key, sha(readFileSync(path)))
      }
    }
  }
  walk('')
  return entries
}

function publication(work, event, identities) {
  const dir = folder(join(work, dirname(event.file)))
  const names = readdirSync(dir).map((n) => n.normalize()).sort()
  assert(same(names, [movie, srt, list].sort()), '발행 폴더에 누락 또는 추가 파일')
  const read = (name) => {
    const path = join(dir, name)
    const stat = regular(path)
    const key = stat.dev + '/' + stat.ino
    assert(!identities.has(key), '발행 파일의 장치·아이노드 중복')
    identities.add(key)
    return readFileSync(path)
  }
  const manifest = read(list)
  const mp4 = read(movie)
  const subtitles = read(srt)
  const record = (bytes) => ({ bytes: bytes.length, sha256: sha(bytes) })
  const files = { [movie]: record(mp4), [srt]: record(subtitles) }
  assert(same(event.manifest, { count: 2, hash: sha(manifest) }) && same(JSON.parse(manifest), files),
    '파일목록의 항목·크기·지문 불일치')
  assert(files[movie].sha256 === event.hash && subtitles.equals(expectedSrt), '영상 지문 또는 두 자막 구간 불일치')
  const evidence = { id: event.id, rev: event.rev, file: event.file, manifest: event.manifest, files }
  return { path: join(dir, movie), mp4, subtitles, manifest, evidence }
}

// The system decoder runs serially. No frame images, temporary PCM, reports or network inputs.
function media(tool, args) {
  const result = spawnSync(tool, ['-v', 'error', '-cpucount', '1', ...args], {
    env: { PATH: process.env.PATH, LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120000,
    maxBuffer: 4 * 1024 ** 2,
  })
  assert(!result.error && result.status === 0 && !result.stderr.length,
    tool + ' 판독 실패 ' + (result.error?.code ?? result.signal ?? result.status))
  return result.stdout
}

function decode(item) {
  const input = ['-protocol_whitelist', 'file', '-threads', '1', '-f', 'mov']
  const fields = 'codec_name,width,height,avg_frame_rate,nb_frames,duration,sample_rate,channels'
  const { streams } = JSON.parse(media('ffprobe', [
    ...input, '-show_entries', 'stream=' + fields, '-of', 'json', item.path,
  ]))
  const [v, a] = streams
  assert(streams.length === 2 && v.codec_name === 'h264' && v.width === 480 && v.height === 854 &&
    v.avg_frame_rate === '24/1' && +v.nb_frames === frames && Math.abs(+v.duration - frames / 24) < 0.0001 &&
    a.codec_name === 'aac' && a.sample_rate === '48000' && a.channels === 2 &&
    Math.abs(+a.duration - frames / 24) < 0.023, 'MP4 스트림 규격 또는 길이 불일치')
  const read = (...args) => media('ffmpeg', [
    '-nostdin', '-xerror', '-filter_threads', '1', '-filter_complex_threads', '1',
    ...input, '-i', item.path, '-threads', '1', ...args, 'pipe:1',
  ])
  // Hash every native-resolution Y, U and V plane in presentation order without buffering the movie.
  const lines = read('-map', '0:v:0', '-fps_mode', 'passthrough', '-c:v', 'rawvideo',
    '-pix_fmt', 'yuv420p', '-f', 'framehash', '-hash', 'sha256').toString().trim().split(/\r?\n/)
  const hashes = lines.filter((line) => !line.startsWith('#')).map((line, index) => {
    const [stream, , pts, duration, bytes, hash] = line.trim().split(/\s*,\s*/)
    assert(stream === '0' && +pts === index && +duration === 1 && +bytes === 480 * 854 * 3 / 2 &&
      /^[a-f0-9]{64}$/.test(hash), '프레임 시각·크기·지문 오류 ' + index)
    return hash
  })
  assert(hashes.length === frames, '전체 164프레임 디코딩 실패')
  const pcm = read('-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 's16le')
  const samples = pcm.length / 4
  // Some decoder versions retain the padding in the last AAC block. Compare all returned samples.
  assert(Number.isInteger(samples) && samples >= frames * 2000 && samples < frames * 2000 + 1024,
    '48kHz 스테레오 전체 표본 수 오류')
  assert(sha(readFileSync(item.path)) === item.evidence.files[movie].sha256, '디코딩 중 영상 변경')
  return {
    hashes, pcm,
    evidence: {
      frames: hashes.length, frameListSha256: sha(hashes.join('\n')),
      samplesPerChannel: samples, pcmS16leSha256: sha(pcm),
    },
  }
}

function compare(original, other) {
  const differentFrames = original.hashes.flatMap((hash, i) => hash === other.hashes[i] ? [] : [i])
  return {
    matchedFrames: frames - differentFrames.length, differentFrames,
    audioEqual: original.pcm.equals(other.pcm),
  }
}

function verify(result) {
  const after = snapshot(result.run)
  const source = finalEvent(after, 29, false)
  const previous = finalEvent(after, 31, false)
  const issued = finalEvent(after, 31, true)
  result.baseline = baseline(result.run, source)
  const before = snapshot(result.baseline)
  result.audit = audit(before, after, source, previous, issued)

  const identities = new Set()
  const first = publication(before.work, source, identities)
  const original = publication(after.work, source, identities)
  const legacy = publication(after.work, previous, identities)
  const copy = publication(after.work, issued, identities)
  result.before = first.evidence
  result.original = original.evidence
  result.reencoded = legacy.evidence
  result.delivered = copy.evidence
  const old = inventory(before.work)
  const added = dirname(issued.file)
  assert(!old.has(added) && same(old, inventory(after.work, added)), '기존 작품 파일 변경 또는 추가 결과 발견')
  result.preservedFiles = [...old.values()].filter(Boolean).length
  result.independentFiles = identities.size
  const identical = (key) => first[key].equals(original[key]) && original[key].equals(copy[key])
  result.mp4Equal = identical('mp4')
  result.srtEqual = identical('subtitles')
  result.manifestEqual = identical('manifest')
  assert(result.mp4Equal && result.srtEqual && result.manifestEqual, '최초 원본과 납품본 바이트 불일치')

  const reference = decode(original)
  const delivered = decode(copy)
  const reencoded = decode(legacy)
  result.original.decoded = reference.evidence
  result.delivered.decoded = delivered.evidence
  result.reencoded.decoded = reencoded.evidence
  result.redelivery = compare(reference, delivered)
  const expected = result.baseline === 'P3-s7cut04' ? 90 : 0
  result.legacyReencode = {
    ...compare(reference, reencoded), expectedDifferentFrames: expected,
    mp4Equal: original.mp4.equals(legacy.mp4), srtEqual: original.subtitles.equals(legacy.subtitles),
  }
  const prior = result.legacyReencode
  prior.reproduced = prior.differentFrames.length === expected && prior.audioEqual && prior.srtEqual
  assert(result.redelivery.matchedFrames === frames && result.redelivery.audioEqual, '새 납품본 디코딩 불일치')
  assert(prior.reproduced, '7단계 재압축 비교 결과가 기존 실측과 다름')
  result.traces = checkTraces(after.dir, source, previous, issued)
  result.ok = true
}

const runs = process.argv.slice(2)
const report = { ok: false, total: runs.length, passed: 0, results: [] }
if (!runs.length || runs.some((run) => !/^P3-s8(?:cut|pilot)\d{2}$/.test(run)) || new Set(runs).size !== runs.length) {
  report.error = '중복 없이 P3-s8cutNN 또는 P3-s8pilotNN을 하나 이상 지정하세요.'
} else {
  for (const run of runs) {
    const result = { run, ok: false }
    try {
      verify(result)
      report.passed++
    } catch (error) {
      result.error = error.code === 'ERR_ASSERTION' ? error.message : error.code || '시험 자료 형식 오류'
    }
    report.results.push(result)
  }
  report.matches = {
    mp4: report.results.filter((r) => r.mp4Equal).length,
    srt: report.results.filter((r) => r.srtEqual).length,
    video: report.results.filter((r) => r.redelivery?.matchedFrames === frames).length,
    audio: report.results.filter((r) => r.redelivery?.audioEqual).length,
    restart: report.results.filter((r) => r.traces?.editreceipt).length,
  }
  report.ok = report.passed === report.total
}
console.log(JSON.stringify(report, null, 2))
if (!report.ok) process.exitCode = 1
