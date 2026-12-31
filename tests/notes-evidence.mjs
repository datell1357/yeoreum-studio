// Phase 13. Rebuild the review positions from the two exports named by each probe.
import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'

const qa = join(import.meta.dirname, '..', '_검수')
const languages = ['ko', 'en', 'ja']
const movie = '최종.mp4'
const manifestName = '파일목록.json'
const subtitle = (lang) => '자막.' + lang + '.srt'
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const digest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const sha = (data) => createHash('sha256').update(data).digest('hex')
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max

// Only these fixed diagnostics may leave the isolated copy. Native errors can quote paths or text.
class EvidenceError extends Error {}
function check(ok, message) {
  if (!ok) throw new EvidenceError(message)
}
const reason = (error) => error instanceof EvidenceError ? error.message : '자료 누락 또는 판독 오류'

function folder(path) {
  check(lstatSync(path).isDirectory() && realpathSync(path).normalize() === path.normalize(),
    '격리 폴더 이탈 또는 링크')
  return path
}

function regular(path) {
  const stat = lstatSync(path, { bigint: true })
  check(stat.isFile() && stat.nlink === 1n, '일반 파일이 아니거나 링크된 자료')
  return stat
}

function database(root, snapshots) {
  const file = join(root, 'studio.sqlite')
  snapshots.set(file, regular(file))
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const path = file + suffix
    const stat = lstatSync(path, { throwIfNoEntry: false }) && regular(path)
    if (suffix !== '-shm') snapshots.set(path, stat)
  }
  // An immutable connection would miss exports that are still in the WAL.
  const wal = snapshots.get(file + '-wal')
  const mode = wal?.size ? 'readonly_shm=1' : 'immutable=1'
  return new DatabaseSync(pathToFileURL(file).href + '?mode=ro&' + mode, { readOnly: true })
}

function files(snapshots) {
  function read(path, limit, entry) {
    folder(dirname(path))
    const stat = regular(path)
    check(stat.size > 0n && stat.size <= limit, '파일 크기 오류')
    if (entry) check(digest(entry.sha256) && entry.bytes === Number(stat.size), '파일목록 크기 또는 지문 오류')
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = fstatSync(fd, { bigint: true })
      check(opened.dev === stat.dev && opened.ino === stat.ino && opened.nlink === 1n, '판독 중 파일 교체')
      snapshots.set(path, stat)
      if (limit === Infinity) {
        // Hash the movie once per publication with bounded memory. No player or decoder is needed.
        const hash = createHash('sha256')
        const buffer = Buffer.allocUnsafe(1024 * 1024)
        let size = 0
        for (let n; (n = readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
          hash.update(buffer.subarray(0, n))
          size += n
        }
        check(size === entry.bytes && hash.digest('hex') === entry.sha256, 'MP4 지문 불일치')
        return
      }
      const bytes = readFileSync(fd)
      if (entry) check(sha(bytes) === entry.sha256, '자막 파일 지문 불일치')
      return bytes
    } finally {
      closeSync(fd)
    }
  }
  function confirm() {
    for (const [path, before] of snapshots) {
      folder(dirname(path))
      if (!before) {
        check(!lstatSync(path, { throwIfNoEntry: false }), '판독 중 데이터베이스 보조 파일 생성')
        continue
      }
      const after = regular(path)
      check(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every((k) => before[k] === after[k]),
        '판독 중 검증 자료 변경')
    }
  }
  return { read, confirm }
}

// Each clip contributes a half-open source interval. Only a variable time curve changes identity.
function frameKeys({ timeline, frames, takes, overlayCount, independentCues }) {
  const { clips, cues, overlays = [], aspect, size } = timeline
  check(integer(frames, 1, 86400) && Array.isArray(clips) && integer(clips.length, 1, 512) &&
    ['9:16', '16:9', '1:1'].includes(aspect) && [480, 720, 1080].includes(size) &&
    same(takes, clips.map((c) => [c.take, c.start, c.end])) &&
    Array.isArray(overlays) && overlays.length <= 32 && overlayCount === overlays.length &&
    (cues == null || (Array.isArray(cues) && cues.length <= 4096 && cues.every((c) => languages.includes(c.lang)))) &&
    independentCues === (cues?.length ?? null), '발행 편집과 컷·자막 기록 불일치')
  const keys = []
  for (const { take, start, end, motion = [], captions } of clips) {
    const length = end - start
    check(typeof take === 'string' && take.trim() && !/[\\/\p{Cc}]/u.test(take) &&
      Array.isArray(captions) && captions.length === 3 && captions.every((text) => typeof text === 'string') &&
      integer(start, 0, 14399) && integer(end, start + 1, 14400) &&
      keys.length + length <= frames && Array.isArray(motion) && motion.length <= 32 &&
      motion.every((k, i) => integer(k.at, i ? motion[i - 1].at + 1 : 0, length - 1) &&
        integer(k.speed, 25, 400)), '원본 구간 또는 속도 키 오류')
    const variable = length > 2 && motion.some((k) => k.speed !== motion[0].speed)
    const identity = JSON.stringify(variable ? [take, start, end, motion.map((k) => [k.at, k.speed])] : [take])
    for (let i = 0; i < length; i++) keys.push(identity + ':' + (variable ? i : start + i))
  }
  check(keys.length === frames, '발행 길이와 컷 합계 불일치')
  return keys
}

function planned({ cues, clips }, lang) {
  if (cues != null) return cues.filter((c) => c.lang === lang).sort((a, b) => a.start - b.start)
  const track = []
  let start = 0
  for (const clip of clips) {
    const end = start + clip.end - clip.start
    const text = clip.captions[languages.indexOf(lang)].trim()
    if (text) track.push({ start, end, text })
    start = end
  }
  return track
}

function boundary(time) {
  const match = /^(\d\d):([0-5]\d):([0-5]\d),(\d{3})$/.exec(time)
  check(match, '자막 시각 형식 오류')
  const [, h, m, s, ms] = match.map(Number)
  const absolute = ((h * 60 + m) * 60 + s) * 1000 + ms
  const frame = Math.round(absolute * 24 / 1000)
  check(Math.round(frame * 1000 / 24) === absolute, '자막 시각이 프레임 경계 밖에 있음')
  return frame
}

// Derive visible text from the actual SRT. Check every cue, even outside the probed interval.
function trackAt(bytes, expected, frames) {
  const raw = utf8.decode(bytes)
  check(raw.endsWith('\r\n\r\n'), '자막 파일 끝 구분자 오류')
  const blocks = raw.slice(0, -4).split('\r\n\r\n')
  check(blocks.length === expected.length, '자막 구간 수 불일치')
  const track = Array(frames).fill('')
  let last = 0
  for (const [i, block] of blocks.entries()) {
    const [number, timing, ...lines] = block.split('\r\n')
    const span = timing?.split(' --> ')
    check(number === String(i + 1) && span?.length === 2 && integer(lines.length, 1, 2) &&
      lines.every((line) => line.trim() && !/\p{Cc}|-->/u.test(line)), '자막 구간 형식 오류')
    const [start, end] = span.map(boundary)
    const text = lines.join('\n')
    check(last <= start && start < end && end <= frames, '같은 언어 자막 겹침 또는 범위 오류')
    check(expected[i].start === start && expected[i].end === end && expected[i].text === text,
      '편집과 자막의 시각 또는 문구 불일치')
    track.fill(text, start, end)
    last = end
  }
  return track
}

function inspect(work, data, hash, read) {
  const dir = folder(join(work, dirname(data.file)))
  const raw = read(join(dir, manifestName), 1 << 20)
  check(sha(raw) === data.manifest?.hash, '발행 파일목록 지문 불일치')
  const list = JSON.parse(utf8.decode(raw))
  const plans = languages.map((lang) => planned(data.timeline, lang))
  const names = [movie, ...languages.filter((_, i) => plans[i].length).map(subtitle)].sort()
  check(data.manifest.count === names.length && same(Object.keys(list).sort(), names) &&
    same(readdirSync(dir).map((s) => s.normalize()).sort(), [...names, manifestName].sort()) &&
    list[movie]?.sha256 === hash, '발행 목록·MP4·언어별 자막 누락 또는 불일치')
  read(join(dir, movie), Infinity, list[movie])
  const tracks = {}
  for (const [i, lang] of languages.entries()) {
    if (!plans[i].length) continue
    const name = subtitle(lang)
    check(list[name] && digest(list[name].sha256), '자막 지문 누락')
    tracks[lang] = trackAt(read(join(dir, name), 4 << 20, list[name]), plans[i], data.frames)
  }
  return (index) => Object.fromEntries(languages.map((lang) => [lang, tracks[lang]?.[index] ?? '']))
}

function editions(db, root, read) {
  const projects = db.prepare('SELECT id, work_dir FROM projects').all()
  check(projects.length === 1, '검증 사본 회차 오류')
  const [{ id: project, work_dir: work }] = projects
  check(work === resolve(work) && work.normalize().startsWith(root.normalize() + '/'), '격리 사본 밖의 작품 경로')
  folder(work)
  const query = db.prepare(
    'SELECT target_id, payload_json FROM audit_events WHERE project_id=? AND id=? AND artifact_sha256=? ' +
    "AND step_no=6 AND actor='human' AND event_type='timeline_exported'"
  )
  // A later probe can follow a new publication. Resolve the exact historical pair for each request.
  const cache = new Map()
  return (ref) => {
    check(Number.isSafeInteger(ref?.id) && ref.id > 0 && digest(ref.hash) && Object.keys(ref).length === 2,
      '발행 기록 번호 또는 지문 오류')
    const { id, hash } = ref
    if (cache.has(id)) {
      const saved = cache.get(id)
      check(saved.hash === hash, '같은 발행 번호의 지문 변경')
      return saved
    }
    const row = query.get(project, id, hash)
    check(row, '번호와 영상 지문에 맞는 발행 기록 없음')
    const data = JSON.parse(row.payload_json)
    const { file, rev, kind, stamp, timeline } = data
    check(kind === 'final' && Number.isSafeInteger(rev) && rev > 0 && row.target_id === file &&
      /^06_최종\/최종_v\d+_[a-f0-9-]+\/최종\.mp4$/.test(file) &&
      file.startsWith('06_최종/최종_v' + String(rev).padStart(3, '0') + '_'), '최종 발행 대상 또는 경로 오류')
    check(timeline && digest(stamp) && sha(JSON.stringify(timeline)) === stamp, '발행 당시 편집 누락 또는 지문 불일치')
    if (data.origin !== undefined) {
      const origin = data.origin
      check(integer(origin?.id, 1, id - 1) && origin.hash === hash, '재납품 원본 번호 또는 지문 오류')
      const original = query.get(project, origin.id, hash)
      check(original, '재납품 원본 발행 기록 누락')
      const base = JSON.parse(original.payload_json)
      check(base.kind === 'final' && base.file === original.target_id && base.file !== file &&
        base.rev === origin.rev && base.stamp === stamp && base.frames === data.frames &&
        same(base.manifest, data.manifest), '재납품 원본과 편집 또는 발행 목록 불일치')
    }
    const keys = frameKeys(data)
    const captions = inspect(work, data, hash, read)
    const positions = new Map()
    for (const [i, key] of keys.entries()) {
      if (!positions.has(key)) positions.set(key, [])
      positions.get(key).push(i)
    }
    const edition = { hash, stamp, keys, positions, captions, aspect: timeline.aspect, size: timeline.size }
    cache.set(id, edition)
    return edition
  }
}

function compare(probe, lookup, result) {
  const { start, end, index, choice } = probe
  const source = lookup(probe.source)
  const current = lookup(probe.current)
  check(source.aspect === current.aspect && source.size === current.size, '발행 화면 크기 불일치')
  check(integer(start, 0, source.keys.length - 1) && integer(end, start, source.keys.length - 1) &&
    integer(index, start, end), '메모 구간 또는 탐색 위치 오류')
  result.frames += end - start + 1
  const counts = { same: 0, moved: 0, missing: 0, repeated: 0 }
  let matches
  if (source.stamp === current.stamp) {
    counts.same = end - start + 1
    matches = [index]
  } else {
    // Keep every occurrence, including a same-number occurrence among repeated frames.
    for (let i = start; i <= end; i++) {
      const candidates = current.positions.get(source.keys[i]) ?? []
      if (candidates.length === 0) counts.missing++
      else if (candidates.length > 1) counts.repeated++
      else if (candidates[0] === i) counts.same++
      else counts.moved++
      if (i === index) matches = candidates
    }
  }
  const fields = []
  let currentIndex = matches.length === 1 ? matches[0] : null
  if (choice !== undefined) {
    if (matches.length > 1 && matches.includes(choice)) currentIndex = choice
    else fields.push('choice')
  }
  const expected = {
    matches, counts, currentIndex, sourceCaptions: source.captions(index),
    currentCaptions: currentIndex === null ? null : current.captions(currentIndex),
  }
  for (const [key, value] of Object.entries(expected)) if (!same(probe[key], value)) fields.push(key)
  return fields
}

function traces(root) {
  return readdirSync(root).filter((name) => name.startsWith('editnote') && name.endsWith('.json')).sort()
}

function verify(run) {
  const result = { run, ok: false, probes: 0, frames: 0, mismatches: [] }
  try {
    const root = folder(join(qa, '앱-' + run))
    const names = traces(root)
    check(names.length > 0, '검토 메모 시험 결과 누락')
    const snapshots = new Map()
    const { read, confirm } = files(snapshots)
    const db = database(root, snapshots)
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
      const version = db.prepare('PRAGMA data_version')
      const initial = version.get().data_version
      const lookup = editions(db, root, read)
      for (const [trace, name] of names.entries()) {
        try {
          check(/^editnote[a-zA-Z0-9_-]*\.json$/.test(name), '검토 메모 결과 이름 오류')
          const data = JSON.parse(utf8.decode(read(join(root, name), 32 << 20)))
          check(data.ok === true && data.background === true && Array.isArray(data.errors) && !data.errors.length &&
            (!Object.hasOwn(data, 'scenario') || data.scenario + '.json' === name), '앱 시험 결과 오류')
          check(Array.isArray(data.probes), '대조 자료 누락')
          for (const probe of data.probes) {
            const location = { trace, probe: result.probes++ }
            try {
              const fields = compare(probe, lookup, result)
              if (fields.length) result.mismatches.push({ ...location, fields })
            } catch (error) {
              result.mismatches.push({ ...location, error: reason(error) })
            }
          }
        } catch (error) {
          result.mismatches.push({ trace, error: reason(error) })
        }
      }
      check(result.probes > 0, '대조할 검토 위치 없음')
      confirm()
      db.exec('ROLLBACK')
      check(initial === version.get().data_version && same(names, traces(root)), '판독 중 발행 또는 시험 결과 변경')
    } finally {
      db.close()
    }
    result.ok = result.mismatches.length === 0
  } catch (error) {
    result.mismatches.push({ error: reason(error) })
  }
  return result
}

const runs = process.argv.slice(2)
const seen = new Set()
const results = runs.map((run) => {
  const valid = /^P3-s13[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(run)
  if (!valid || seen.has(run)) {
    return { run: valid ? run : null, ok: false, probes: 0, frames: 0, mismatches: [{ error: '시험 이름 오류 또는 중복' }] }
  }
  seen.add(run)
  return verify(run)
})
const total = runs.length
const passed = results.filter((result) => result.ok).length
const ok = total > 0 && passed === total
console.log(JSON.stringify({ ok, total, passed, results }))
if (!ok) process.exitCode = 1
