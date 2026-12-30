// 공식 CLI의 새 시험 프로젝트와 이 시험에서 저장한 작품만 대상으로 삼는다. 활성 세션 자동 선택, 계정·생성·게시 명령은 사용하지 않는다.
import fs from 'node:fs'
import { join, basename, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { fresh, root, take, hash, save, plain, cli, evidence } from './competitor-local.mjs'

// 한 번에 한 프로젝트만 실행한다. --next도 직전 회차 완료 후 다음 한 건으로 제한한다.
const [task, selection] = process.argv.slice(2)
assert.equal(process.argv.length, 4)
function nextTrial(again = false) {
  const completed = fs
    .readdirSync(evidence)
    .filter((f) => (again ? /^PA[1-5]-[a-zA-Z0-9]{6}$/ : /^SA[1-5]-[a-zA-Z0-9]{6}$/).test(f))
    .sort()
  completed.forEach((f, i) => {
    assert.equal(Number(f[2]), i + 1)
    const receipt = JSON.parse(fs.readFileSync(plain(join(evidence, f, 'receipt.json'))))
    assert(receipt.passed && receipt.intact && receipt.saves === (again ? 1 : 2))
  })
  return String(completed.length + 1)
}
const replay = task === 'replay'
const index = selection === '--next' ? nextTrial(replay) : selection
assert((task === 'A' || replay) && /^[0-5]$/.test(index))
if (index !== '0') assert.equal(index, nextTrial(replay))
function previous() {
  assert(index !== '0' && nextTrial() === '6')
  const folder = fs
    .readdirSync(evidence)
    .find((f) => f.startsWith('SA' + index + '-') && /^SA[1-5]-[a-zA-Z0-9]{6}$/.test(f))
  const read = (n) => JSON.parse(fs.readFileSync(plain(join(evidence, folder, n + '.json'))))
  const r = read('receipt')
  assert(r.index === index && r.title === '여름 7단계 ' + folder && r.passed && r.intact && r.saves === 2)
  assert.deepEqual(
    r.inputs.map((x) => x.sha256),
    inputs.map(hash)
  )
  const last = read('open1')
  assert.match(last.project, /^[a-f0-9-]{36}$/i)
  assert.equal(read('open0').project, last.project)
  assert.deepEqual(read('save2'), { project: last.project, closed: last.session, saved: true })
  return last.project
}
const inputs = ['인사 & 손짓.mp4', '오늘 날씨.mp4', '다음 약속.mp4'].map((n) => take('s4cmp30', n))
const expected = JSON.parse(fs.readFileSync(join(root, '_검수/앱-P3-s4cmp30/입력자료.json'))).movies
assert.deepEqual(
  inputs.map(hash),
  expected.map((m) => m.hash)
)
const selected = replay ? previous() : undefined
const dir = fresh(replay ? 'PA' : 'S' + task, index)
const title = '여름 7단계 ' + basename(dir)
const purpose = '로컬 3컷 164프레임 편집과 구간 자막 저장·출력 시험. 외부 전송·과금·생성·게시 없음.'
const tc = (n) =>
  '00:00:' + String(Math.floor(n / 24)).padStart(2, '0') + ':' + String(n % 24).padStart(2, '0')
const meta = {
  task,
  index,
  title,
  started: new Date().toISOString(),
  steps: [],
  saves: 0,
  inputs: inputs.map((p) => ({ file: relative(root, p), sha256: hash(p) })),
  outputs: [],
  passed: false,
}
const notes = (name, obj) => save(join(dir, name + '.json'), obj)
// 공식 CLI가 macOS 기본 위치에서 백그라운드 앱을 찾게 한다. 이전 세션과 인증 환경은 물려주지 않는다.
const env = { SHOTY_OUT_DIR: dir, OMP_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1' }
for (const key of [
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'PATH',
  'LANG',
  'LC_CTYPE',
  '__CF_USER_TEXT_ENCODING',
]) {
  if (process.env[key]) env[key] = process.env[key]
}
meta.launch = 'official-default'
let session,
  project = selected
function request(args, action) {
  if (replay) assert(args[0] !== 'new' && project === selected)
  if (['new', 'open'].includes(args[0])) {
    assert(!session && (args[0] === 'new' ? !project : project && args[1] === project))
  } else assert(session && project)
  const start = performance.now()
  const p = spawnSync('/usr/bin/nice', ['-n', '12', plain(cli.shoty), ...args], {
    cwd: dir,
    env: session ? { ...env, SHOTY_SESSION: session } : env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 4 << 20,
  })
  const entry = { action, ms: +(performance.now() - start).toFixed(2), exit: p.status, signal: p.signal }
  meta.steps.push(entry)
  let v
  try {
    v = JSON.parse(p.stdout)
  } catch {
    v = { error: p.error?.code || p.stderr || 'CLI 응답 없음' }
  }
  if (v.status === 'waiting_for_approval') return v
  if (p.status !== 0 || !v.ok || v.result?.isError || v.result?.error) {
    const message = String(v.error || v.result?.error || v.status || 'CLI 거절')
    entry.reason = message
      .replaceAll(root, '.')
      .replace(/\/Users\/[^\s"]+/gu, '[local]')
      .slice(0, 240)
    throw Error(action + ' ' + entry.reason)
  }
  return v
}
function openOwn() {
  const args = project ? ['open', project] : ['new', title, '--size', '480x854', '--fps', '24']
  const response = request([...args, '--purpose', purpose], args[0])
  assert(
    response.ok && /^[a-f0-9]{32}$/i.test(response.session_id) && /^[a-f0-9-]{36}$/i.test(response.project_id)
  )
  if (project) assert.equal(response.project_id, project)
  project = response.project_id
  session = response.session_id
  save(join(dir, 'open' + meta.saves + '.json'), { project, session })
  const file = join(dir, 'session-' + session + '-briefing.md')
  assert.equal(plain(response.briefing).normalize('NFC'), file.normalize('NFC'))
  const brief = fs.readFileSync(file, 'utf8')
  assert(brief.includes(project) && /width: 480[\s\S]*?height: 854[\s\S]*?fps: 24/.test(brief))
}
function closeOwn() {
  if (!session) return
  const id = session
  const v = request(['close', '--summary', title + ' 로컬 편집 시험 저장'], 'close')
  assert.equal(v.closed, id)
  session = undefined
  assert.equal(v.saved, true)
  notes('save' + ++meta.saves, { project, closed: id, saved: v.saved })
}
const local = new Set(['import_media', 'create_clips', 'add_caption', 'export_sequence'])
const readOnly = new Set(['get_timeline_clips', 'list_media_bin', 'list_captions', 'get_export_status'])
function act(name, body = {}) {
  if (replay) assert(readOnly.has(name) || name === 'export_sequence')
  assert(local.has(name) || readOnly.has(name))
  if (name === 'import_media') assert.deepEqual(body.paths, inputs)
  if (name === 'export_sequence') {
    assert(['base.mp4', 'caption.mp4'].map((n) => join(dir, n)).includes(body.output_path))
    assert(!fs.existsSync(body.output_path))
  }
  const invoke = () => request(['call', name, JSON.stringify(body)], name)
  let response = invoke()
  if (response.status === 'waiting_for_approval') {
    assert(local.has(name) && response.about?.startsWith(name + ' needs approval'))
    assert.match(response.card, /^local:a-[a-f0-9-]{36}:local-[a-f0-9-]{36}$/i)
    assert.equal(response.card, response.result?.card)
    assert(request(['approve', response.card], 'approve-' + name).ok)
    response = invoke()
  }
  assert(response.ok && response.status !== 'waiting_for_approval')
  return response.result ?? response
}
const cuts = [
  [0, 12, 56, 0],
  [1, 0, 72, 44],
  [2, 0, 48, 116],
]
function checkTimeline(label, withCue) {
  const clips = act('get_timeline_clips').clips
  const cues = act('list_captions')
  notes(label, { clips, cues })
  assert.equal(clips.length, cuts.length)
  cuts.forEach(([media, start, end, at], i) => {
    const c = clips[i]
    assert.equal(c.name.normalize('NFC'), basename(inputs[media]))
    assert.deepEqual([c.start_tc, c.end_tc], [tc(at), tc(at + end - start)])
  })
  if (withCue) {
    const list = cues.documents.flatMap((doc) => doc.cues)
    assert.deepEqual(
      list.map((c) => [c.text.normalize('NFC'), Math.round(24 * c.start_sec), Math.round(24 * c.end_sec)]),
      [['한 구절만', 60, 80]]
    )
  } else assert.equal(cues.cue_count, 0)
}
function output(label) {
  const target = join(dir, label + '.mp4')
  const start = performance.now()
  const begin = act('export_sequence', { request_id: basename(dir) + '-' + label, output_path: target })
  assert(begin.job_id && begin.output_path?.normalize('NFC') === target.normalize('NFC'))
  const result = act('get_export_status', { job_id: begin.job_id, wait_for_completion: true })
  if (replay) meta.exportMs = +(performance.now() - start).toFixed(2)
  notes('export-' + label, {
    status: result.status,
    checks: result.self_review?.unchecked,
    warnings: result.self_review?.notes,
    defects: result.edit_defects,
    loudness: result.loudness,
  })
  assert.equal(result.status.type, 'completed')
  assert.equal(result.job_id, begin.job_id)
  meta.outputs.push({ label, sha256: hash(target), bytes: fs.statSync(target).size })
}
function build() {
  const available = request(['tools'], 'tools').tools
  notes(
    'local-tools',
    available.filter((t) =>
      /^(?:export_|.*_caption|add_track|set_clip_transform|create_sequence|.*interchange|.*otio|.*xml|.*_srt)/i.test(
        t.name
      )
    )
  )
  assert.equal(act('get_timeline_clips').total, 0)
  assert.equal(act('list_media_bin').total, 0)
  const loaded = act('import_media', { paths: inputs })
  assert.equal(loaded.failures.length, 0)
  assert.equal(loaded.imported.length, inputs.length)
  const items = cuts.map(([i, start, end, at]) => ({
    media: basename(inputs[i]),
    track: 'V1',
    at: tc(at),
    source_range: { start: tc(start), end: tc(end) },
  }))
  notes('plan', items)
  act('create_clips', { items })
  checkTimeline('plain', false)
  output('base')
  act('add_caption', { text: '한 구절만', start_tc: tc(60), end_tc: tc(80) })
  checkTimeline('saved', true)
  closeOwn()
  openOwn()
}
try {
  openOwn()
  if (!replay) build()
  checkTimeline('reopened', true)
  output('caption')
  closeOwn()
  meta.passed = true
} catch (e) {
  meta.failure = e.message.replaceAll(root, '.').slice(0, 350)
  console.error(meta.failure)
  process.exitCode = 1
} finally {
  try {
    if (session && meta.steps.at(-1)?.action !== 'close') closeOwn()
  } finally {
    meta.ended = new Date().toISOString()
    meta.intact = inputs.every((p, i) => hash(p) === meta.inputs[i].sha256)
    notes('receipt', meta)
    console.log(
      basename(dir),
      'complete',
      meta.passed,
      'saves',
      meta.saves,
      'outputs',
      meta.outputs.length,
      'intact',
      meta.intact
    )
    assert(meta.intact)
  }
}
