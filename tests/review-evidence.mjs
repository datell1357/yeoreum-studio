// Read only the app's private QA folder. Decode source media again with system FFmpeg.
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { readFileSync, realpathSync, readdirSync, statSync } from 'node:fs'
import { checkBoard, makeBoard } from '../src/production/board.ts'
import { sha, paths, read } from './review-assets.mjs'
import assert from 'node:assert/strict'
const run = process.argv[2]
const { root, work, preview, wiki, inbox, db, assets } = paths(run)
const exe = (cmd, args) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 4 << 20, timeout: 45000 }).trim()
const sql = (q) => JSON.parse(exe('sqlite3', ['-readonly', '-json', db, q]) || '[]')
function file(base, path) {
  const f = realpathSync(join(base, path))
  assert.ok(f.startsWith(realpathSync(base) + '/'))
  return f
}
function digest(f) {
  return sha(readFileSync(f))
}

function decode(path, isPng, edge) {
  const input = isPng
    ? ['-start_number', '0', '-framerate', '24', '-i', path]
    : [
        '-i',
        path,
        '-vf',
        'setpts=PTS-STARTPTS,fps=24,scale=' +
          edge +
          ':' +
          edge +
          ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
      ]
  return execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-v',
      'error',
      '-threads',
      '1',
      '-cpucount',
      '1',
      '-filter_threads',
      '1',
      ...input,
      '-map',
      '0:v:0',
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-c:v',
      'rawvideo',
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 52 << 20, timeout: 45000 }
  )
}
function dimensions(f) {
  const b = readFileSync(f)
  return [b.readUInt32BE(16), b.readUInt32BE(20)]
}
function pixels(dir, k, src, edge = 576) {
  const requested = decode(src, false, edge)
  const actual = decode(join(dir, k + '%05d.png'), true, edge)
  const [width, height] = dimensions(file(dir, k + '00000.png'))
  const stride = width * height * 3
  assert.equal(actual.length, requested.length)
  const count = actual.length / stride
  assert.ok(count > 0 && Number.isInteger(count))
  let maxError = 0,
    maxMean = 0,
    ambiguous = 0
  const unique = new Set()
  for (let i = 0; i < count; i++) {
    const offset = i * stride
    const a = actual.subarray(offset, offset + stride)
    unique.add(sha(a))
    // Test every candidate, not just the expected timestamp. Resolve near-ties with all pixels.
    const distance = (index, step) => {
      const start = index * stride
      let delta = 0
      for (let p = 0; p < stride; p += step) delta += Math.abs(a[p] - requested[start + p])
      return delta / Math.ceil(stride / step)
    }
    const rank = Array.from({ length: count }, (_, j) => ({ frame: j, delta: distance(j, 97) })).sort(
      (a, b) => a.delta - b.delta
    )
    const contenders = rank.filter((x) => x.delta <= rank[0].delta + 0.2)
    for (const x of contenders) x.delta = distance(x.frame, 1)
    contenders.sort((a, b) => a.delta - b.delta)
    const nearest = contenders[0]
    if (contenders[1]?.delta === nearest.delta) ambiguous++
    maxMean = Math.max(maxMean, distance(i, 1))
    maxError = Math.max(maxError, Math.abs(nearest.frame - i))
  }
  return { count, unique: unique.size, maxError, ambiguous, maxMean: +maxMean.toFixed(5) }
}
const load = (key) => read(file(root, key + '.json'))
const review = load('review')
const takes = sql(
  'SELECT t.*,v.version_no,v.preflight_report_json FROM takes t JOIN prompt_versions v ON v.id=t.prompt_version_id ORDER BY t.rowid'
)
const graph = sql('SELECT graph_json,layout_verified FROM canvas_boards')
assert.equal(graph.length, 1)
assert.equal(graph[0].layout_verified, 1)
const board = JSON.parse(graph[0].graph_json)
const [production] = sql("SELECT v FROM docs WHERE k='production'")
assert.deepEqual(board, makeBoard(JSON.parse(production.v)))
const layout = { nodes: board.nodes.length, edges: board.edges.length, ...checkBoard(board) }
assert.ok(layout.valid)
const original = takes[0]
const clip = file(work, original.file_rel_path)
const evidence = join(work, '05_검수')
function proof(take) {
  const [row] = sql("SELECT v FROM docs WHERE k='proof/" + take.id + "'")
  const latest = JSON.parse(row.v)
  assert.equal(latest.id, take.id)
  const dir = file(work, latest.folder)
  assert.equal(dirname(dir), realpathSync(evidence))
  assert.equal(digest(file(dir, 'frames.json')), latest.proof)
  const m = read(file(dir, 'frames.json'))
  assert.equal(m.source, take.file_sha256)
  assert.equal(m.version, take.prompt_version_id)
  const hashes = (k) =>
    m[k].map((hash, i) => {
      assert.equal(digest(file(dir, k + String(i).padStart(5, '0') + '.png')), hash)
      return hash
    })
  return { dir, a: hashes('a'), b: hashes('b'), s: hashes('s') }
}

const primary = proof(original)
assert.equal(digest(clip), original.file_sha256)
const trace = {}
trace.first = [
  pixels(primary.dir, 'a', preview),
  pixels(primary.dir, 'b', clip),
  pixels(primary.dir, 's', clip, 144),
]
console.log('실제 원본 재디코딩', trace.first)

const restart = load('reviewrestart')
const sync = load('recheck')
const checks = {}
for (const key of [
  'create',
  'stage',
  'sheets',
  'restore',
  'bridge',
  'review',
  'reviewrestart',
  'recheck',
  'modes',
  'disarmed',
]) {
  const t = load(key)
  assert.ok(t.ok && t.background, key + ' ' + t.failure)
  assert.deepEqual(t.errors, [])
  assert.ok(t.screens.every((s) => s.outer.every((n) => n === 0)))
  for (const s of t.screens) assert.ok(statSync(file(root, s.label + '.png')).size > 5000)
  checks[key] = t.checks.length
}
assert.equal(takes.length, 4)
for (const t of takes)
  assert.equal(digest(file(t.media_kind === 'video' ? work : assets, t.file_rel_path)), t.file_sha256)
const child = proof(takes[2])
const childFile = file(work, takes[2].file_rel_path)
const childTime = JSON.parse(
  exe('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=avg_frame_rate,nb_frames,start_time',
    '-of',
    'json',
    childFile,
  ])
).streams[0]
assert.equal(childTime.avg_frame_rate, '30/1')
assert.ok(+childTime.start_time > 0)
assert.equal(child.b.length, 42)
trace.second = [
  pixels(child.dir, 'a', preview),
  pixels(child.dir, 'b', childFile),
  pixels(child.dir, 's', childFile, 144),
]
for (const x of [...trace.first, ...trace.second]) {
  assert.ok(x.maxMean < 1 && x.maxError <= 1 && x.ambiguous === 0, JSON.stringify(x))
  assert.equal(x.unique, x.count)
}
function compare(stream, proof) {
  let max = 0
  for (const { at, index, sha } of stream) {
    const a = proof.a.indexOf(sha[0]),
      b = proof.b.indexOf(sha[1])
    assert.ok(a >= 0 && b >= 0)
    assert.deepEqual(index, [at, at])
    max = Math.max(max, Math.abs(a - b), Math.abs(a - at), Math.abs(b - at))
  }
  assert.ok(max <= 1)
  return { samples: stream.length, max }
}
assert.deepEqual(
  sync.playback.map((e) => e.at),
  Array.from({ length: 72 }, (_, i) => i)
)
assert.equal(restart.short.at, child.b.length - 1)
assert.equal(review.seeks.length, 9)
assert.ok(sync.visible.length >= 65)
const stats = {
  play: compare(sync.playback, primary),
  decoded: compare(sync.visible, primary),
  seek: compare(review.seeks, primary),
  last: compare([restart.short], child),
}
const steps = sync.playback.map((r) => r.time)
const elapsed = steps.at(-1) - steps[0]
const sampleCounts = {}
for (const [name, rows] of Object.entries(review.strips)) {
  const indices = Object.keys(rows).map(Number)
  assert.deepEqual(
    indices,
    Array.from({ length: name === 'full' ? 72 : 30 }, (_, i) =>
      name === 'full' ? i : Math.round((24 * i) / 10)
    )
  )
  for (const n of indices) assert.equal(rows[n], primary.s[n])
  sampleCounts[name] = indices.length
}
assert.deepEqual(sampleCounts, { full: 72, tenths: 30 })
assert.equal(original.locked_sha256, original.file_sha256)
assert.equal(original.is_locked, 1)
assert.equal(original.qa_status, 'passed')
assert.equal(JSON.parse(original.qa_scores_json).notes[0].frame, 37)
assert.equal(takes[2].parent_take_id, original.id)
assert.equal(takes[3].parent_take_id, null)
assert.equal(takes[3].lineage_kind, 'fresh_root')
const events = sql(
  "SELECT actor,artifact_sha256,payload_json FROM audit_events WHERE event_type='take_locked' ORDER BY id"
)
assert.ok(events.every((e) => e.actor === 'human' && e.artifact_sha256 === original.locked_sha256))
assert.deepEqual(
  events.map((e) => JSON.parse(e.payload_json).unlock),
  [false, true, false]
)
for (const a of sql(
  "SELECT payload_json,artifact_sha256 FROM audit_events WHERE event_type='take_reviewed'"
)) {
  const receipt = JSON.parse(a.payload_json)
  const src = file(work, receipt.file)
  assert.equal(digest(src), a.artifact_sha256)
  const body = read(src)
  assert.equal(body.review.proof, receipt.scores.proof)
  const dir = file(work, body.frames.folder)
  assert.equal(digest(file(dir, 'frames.json')), body.review.proof)
  assert.equal(body.review.status, receipt.status)
}
const feedback = sql('SELECT * FROM pending_feedback')
const approvals = feedback.filter((a) => a.approval_state === 'approved')
assert.equal(approvals.length, 3)
assert.equal(feedback.filter((a) => a.approval_state === 'dismissed').length, 1)
assert.equal(feedback.filter((a) => a.approval_state === 'pending').length, 3)
assert.equal(approvals.filter((a) => a.kind === 'rule_candidate').length, 1)
let entries = 0
for (const entry of approvals) {
  const targets = JSON.parse(entry.target_files_json)
  assert.equal(targets.length, entry.kind === 'rule_candidate' ? 1 : 2)
  for (const target of targets) {
    const raw = readFileSync(file(target === '상태.md' ? work : wiki, target), 'utf8')
    assert.equal(raw.split('<!-- studio-feedback ' + entry.id + ' -->').length, 2)
    const record = raw.split('\n').find((l) => l.includes(entry.id))
    assert.ok(record.includes('등대파랑검수') && record.includes(entry.summary_ko))
    assert.doesNotMatch(raw, /보류문장물비늘|제외문장모래색/)
    entries++
  }
}
assert.equal(entries, 5)
assert.equal(
  sql("SELECT count(*) n FROM audit_events WHERE event_type='feedback_approved' AND actor='human'")[0].n,
  3
)
assert.deepEqual(load('disarmed').ledger, { spent: '6', cap: '9', remaining: '3', mode: 'manual' })
assert.equal(load('modes').ledger.mode, 'unattended')
const browser = load('browser')
assert.deepEqual(browser.downloads, { began: 2, finished: 2, matched: true })
assert.deepEqual(browser.traffic, ['video', 'image'])
assert.deepEqual(browser.tests, [
  'draft',
  'conflict',
  'mixed',
  'files',
  'login',
  'prior',
  'unrelated',
  'different-form',
  'otp',
])
assert.deepEqual(browser.siteProbes, ['capcut', 'dreamina', 'gemini', 'higgsfield', 'xbrush'])
assert.ok(browser.offscreen)
for (const phase of ['waiting', 'done']) {
  const pic = browser[phase]
  assert.ok(pic.safe && !pic.overflow)
  assert.equal(pic.sha, digest(file(root, 'popup_' + phase + '.png')))
}
assert.equal(browser.rounds.length, 2)
for (const [i, r] of browser.rounds.entries()) {
  const { events } = r
  assert.equal(events.generate + events.buy + events.enter + events.submit, 0)
  assert.deepEqual([events.input, events.attach], [1, 1])
  assert.equal(r.files.length, 3)
  const f = browser.files[i]
  assert.ok(f.unrelatedUntouched && f.inboxFiles === 0 && f.sha === takes[i].file_sha256)
}
assert.deepEqual(readdirSync(inbox), ['무관한_자료.txt'])
assert.deepEqual(sql('PRAGMA integrity_check'), [{ integrity_check: 'ok' }])
assert.deepEqual(sql('PRAGMA foreign_key_check'), [])
console.log(
  JSON.stringify(
    {
      run,
      checks,
      stats,
      sampleCounts,
      elapsed,
      childTime,
      trace,
      entries,
      probe: browser.siteProbes,
      layout,
      refused: browser.tests,
      downloads: browser.downloads,
      bridge: browser.rounds.map((x) => x.events),
      budget: load('modes').ledger,
      start: load('disarmed').ledger,
    },
    null,
    2
  )
)
