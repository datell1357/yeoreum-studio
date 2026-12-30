// Phase 9, task A. Decode both audited publications independently of the app's comparison.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'

const qa = join(import.meta.dirname, '..', '_검수')
const frames = 164
const fps = 24
const samples = 48000 / fps
const pcmBytes = samples * 2 * 2
const bits = { video: 1, audio: 2, ko: 4, en: 8, ja: 16 }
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

function traceAt(dir) {
  const trace = JSON.parse(utf8.decode(read(join(dir, 'editchanges.json'))))
  assert(trace.ok === true && trace.background !== false && !trace.errors?.length, '앱 검사 실패')
  assert(trace.frames === frames && Array.isArray(trace.masks) &&
    trace.masks.length === frames && trace.masks.every((m) => Number.isInteger(m) && m >= 0 && m <= 31),
    '앱 판독 결과 또는 164프레임 마스크 오류')
  for (const ref of [trace.current, trace.prior]) {
    assert(Number.isSafeInteger(ref?.id) && ref.id > 0 && digest(ref.hash), '발행 기록 번호 또는 지문 오류')
  }
  assert(trace.prior.id < trace.current.id, '기준판과 현재판의 발행 순서 오류')
  return trace
}

// A reissue may share both the revision and MP4 hash. Never select by latest revision or edit stamp.
function publications(dir, trace) {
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
      const { file, stamp, rev, manifest, timeline } = data
      assert(data.kind === 'final' && data.frames === frames && digest(stamp) &&
        Number.isSafeInteger(rev) && rev > 0 && row.target_id === file &&
        /^06_최종\/최종_v\d+_[a-f0-9-]+\/최종\.mp4$/.test(file) &&
        file.startsWith('06_최종/최종_v' + String(rev).padStart(3, '0') + '_'), '최종 발행 기록 오류')
      if (timeline != null) assert(sha(JSON.stringify(timeline)) === stamp, '저장된 편집 지문 불일치')
      const work = row.work_dir
      assert(work === resolve(work) && work.normalize().startsWith(dir.normalize() + '/'), '다른 작업실의 발행 기록')
      return { id, hash, rev, file, stamp, manifest, saved: timeline != null, project: row.project_id, work: folder(work) }
    }
    const current = select(trace.current)
    const prior = select(trace.prior)
    assert(current.project === prior.project && current.file !== prior.file, '같은 회차의 서로 다른 발행본 필요')
    assert(prior.saved || prior.stamp === current.stamp, '다른 편집판의 발행 당시 편집 내용 누락')
    return [current, prior]
  } finally {
    db.close()
  }
}

// SRT times are rounded once from absolute frame boundaries. Reject off-grid times and overlaps.
function boundary(value) {
  const match = /^(\d{2}):([0-5]\d):([0-5]\d),(\d{3})$/.exec(value)
  assert(match, 'SRT 시각 형식 오류')
  const [, h, m, s, ms] = match.map(Number)
  const time = ((h * 60 + m) * 60 + s) * 1000 + ms
  const frame = Math.round(time * fps / 1000)
  assert(frame <= frames && Math.round(frame * 1000 / fps) === time, 'SRT 프레임 경계 오류')
  return frame
}

function captions(bytes) {
  const track = Array(frames).fill('')
  if (!bytes) return track
  const srt = utf8.decode(bytes).replaceAll('\r\n', '\n').replace(/\n+$/, '')
  let previousEnd = 0
  for (const [i, block] of srt.split('\n\n').entries()) {
    const [number, timing, ...lines] = block.split('\n')
    const text = lines.join('\n')
    const span = timing?.split(' --> ')
    assert(number === String(i + 1) && span?.length === 2 && text.trim() && !/[\r\0]/.test(text), 'SRT 구간 형식 오류')
    const [start, end] = span.map(boundary)
    assert(start >= previousEnd && start < end, 'SRT 구간 겹침 또는 역순')
    track.fill(text, start, end)
    previousEnd = end
  }
  return track
}

function inspect(event) {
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
    tracks[lang] = captions(names.includes(name) ? checked(name) : null)
  }
  return { path: join(dir, movie), tracks }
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
    maxBuffer: 4 * 1024 ** 2,
  })
  assert(!result.error && result.status === 0 && !result.stderr.length,
    tool + ' 판독 실패 ' + (result.error?.code ?? result.signal ?? result.status))
  return result.stdout
}

const input = ['-threads', '1', '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0']

function probe(path) {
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

function decode({ path, tracks }, { width, height }) {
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
  const pcm = run('-map', '0:a:0', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', '-f', 's16le')
  const padding = pcm.length / 4 - frames * samples
  assert(Number.isInteger(padding) && padding >= 0 && padding < 1024, 'PCM 표본 부족 또는 패딩 초과')
  const audio = video.map((_, i) => pcm.subarray(i * pcmBytes, (i + 1) * pcmBytes))
  return { video, audio, ...tracks }
}

function compare(a, b, reported) {
  const masks = a.video.map((hash, i) => {
    let mask = hash === b.video[i] ? 0 : bits.video
    if (!a.audio[i].equals(b.audio[i])) mask |= bits.audio
    for (const lang of languages) if (a[lang][i] !== b[lang][i]) mask |= bits[lang]
    return mask
  })
  const counts = {}
  for (const [name, bit] of Object.entries(bits)) counts[name] = masks.filter((m) => m & bit).length
  const outside = masks.filter((m, i) => m && (i < 60 || i > 79)).length
  const mismatches = []
  for (const [frame, measured] of masks.entries()) {
    const app = reported[frame]
    const fields = Object.keys(bits).filter((key) => (measured ^ app) & bits[key])
    if (fields.length) mismatches.push({ frame, fields, measured, app })
  }
  return { frames, masks, ...counts, changed: masks.filter(Boolean).length, outside, mismatches }
}

function verify(run) {
  const dir = folder(join(qa, '앱-' + run))
  const trace = traceAt(dir)
  const pair = publications(dir, trace)
  const [current, prior] = pair.map(inspect)
  const size = probe(current.path)
  assert(same(size, probe(prior.path)), '두 영상의 화면 크기 불일치')
  const measured = compare(decode(current, size), decode(prior, size), trace.masks)
  assert(same(trace, traceAt(dir)) && same(pair, publications(dir, trace)), '판독 중 앱 결과 또는 발행 기록 변경')
  pair.forEach(inspect)
  const [now, then] = pair.map(({ id, rev, hash }) => ({ id, rev, hash }))
  const result = {
    run, ok: measured.mismatches.length === 0, ...measured, current: now, prior: then, mp4Equal: now.hash === then.hash,
  }
  if (!result.ok) result.error = '앱과 독립 판독의 프레임별 변경 항목 불일치'
  return result
}

const runs = process.argv.slice(2)
const report = { ok: false, total: runs.length, passed: 0, results: [] }
if (!runs.length || runs.some((run) => !/^P3-s9[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(run)) || new Set(runs).size !== runs.length) {
  report.error = '중복 없이 P3-s9로 시작하는 시험 이름을 하나 이상 지정하세요.'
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
