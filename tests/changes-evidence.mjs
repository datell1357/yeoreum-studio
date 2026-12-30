// Phases 9–10, task A. Decode both audited publications independently of the app's comparison.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'

const qa = join(import.meta.dirname, '..', '_검수')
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

function traceAt(dir, aligned) {
  const long = aligned && existsSync(join(dir, 'editalignstretch.json'))
  const name = long ? 'editalignstretch.json' : aligned ? 'editalign.json' : 'editchanges.json'
  const trace = JSON.parse(utf8.decode(read(join(dir, name))))
  assert(trace.ok === true && trace.background !== false && !trace.errors?.length, '앱 검사 실패')
  const { frames, masks, spans, repeated } = trace
  if (aligned) {
    assert(trace.background === true && Array.isArray(trace.errors) &&
      Number.isSafeInteger(frames) && frames > 0 && (long ? frames === longFrames : frames <= 2 * maxFrames) &&
      Array.isArray(spans) && spans.length > 0 && spans.length <= frames && typeof repeated === 'boolean',
      '앱 원본 기준 대조 결과 오류')
  } else {
    assert(frames === legacyFrames, '앱 164프레임 판독 결과 오류')
  }
  assert(Array.isArray(masks) && masks.length === frames && masks.every((m) =>
    Number.isInteger(m) && m >= 0 && (m <= 31 || (aligned && (m === 32 || m === 64)))), '앱 위치별 마스크 오류')
  for (const ref of [trace.current, trace.prior]) {
    assert(Number.isSafeInteger(ref?.id) && ref.id > 0 && digest(ref.hash), '발행 기록 번호 또는 지문 오류')
  }
  assert(trace.prior.id < trace.current.id, '기준판과 현재판의 발행 순서 오류')
  return trace
}

// A reissue may share both the revision and MP4 hash. Never select by latest revision or edit stamp.
function publications(dir, trace, aligned) {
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
      'SELECT a.project_id, p.work_dir, a.target_id, a.payload_json FROM audit_events a ' +
      'JOIN projects p ON p.id=a.project_id WHERE a.id=? AND a.artifact_sha256=? ' +
      "AND a.event_type='timeline_exported' AND a.step_no=6"
    )
    function select({ id, hash }) {
      const row = query.get(id, hash)
      assert(row, '발행 기록 번호와 지문에 맞는 감사 기록 없음')
      const data = JSON.parse(row.payload_json)
      const { file, stamp, rev, manifest, timeline, frames } = data
      assert(Number.isSafeInteger(frames) && frames > 0 &&
        (trace.frames === longFrames ? frames === 43200 || frames === longFrames : frames <= maxFrames) &&
        (aligned || frames === legacyFrames), '시험 발행본 프레임 수 오류')
      assert(data.kind === 'final' && digest(stamp) &&
        Number.isSafeInteger(rev) && rev > 0 && row.target_id === file &&
        /^06_최종\/최종_v\d+_[a-f0-9-]+\/최종\.mp4$/.test(file) &&
        file.startsWith('06_최종/최종_v' + String(rev).padStart(3, '0') + '_'), '최종 발행 기록 오류')
      if (timeline != null) assert(sha(JSON.stringify(timeline)) === stamp, '저장된 편집 지문 불일치')
      const work = row.work_dir
      assert(work === resolve(work) && work.normalize().startsWith(dir.normalize() + '/'), '다른 작업실의 발행 기록')
      return { id, hash, rev, file, stamp, manifest, frames, timeline, project: row.project_id, work: folder(work) }
    }
    const current = select(trace.current)
    const prior = select(trace.prior)
    assert(current.project === prior.project && current.file !== prior.file, '같은 회차의 서로 다른 발행본 필요')
    assert(prior.timeline != null || prior.stamp === current.stamp, '다른 편집판의 발행 당시 편집 내용 누락')
    return [current, prior]
  } finally {
    db.close()
  }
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

function captions(bytes, frames, path) {
  const track = Array(frames).fill('')
  if (!bytes) return track
  const srt = utf8.decode(bytes).replaceAll('\r\n', '\n').replace(/\n+$/, '')
  const blocks = srt.split('\n\n')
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
  const tracks = {}
  for (const lang of languages) {
    const name = subtitle(lang)
    tracks[lang] = captions(names.includes(name) ? checked(name) : null, event.frames, probeSrt && join(dir, name))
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

// Only the primary take and its half-open 24 fps range determine identity in these fixtures.
function sourceFrames({ timeline, frames }) {
  assert(Array.isArray(timeline?.clips) && timeline.clips.length > 0, '발행 당시 컷 목록 누락')
  const keys = []
  for (const { take, start, end, motion = [] } of timeline.clips) {
    assert(typeof take === 'string' && take.trim() && Number.isSafeInteger(start) && start >= 0 &&
      Number.isSafeInteger(end) && end > start && end - start <= frames - keys.length, '발행 컷 원본 또는 구간 오류')
    assert(Array.isArray(motion) && motion.every((key) => key.speed === 100), '변속 컷은 이 시험의 대상이 아님')
    for (let f = start; f < end; f++) keys.push(take + ':' + f)
  }
  assert(keys.length === frames, '발행 컷 합계와 출력 길이 불일치')
  return keys
}

// Independent suffix LCS for short inputs. Match immediately on equality and break skip ties
// prior-first, so a replacement always lists the removed frames before the added ones.
function alignment(current, prior) {
  const a = sourceFrames(current)
  const b = sourceFrames(prior)
  const repeated = new Set(a).size !== a.length || new Set(b).size !== b.length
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

function compare(a, b, trace, expected) {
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
  if (expected) checkPositions(trace, expected, mismatches)
  for (const [frame, measured] of masks.entries()) {
    const app = trace.masks[frame]
    const fields = Object.keys(flags).filter((key) => (measured ^ app) & flags[key])
    if (fields.length) mismatches.push({ frame, fields, measured, app })
  }
  const detail = expected
    ? { paired: expected.paired, repeated: expected.repeated, currentFrames: a.video.length, priorFrames: b.video.length }
    : { outside: masks.filter((m, i) => m && (i < 60 || i > 79)).length }
  return { frames: masks.length, masks, ...counts, changed: masks.filter(Boolean).length, ...detail, mismatches }
}

function verify(run) {
  const dir = folder(join(qa, '앱-' + run))
  const aligned = run.startsWith('P3-s10')
  const trace = traceAt(dir, aligned)
  const pair = publications(dir, trace, aligned)
  const expected = aligned ? alignment(...pair) : null
  const [current, prior] = pair.map((event) => inspect(event, aligned))
  const size = probe(current)
  assert(same(size, probe(prior)), '두 영상의 화면 크기 불일치')
  const measured = compare(decode(current, size), decode(prior, size), trace, expected)
  assert(same(trace, traceAt(dir, aligned)) && same(pair, publications(dir, trace, aligned)),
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
if (!runs.length || runs.some((run) => !/^P3-s(?:9|10)[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(run)) || new Set(runs).size !== runs.length) {
  report.error = '중복 없이 P3-s9 또는 P3-s10으로 시작하는 시험 이름을 하나 이상 지정하세요.'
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
