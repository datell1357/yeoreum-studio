// Independent command-line media reader. Does not call the app, draw pixels or write to user media.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
const run = process.argv[2]
assert.match(run, /^P3-s[45][a-z0-9_-]+$/)
const root = realpathSync('_검수')
const base = realpathSync(join(root, '앱-' + run))
assert.equal(dirname(base), root)
const safe = (dir, file) => {
  const path = realpathSync(join(dir, file))
  assert.ok(path.startsWith(realpathSync(dir) + '/'))
  return path
}
const read = (f) => JSON.parse(readFileSync(f, 'utf8'))
const report = (name) => read(safe(base, name + '.json'))
const hash = (data) => createHash('sha256').update(data).digest('hex')
const sha = (file) => hash(readFileSync(file))
const episode = safe(base, '봄날 작업실/작품/01_파도_우체국/01화')
const assets = safe(base, '봄날 작업실/에셋')
const local = (rel) => safe(episode, rel)
const inputs = report('입력자료')
const sheet = report('editprep')
const lock = report('editlock')
const draft = report('editmovie')
const cooked = report('editcheck')
const receipts = cooked.delivery
const script = ['안녕하세요.', '오늘은 날씨가 좋습니다.', '내일 다시 만나요.']
const subtitles = [
  script,
  ['Hello.', 'The weather is nice today.', 'See you tomorrow.'],
  ['こんにちは。', '今日はいい天気です。', 'また明日。'],
]
const raw = (cmd, args, maxBuffer = 96 << 20) => execFileSync(cmd, args, { maxBuffer, timeout: 120000 })
const ff = (file, ...args) =>
  raw('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-cpucount',
    '1',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-i',
    file,
    ...args,
    '-threads',
    '1',
    '-',
  ])
const probe = (file) =>
  JSON.parse(
    raw('ffprobe', [
      '-v',
      'error',
      '-threads',
      '1',
      '-count_frames',
      '-show_entries',
      'stream=codec_type,codec_name,nb_read_frames,avg_frame_rate,duration,start_time,width,height,sample_rate,channels',
      '-of',
      'json',
      file,
    ])
  ).streams
const sql = (statement) =>
  JSON.parse(
    raw('sqlite3', ['-readonly', '-json', safe(base, 'studio.sqlite'), statement]).toString() || '[]'
  )
const expected = [
  [12, 56, 0],
  [0, 72, 44],
  [0, 48, 116],
]
const videoFiles = inputs.movies.map((v) => {
  const file = local('03_테이크/' + v.name)
  assert.equal(sha(file), v.hash)
  return file
})
const order = cooked.timeline.clips
assert.deepEqual(
  order.map((c) => c.take),
  lock.list.map((s) => s.id)
)
assert.deepEqual(
  order.map((c) => [c.start, c.end]),
  expected.map((x) => x.slice(0, 2))
)
assert.deepEqual(
  order.map((c) => c.script),
  script
)
assert.deepEqual(
  order.map((c) => c.patches.length),
  [0, 1, 0]
)
assert.deepEqual(order[1].patches[0], {
  start: 20,
  end: 68,
  word: '날씨가 좋습니다.',
  reading: '날씨가 좋습니다.',
  sound: null,
})
assert.ok([sheet, lock, draft, cooked].every((d) => d.ok && d.background))
const out = {
  run,
  decoder: raw('ffmpeg', ['-version']).toString().split('\n')[0],
  files: {},
  video: {},
  sound: {},
  transcript: {},
  cues: 0,
}
for (const [key, s] of Object.entries({
  ...receipts,
  original: draft.original,
  wrong: draft.wrong,
  unpatched: draft.unpatched,
})) {
  assert.equal(s.frames, 164)
  const file = local(s.file)
  const dir = dirname(file)
  const catalog = safe(dir, '파일목록.json')
  assert.equal(sha(file), s.hash)
  assert.equal(sha(catalog), s.manifest.hash)
  const entries = read(catalog)
  assert.equal(Object.keys(entries).length, s.manifest.count)
  const normalized = (names) =>
    names
      .filter((n) => !n.startsWith('.'))
      .map((n) => n.normalize('NFC'))
      .sort()
  assert.deepEqual(normalized(readdirSync(dir)), normalized([...Object.keys(entries), '파일목록.json']))
  for (const [key, e] of Object.entries(entries)) {
    const item = safe(dir, key)
    assert.equal(statSync(item).size, e.bytes)
    assert.equal(sha(item), e.sha256)
  }
  out.files[key] = { name: s.file, sha256: s.hash, count: s.manifest.count }
  if (['preview', 'final', 'exchange'].includes(key)) {
    assert.deepEqual(s.captions, ['자막.ko.srt', '자막.en.srt', '자막.ja.srt'])
    for (const [i, name] of s.captions.entries()) {
      const lines = readFileSync(safe(dir, name), 'utf8')
        .trim()
        .split(/\r?\n\r?\n/)
        .map((q) => q.split(/\r?\n/))
      const bounds = ['00:00:00,000', '00:00:01,833', '00:00:04,833', '00:00:06,833']
      assert.deepEqual(
        lines,
        subtitles[i].map((text, j) => [String(j + 1), bounds[j] + ' --> ' + bounds[j + 1], text])
      )
      out.cues += lines.length
    }
  }
}
function pcm(file) {
  return ff(file, '-map', '0:a:0', '-vn', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', '-f', 's16le')
}
const mixed = safe(dirname(local(receipts.exchange.file)), '편집음성.wav')
const voice = safe(assets, order[2].sound.rel)
assert.equal(sha(voice), inputs.sound)
assert.equal(probe(videoFiles[2]).length, 1)
const per = 2000 * 2 * 2
const joined = Buffer.alloc(per * 164)
pcm(videoFiles[0]).copy(joined, 0, 12 * per, 56 * per)
pcm(videoFiles[1]).copy(joined, 44 * per, 0, 72 * per)
pcm(voice).copy(joined, 116 * per, 0, 48 * per)
const wave = pcm(mixed)
assert.equal(wave.length, joined.length)
const beforeWave = pcm(safe(dirname(local(draft.unpatched.file)), '편집음성.wav'))
assert.equal(beforeWave.length, wave.length)
let crossVersion = 0,
  maxGap = 0
let replaced = 0,
  other = 0,
  peak = 0
for (let i = 0; i < wave.length; i += 4) {
  if (beforeWave.readUInt32LE(i) !== joined.readUInt32LE(i)) {
    crossVersion++
    for (const side of [0, 2])
      maxGap = Math.max(maxGap, Math.abs(beforeWave.readInt16LE(i + side) - joined.readInt16LE(i + side)))
  }
  if (wave.readUInt32LE(i) !== beforeWave.readUInt32LE(i)) {
    if (i >= 64 * per && i < 112 * per) replaced++
    else {
      other++
      peak = Math.max(peak, Math.abs(wave.readInt16LE(i) - beforeWave.readInt16LE(i)))
    }
  }
}
out.sound = {
  crossVersion,
  maxGap,
  samplesPerChannel: wave.length / 4,
  start: 128000,
  end: 224000,
  outside: 232000,
  changedInside: replaced,
  changedOutside: other,
  maxOutsideDelta: peak,
}
assert.ok(maxGap <= 1, JSON.stringify(out.sound))
assert.ok(replaced > 30000)
assert.equal(other, 0, JSON.stringify(out.sound))
function correlation(ref, comp, start, end) {
  let aa = 0,
    bb = 0,
    ab = 0
  for (let k = start * per; k < end * per; k += 4) {
    const a = ref.readInt16LE(k),
      b = comp.readInt16LE(k)
    aa += a * a
    bb += b * b
    ab += a * b
  }
  return +(ab / Math.sqrt(aa * bb)).toFixed(6)
}
const originalPCM = pcm(local(draft.original.file))
const finalPCM = pcm(local(receipts.final.file))
const before = correlation(originalPCM, joined, 64, 112)
const after = correlation(finalPCM, wave, 64, 112)
const segments = [
  [0, 44],
  [44, 64],
  [64, 112],
  [116, 164],
].map(([start, end]) => correlation(finalPCM, wave, start, end))
out.sound.compressed = { before, after, segments }
assert.ok(segments.every((v) => v > 0.95) && before > 0.95, JSON.stringify(out.sound))
const clean = (s) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '')
const expectedText = clean(script.join(' '))
for (const [key, result, movie, line] of [
  ['before', draft.wrong, draft.original, expectedText.replace('좋습니다', '나쁩니다')],
  ['after', receipts.verify, receipts.final, expectedText],
]) {
  const stored = read(local(result.file))
  assert.equal(stored.movie, movie.hash)
  assert.equal(stored.transcript, result.transcript)
  assert.equal(clean(stored.script), expectedText)
  assert.equal(clean(stored.transcript), line)
  assert.equal(stored.matched, key === 'after')
  assert.equal(stored.characters, 22)
  assert.equal(stored.recognized, 22)
  out.transcript[key] = {
    characters: stored.characters,
    transcript: stored.transcript,
    matched: stored.matched,
    start: stored.start,
    expected: stored.expected,
    heard: stored.heard,
    movie: movie.hash,
    model: stored.model,
  }
}
assert.equal(draft.wrong.start, 11)
assert.equal(draft.wrong.heard, '나쁩')
assert.equal(draft.wrong.expected, '좋습')
assert.ok(!receipts.listen)

// Compare each decoded luma plane to the independently scaled source clips. The frame search
// is blind to the correct clip and timestamp, and only excludes the lower caption band.
function pixels(file, w, h, scale) {
  const filters = scale
    ? [
        '-vf',
        'scale=' +
          w +
          ':' +
          h +
          ':force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=' +
          w +
          ':' +
          h +
          ':(ow-iw)/2:(oh-ih)/2,format=yuv420p,extractplanes=y',
      ]
    : ['-vf', 'extractplanes=y']
  return ff(file, '-map', '0:v:0', '-an', ...filters, '-f', 'rawvideo')
}
function planes(file, w, h, scale) {
  const block = w * h
  const all = pixels(file, w, h, scale)
  assert.equal(all.length % block, 0)
  return Array.from({ length: all.length / block }, (_, i) => all.subarray(i * block, (i + 1) * block))
}
function diff(a, b, w, h, step) {
  let sum = 0,
    n = 0
  for (let row = 15; row < Math.floor(h * 0.6); row += step) {
    const lo = row * w + 4,
      hi = lo + w - 8
    for (let p = lo; p < hi; p += step) {
      sum += Math.abs(a[p] - b[p])
      n++
    }
  }
  return sum / n
}
function cues(a, b, w, h) {
  const ys = []
  let max = 0
  for (let i = Math.floor(h * 0.6); i < h - 4; i++) {
    let count = 0
    for (let p = i * w; p < (i + 1) * w; p++) {
      const delta = Math.abs(a[p] - b[p])
      if (delta >= 48) count++
      max = Math.max(max, delta)
    }
    if (count >= Math.ceil(w / 80)) ys.push(i)
  }
  assert.ok(ys.length > 16 && ys.at(-1) < (h * 1500) / 1920, 'Caption safety')
  const ranges = []
  for (const i of ys) {
    if (!ranges.length || i > ranges.at(-1)[1] + 3) ranges.push([i, i])
    else ranges.at(-1)[1] = i
  }
  return { start: ys[0], last: ys.at(-1), ranges, max }
}
function validateVideo(kind, record, w, h) {
  const file = local(record.file)
  const streams = probe(file)
  const [v, a] = streams
  assert.equal(streams.length, 2)
  assert.equal(v.codec_name, 'h264')
  assert.equal(v.avg_frame_rate, '24/1')
  assert.equal(Number(v.nb_read_frames), 164)
  assert.equal(v.width, w)
  assert.equal(v.height, h)
  assert.ok(Math.abs(Number(v.duration) - 164 / 24) < 0.00001)
  assert.equal(a.channels, 2)
  assert.equal(a.sample_rate, '48000')
  assert.equal(a.codec_name, 'aac')
  assert.ok(Math.abs(Number(a.duration) - 164 / 24) <= 1024 / 48000 + 0.0001)
  const refs = videoFiles.map((src) => planes(src, w, h, true))
  assert.deepEqual(
    refs.map((r) => r.length),
    [60, 72, 60]
  )
  const frames = planes(file, w, h, false)
  const scores = [],
    errors = [],
    bands = [],
    changes = []
  for (const [n, decoded] of frames.entries()) {
    const nearest = []
    for (const [i, source] of refs.entries()) {
      for (const [idx, plane] of source.entries()) {
        nearest.push({ i, idx, error: diff(decoded, plane, w, h, 8) })
      }
    }
    const shortlist = nearest.sort((a, b) => a.error - b.error).slice(0, 8)
    for (const candidate of shortlist)
      candidate.error = diff(decoded, refs[candidate.i][candidate.idx], w, h, 2)
    shortlist.sort((a, b) => a.error - b.error)
    const best = shortlist[0]
    const scene = n < 44 ? 0 : n < 116 ? 1 : 2
    const idx = n - expected[scene][2] + expected[scene][0]
    if (best.i !== scene || best.idx !== idx) errors.push({ n, scene, idx, best })
    if ([0, 43, 44, 115, 116, 163].includes(n)) changes.push([n, best.i, best.idx])
    scores.push(best.error)
    bands.push(cues(decoded, refs[scene][idx], w, h))
  }
  const samples = [15, 57, 127].map((i) => bands[i])
  const report = {
    streams,
    decoded: frames.length,
    boundaries: changes,
    errors: errors.length,
    maxMAE: +Math.max(...scores).toFixed(3),
    meanMAE: +(scores.reduce((a, b) => a + b, 0) / frames.length).toFixed(4),
    captions: {
      samples,
      lowest: Math.max(...bands.map((b) => b.last)),
      limit: (h * 1500) / 1920,
      threeLines: bands.filter((b) => b.ranges.length === 3).length,
    },
  }
  assert.equal(errors.length, 0, JSON.stringify(errors.slice(0, 5)))
  assert.ok(report.maxMAE < 5, JSON.stringify(report))
  assert.equal(report.captions.threeLines, 164, JSON.stringify(samples))
  out.video[kind] = report
}
validateVideo('preview', receipts.preview, 360, 640)
validateVideo('final', receipts.final, 480, 854)

const extra = report('editextra')
const { quiet, wide, mix } = extra
for (const [kind, r, dimensions] of [
  ['quiet', quiet, [480, 480, 24]],
  ['wide', wide, [854, 480, 50]],
  ['mix', mix, null],
]) {
  const file = local(r.file)
  assert.equal(sha(file), r.hash)
  const index = safe(dirname(file), '파일목록.json')
  assert.equal(sha(index), r.manifest.hash)
  for (const [name, e] of Object.entries(read(index))) assert.equal(sha(safe(dirname(file), name)), e.sha256)
  if (!dimensions) continue
  const [v, a] = probe(file)
  assert.deepEqual([v.width, v.height, Number(v.nb_read_frames)], dimensions)
  assert.equal(v.avg_frame_rate, '24/1')
  assert.ok(Math.abs(Number(a.duration) - dimensions[2] / 24) < 1025 / 48000)
  out.video[kind] = {
    width: v.width,
    height: v.height,
    frames: Number(v.nb_read_frames),
    audioSec: Number(a.duration),
    captions: r.captions,
  }
}
assert.deepEqual(quiet.captions, [])
assert.equal(quiet.maxSilence, 1)
assert.ok(pcm(local(quiet.file)).every((n) => n === 0))
assert.deepEqual(wide.captions, ['자막.ja.srt'])
const sub = readFileSync(safe(dirname(local(wide.file)), wide.captions[0]), 'utf8')
assert.equal(sub.trim().replaceAll('\r\n', '\n'), '1\n00:00:00,042 --> 00:00:02,042\nまた明日。')
const actual = pcm(safe(dirname(local(mix.file)), '편집음성.wav'))
assert.equal(actual.length, 50 * per)
const rec = pcm(voice)
const ref = Buffer.alloc(actual.length)
rec.copy(ref, per, 0, 48 * per)
for (let frame = 0; frame < 144; frame++) {
  for (const p of [2000 + frame, 98000 - frame - 1]) {
    for (const i of [p * 4, p * 4 + 2])
      ref.writeInt16LE(Math.trunc((ref.readInt16LE(i) * Math.floor((100 * frame) / 144)) / 100), i)
  }
}
assert.ok(actual.equals(ref), '녹음 선택 영역 및 앞뒤 무음')
const decoded = planes(local(wide.file), 854, 480, false)
const refs = videoFiles.map((f) => planes(f, 854, 480, true))
const wideDiff = decoded.map((v, i) =>
  diff(v, i === 0 ? refs[0][12] : i === 49 ? refs[1][71] : refs[2][i - 1], 854, 480, 3)
)
assert.ok(Math.max(...wideDiff) < 3)
out.video.wide.maxMAE = +Math.max(...wideDiff).toFixed(4)
out.sound.recorded = {
  pairs: actual.length / 4,
  changedOutside: 0,
  start: 2000,
  end: 98000,
  fadeSamples: 144,
  exact: actual.equals(ref),
}

// Re-read the written files and database without using the application's data-access layer.
const dir = dirname(local(receipts.evidence.file))
const artifact = (name) => read(safe(dir, name + '.json'))
const ledger = artifact('제작_이력')
const cuts = artifact('편집_타임라인').cuts
const sources = artifact('시트와_프리비즈')
const versions = artifact('발행판과_변경점')
const docs = artifact('기획과_대본')
const outputs = artifact('출력과_대사')
const verdicts = artifact('모델과_검수')
const md = readFileSync(local(receipts.evidence.file), 'utf8')
assert.match(md, /직접 청취 · 미확인/)
assert.match(md, /자동 전사와 대본 · 일치/)
assert.ok(md.includes(receipts.final.hash))
assert.equal(readdirSync(dir).filter((f) => !f.startsWith('.')).length, 9)
for (const file of readdirSync(dir).filter((f) => !f.startsWith('.'))) {
  const body = readFileSync(safe(dir, file), 'utf8')
  assert.doesNotMatch(
    body,
    /\/Users\/|\/private\/|file:\/\/|(?:BEGIN .*PRIVATE KEY)|(?:Bearer )|(?:api_key)|\.env\b|(?:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/iu
  )
}
assert.equal(outputs.listen, null)
for (const key of ['preview', 'exchange', 'final', 'verify'])
  assert.equal(outputs[key].hash, receipts[key].hash)
assert.equal(docs.length, 2)
for (const r of docs) {
  assert.equal(hash(r.text), r.sha256)
  assert.equal(sha(local(r.file)), r.sha256)
}
const rows = sql('select * from prompt_versions')
assert.equal(versions.length, 4)
assert.equal(rows.length, 4)
assert.equal(versions.filter((p) => p.parent).length, 1)
for (const v of versions) {
  const row = rows.find((p) => p.id === v.id)
  assert.ok(v.verified && row)
  assert.equal(row.raw_text, v.raw)
  assert.equal(row.scene_id, v.scene)
  assert.equal(sha(local(v.file)), v.sha256)
  assert.deepEqual(v.delta, JSON.parse(row.diff_from_parent_json))
  assert.equal(v.parent, row.parent_version_id)
  assert.equal(v.model, row.target_model)
}
const takes = sql('select * from takes')
assert.equal(takes.length, 3)
assert.equal(cuts.length, 3)
assert.equal(sources.length, 3)
assert.equal(verdicts.length, 3)
for (const [i, cut] of cuts.entries()) {
  const take = takes.find((t) => t.id === cut.take)
  const s = sources.find((v) => v.take === cut.take)
  const r = verdicts.find((v) => v.take === cut.take)
  assert.deepEqual(cut.clip, order[i])
  assert.equal(cut.offset, expected[i][2])
  assert.equal(cut.frames, expected[i][1] - expected[i][0])
  assert.equal(take.is_locked, 1)
  assert.equal(take.qa_status, 'passed')
  assert.equal(take.locked_sha256, sha(local(cut.file)))
  assert.equal(take.locked_sha256, cut.sha256)
  assert.equal(take.file_sha256, inputs.movies[i].hash)
  assert.equal(take.prompt_version_id, cut.version)
  assert.equal(take.scene_id, cut.scene)
  assert.equal(take.locked_at, r.lockedAt)
  assert.equal(r.review.proof, s.proof)
  assert.equal(r.model, rows.find((p) => p.id === cut.version).target_model)
  assert.equal(s.previs.frames, [60, 72, 60][i])
  assert.ok(s.previs.recorded)
  assert.equal(sha(local(s.previs.file)), s.previs.sha256)
  assert.equal(s.sheets.length, 3)
  for (const sheet of s.sheets) {
    assert.ok(sheet.approved && sheet.recorded)
    assert.equal(sha(safe(assets, sheet.file)), sheet.sha256)
  }
}
const journal = sql(
  'select id,step_no as step,actor,event_type as kind,target_id as target,summary_ko as summary,artifact_sha256 as hash,created_at as time,project_id from audit_events order by id'
)
const evt = journal.find((e) => e.kind === 'copyright_exported' && e.hash === receipts.evidence.hash)
assert.ok(evt)
const prior = journal.filter(
  (e) =>
    e.project_id === evt.project_id &&
    e.id < evt.id &&
    !['backup_restored', 'calendar_changed'].includes(e.kind)
)
assert.deepEqual(
  ledger,
  prior.map(({ project_id, ...e }) => e)
)
assert.equal(ledger.length, receipts.evidence.events)
for (const result of [
  draft.original,
  draft.wrong,
  receipts.final,
  receipts.verify,
  receipts.preview,
  receipts.exchange,
]) {
  assert.ok(ledger.some((e) => e.hash === result.hash && e.target === result.file))
}
out.evidence = {
  count: 9,
  artifacts: receipts.evidence.manifest.count,
  events: ledger.length,
  documents: docs.length,
  versions: versions.length,
  locks: takes.length,
  refs: sources.flatMap((s) => s.sheets).length,
  previews: sources.length,
  privacyScan: true,
  listen: outputs.listen,
  matched: outputs.verify.matched,
}

const schedule = report('editschedule')
const restart = report('editrestart')
assert.deepEqual(sql('pragma integrity_check'), [{ integrity_check: 'ok' }])
assert.deepEqual(sql('pragma foreign_key_check'), [])
const backups = sql('select * from backup_snapshots order by rowid')
const records = backups.map((b) => {
  const file = safe(safe(base, '백업'), b.id + '.json')
  assert.equal(realpathSync(b.snapshot_path), file)
  assert.equal(statSync(file).size, b.size_bytes)
  assert.equal(sha(file), b.sha256)
  const v = read(file)
  assert.equal(v.format, 1)
  assert.equal(v.profile, b.profile_id)
  assert.equal(v.project, evt.project_id)
  assert.deepEqual(Object.keys(v).sort(), ['body', 'events', 'format', 'profile', 'project', 'title'])
  assert.equal(v.events.length, 1)
  return {
    kind: b.id.split('_')[1],
    status: v.events[0].status,
    frames: v.body.timeline.clips.reduce((n, c) => n + c.end - c.start, 0),
  }
})
assert.equal(records.length, 11)
assert.equal(restart.records, 11)
assert.deepEqual(
  records.map((b) => b.frames),
  [164, 164, 164, 158, 158, 158, 164, 164, 158, 158, 164]
)
assert.deepEqual(records.map((b) => b.status[0]).join(''), 'spccccssccs')
assert.equal(records.filter((r) => r.kind === 'manual').length, 1)
assert.equal(records.filter((r) => r.kind === 'auto').length, 7)
assert.equal(records.filter((r) => r.kind === 'before').length, 3)
const restored = journal.filter((e) => e.kind === 'backup_restored')
assert.equal(restored.length, 3)
for (const e of restored) assert.ok(backups.some((b) => b.sha256 === e.hash && b.id === e.target))
const current = sql("select v,rev from docs where k='production'")[0]
assert.deepEqual(JSON.parse(current.v).timeline, cooked.timeline)
const dates = sql('select * from calendar_events')
assert.equal(dates.length, 1)
assert.equal(dates[0].title, '파도 우체국 첫 공개')
assert.equal(dates[0].status, 'scheduled')
assert.equal(dates[0].project_id, evt.project_id)
assert.equal(dates[0].profile_id, backups[0].profile_id)
assert.equal(dates[0].id, schedule.agenda.id)
assert.equal(dates[0].scheduled_at, new Date(2031, 1, 2, 19, 20).getTime())
for (const k of Object.keys(receipts)) assert.equal(restart.delivery[k].hash, receipts[k].hash)
assert.ok(!restart.delivery.listen)
out.storage = {
  integrity: true,
  foreignKeyIssues: 0,
  events: journal.length,
  editRev: current.rev,
  backups: records,
  restores: restored.length,
  scheduled: dates[0].scheduled_at,
  outputs: Object.keys(receipts),
}

out.playback = {}
for (const kind of ['preview', 'final']) {
  const timeline = cooked.checks.find((c) => c.label === kind + ' 두 경계와 양끝 탐색').details
  assert.deepEqual(
    timeline.map((t) => t[0]),
    [0, 43, 44, 115, 116, 163]
  )
  const maxError = Math.max(...timeline.map(([n, at]) => Math.abs(at * 24 - n)))
  assert.ok(maxError < 1)
  const stream = cooked.native[kind]
  assert.ok(stream.some(([type]) => type === 'playing'))
  assert.ok(stream.some(([type, at]) => type === 'pause' && at > 0.4))
  out.playback[kind] = {
    frames: timeline.map((t) => t[0]),
    maxErrorFrames: +maxError.toFixed(4),
    positions: timeline.map((t) => t[1]),
    playing: true,
  }
}
const layout = cooked.layout[0]
for (const key of ['overlap', 'reverse', 'orphan', 'align']) assert.equal(layout.measures[key], 0)
assert.equal(layout.measures.nodes, 21)
assert.equal(layout.measures.edges, 18)
assert.equal(layout.measures.rows, 3)
out.board = layout.measures
out.coverage = { checks: 0, captures: 0, sizes: {}, scenarios: {} }
for (const name of [
  'create',
  'editprep',
  'editlock',
  'editextra',
  'editmovie',
  'editcheck',
  'editschedule',
  'editrestart',
  'editguards',
]) {
  const r = report(name)
  assert.ok(r.ok && r.background && r.checks.length)
  assert.deepEqual(r.errors, [])
  const summary = { checks: r.checks.length, captures: r.screens.length, ms: r.timing.total }
  if (name === 'create') {
    out.setup = summary
    continue
  }
  out.coverage.checks += summary.checks
  out.coverage.captures += summary.captures
  out.coverage.scenarios[name] = summary
  for (const s of r.screens) {
    assert.deepEqual(s.outer, [0, 0])
    assert.deepEqual(s.overflow, [])
    const shot = readFileSync(safe(base, s.label + '.png'))
    const w = shot.readUInt32BE(16),
      h = shot.readUInt32BE(20)
    assert.ok(w >= s.window[0] && h >= s.window[1])
    if (!['preview_1440', 'edit_1280', 'final_1280'].includes(s.label)) continue
    const size = [s.left[2], s.stage[2], s.right[2]]
    assert.deepEqual(size, s.window[0] === 1280 ? [48, 912, 320] : [240, 880, 320])
    out.coverage.sizes[s.window.join('x')] = size
  }
}
assert.equal(Object.keys(out.coverage.sizes).length, 2)
const exchange = read(safe(root, '4단계/외부임포트-' + run + '.json'))
assert.equal(exchange.run, run)
assert.deepEqual(exchange.readers.otio_json, exchange.readers.fcpx_xml)
assert.deepEqual(
  exchange.readers.otio_json.Video.map((v) => v.sha256),
  videoFiles.map(sha)
)
assert.equal(exchange.readers.otio_json.Audio[0].sha256, sha(mixed))
out.exchange = exchange
out.elapsed = { before: draft.timings, after: cooked.timings }
console.log(JSON.stringify(out, null, 2))
