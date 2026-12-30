// Inspect only native QA captures. Use an independent FFmpeg installation, never the app's manifest as the sole oracle.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { groundDepth } from './production-depth.mjs'
import { checkBoard, makeBoard } from '../src/production/board.ts'

const run = process.argv[2]
assert.match(run || '', /^[a-zA-Z0-9_-]{1,40}$/)
const root = realpathSync(join('_검수', '앱-' + run))
assert.equal(dirname(root), realpathSync('_검수'))
const sample = join(root, '봄날 작업실')
const work = join(sample, '작품', '01_파도_우체국', '01화')
const assets = join(sample, '에셋')
function local(base, path) {
  const item = realpathSync(join(base, path))
  assert.ok(item.startsWith(realpathSync(base) + '/'))
  return item
}
function sha(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}
function read(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}
function exe(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 }).trim()
}
function probe(path, entries) {
  return JSON.parse(
    exe('ffprobe', [
      '-threads',
      '1',
      '-v',
      'error',
      '-count_frames',
      '-show_entries',
      entries,
      '-of',
      'json',
      path,
    ])
  )
}
function analyze(path, ...args) {
  return exe('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-threads',
    '1',
    '-filter_complex_threads',
    '1',
    '-filter_threads',
    '1',
    '-i',
    path,
    ...args,
  ])
}
function sql(q) {
  return JSON.parse(exe('sqlite3', ['-readonly', '-json', local(root, 'studio.sqlite'), q]) || '[]')
}
function trace(name, base = root) {
  const v = read(local(base, name + '.json'))
  assert.ok(v.ok && !v.errors.length, name)
  return v
}
const cases = ['create', 'stage', 'sheets', 'restore', 'chat', 'faults', 'ratios', 'services', 'reopen']
const checks = {}
const images = []
function checkRun(base, name) {
  const data = trace(name, base)
  assert.equal(data.background, true, name + ' / off-screen native capture')
  assert.equal(data.scenario, name)
  const log = readFileSync(local(dirname(base), base.split('/').at(-1) + '-' + name + '.log'), 'utf8')
  assert.ok(log.includes('검증 격리 1') && !log.includes('검증 격리 0') && !log.includes('격리 확인 ·'))
  if (name === 'chat') assert.ok(log.match(/검증 격리 1/g).length >= 2)
  for (const screen of data.screens) {
    assert.equal(screen.overflow.length, 0)
    assert.match(screen.label, /^[a-z0-9_]+$/i)
    const capture = local(base, screen.label + '.png')
    const png = readFileSync(capture)
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], screen.window)
    images.push({ screen: screen.label, dimensions: screen.window, sha256: sha(capture) })
  }
  checks[name] = { passed: data.checks.length, screens: data.screens.length, ms: data.timing.total }
}
for (const name of cases) checkRun(root, name)
const linked = process.argv[3]
if (linked) {
  assert.match(linked, /^[a-zA-Z0-9_-]{1,40}$/)
  const base = local(dirname(root), '앱-' + linked)
  checkRun(base, 'linked')
}
assert.equal(new Set(images.map((i) => i.screen)).size, images.length)
const integrity = sql('PRAGMA integrity_check')
assert.deepEqual(integrity, [{ integrity_check: 'ok' }])
assert.equal(sql('PRAGMA foreign_key_check').length, 0)
const production = sql("SELECT v,rev FROM docs WHERE k='production'")
assert.equal(production.length, 1)
const body = JSON.parse(production[0].v)
const stored = sql('SELECT graph_json,layout_verified FROM canvas_boards')
assert.equal(stored.length, 1)
assert.equal(stored[0].layout_verified, 1)
const board = JSON.parse(stored[0].graph_json)
assert.deepEqual(board, makeBoard(body))
assert.ok(checkBoard(board).valid)
const physical = trace('sheets').layout
for (const value of physical) assert.ok(checkBoard(value.board).valid)
assert.ok(physical.some((s) => s.measures.rows === 1))
assert.ok(physical.some((s) => s.measures.rows === 2))
assert.deepEqual(trace('restore').layout.at(-1).board, physical.at(-1).board)
const audits = sql(
  'SELECT event_type, step_no, actor,target_id,payload_json,artifact_sha256 FROM audit_events ORDER BY id'
)
const auditOf = (event) => audits.filter((a) => a.event_type === event)
const counts = Object.fromEntries(
  Array.from(new Set(audits.map((a) => a.event_type)), (k) => [k, auditOf(k).length])
)
const versions = sql('SELECT * FROM prompt_versions ORDER BY version_no')
assert.equal(versions.length, 2)
assert.equal(counts.prompt_versioned, 2)
const files = []
for (const [i, v] of versions.entries()) {
  const a = auditOf('prompt_versioned').find((a) => a.target_id === v.id)
  const ref = JSON.parse(v.ref_snapshot_json)
  assert.equal(ref.length, 3)
  const receipt = JSON.parse(v.preflight_report_json)
  const path = local(work, receipt.file)
  const file = read(path)
  const prev = versions[i - 1]
  assert.equal(a.artifact_sha256, sha(path))
  assert.equal(v.parent_version_id, prev?.id ?? null)
  assert.equal(file.id, v.id)
  assert.equal(file.number, i + 1)
  assert.equal(file.parent, prev?.id ?? null)
  assert.equal(file.raw, v.raw_text)
  assert.equal(file.receipt.report.hard, 0)
  assert.equal(file.receipt.report.rubrics.length, 0)
  assert.ok(receipt.read.length > 0)
  assert.deepEqual(file.draft.refs, ref)
  assert.deepEqual(file.draft.fields, JSON.parse(v.blocks_json))
  assert.deepEqual(file.delta, JSON.parse(v.diff_from_parent_json))
  assert.equal(Object.keys(file.draft.fields).length, 9)
  const rebuild = (ignore) =>
    file.delta
      .filter(([k]) => k !== ignore)
      .map(([, t]) => t)
      .join('')
  assert.equal(rebuild('+'), prev?.raw_text || '')
  assert.equal(rebuild('-'), v.raw_text)
  for (const r of ref) {
    assert.ok(r.approved)
    assert.equal(r.hash, sha(local(assets, r.rel)))
    assert.ok(
      auditOf('sheet_approved').some(
        (a) => a.target_id === r.id && a.artifact_sha256 === r.hash && a.actor === 'human'
      )
    )
  }
  files.push({
    file: receipt.file,
    bytes: readFileSync(path).length,
    sha256: a.artifact_sha256,
    originalCharacters: v.raw_text.length,
    changes: file.delta.filter(([k]) => k !== '=').map(([k, t]) => [k, t.length]),
    read: receipt.read,
    bounds: receipt.bounds,
    refs: ref.length,
  })
}
assert.equal(counts.take_generated, 1)
const retouch = auditOf('take_generated')[0]
const changed = JSON.parse(retouch.payload_json)
assert.equal(sha(local(assets, changed.ref.rel)), retouch.artifact_sha256)
assert.ok(body.blocks[0].scenes[0].refs.some((r) => r.hash === retouch.artifact_sha256 && !r.approved))
assert.notEqual(retouch.artifact_sha256, body.blocks[0].scenes[0].refs[0].hash)
assert.equal(sql('SELECT count(*) AS n FROM credit_reservations')[0].n, 0)
assert.equal(sql('SELECT count(*) AS n FROM takes')[0].n, 0)
const services = trace('services')
const stage = trace('stage')
const ratios = trace('ratios')
const clips = [stage.render, ...ratios.outputs]
assert.equal(sha(local(work, '06_최종/검증용_회차_영상.mp4')), stage.render.digest)
assert.equal(
  trace('restore').screens.some((s) => s.label === 'board_final_slot'),
  true
)
assert.equal(counts.previs_staged, 3)
const dirs = readdirSync(join(work, '03_테이크')).map((s) => s.normalize('NFC'))
assert.equal(dirs.filter((s) => s.startsWith('프리비즈_')).length, 3)
assert.equal(dirs.filter((s) => s.startsWith('.ys-frames-')).length, 0)
const media = []
for (const [index, r] of clips.entries()) {
  const [width, height, frames] = [
    [768, 432, 72],
    [432, 768, 12],
    [512, 512, 12],
  ][index]
  const file = local(work, r.file)
  const dir = dirname(file)
  const m = read(local(dir, 'manifest.json'))
  const digest = sha(file)
  assert.equal(digest, r.digest)
  assert.equal(digest, m.result.digest)
  assert.ok(auditOf('previs_staged').some((a) => a.artifact_sha256 === digest))
  assert.equal(
    m.cuts.reduce((n, c) => n + c.frames, 0),
    frames
  )
  assert.deepEqual(m.depthMeters, [0.05, 24])
  assert.equal(m.near, 'white')
  const info = probe(
    file,
    'stream=codec_name,codec_type,avg_frame_rate,r_frame_rate,width,height,duration,pix_fmt,nb_read_frames:frame=best_effort_timestamp_time,duration_time'
  )
  assert.equal(info.streams.length, 1)
  const stream = info.streams[0]
  assert.deepEqual(
    [
      stream.codec_name,
      stream.codec_type,
      stream.pix_fmt,
      stream.avg_frame_rate,
      stream.r_frame_rate,
      stream.width,
      stream.height,
      +stream.nb_read_frames,
    ],
    ['h264', 'video', 'yuv420p', '24/1', '24/1', width, height, frames]
  )
  assert.equal(+stream.duration, frames / 24)
  assert.equal(info.frames.length, frames)
  const maxDrift = Math.max(...info.frames.map((f, i) => Math.abs(+f.best_effort_timestamp_time - i / 24)))
  assert.ok(maxDrift < 0.000001)
  const md5 = analyze(file, '-map', '0:v', '-threads', '1', '-f', 'framemd5', '-')
    .split('\n')
    .filter((s) => !s.startsWith('#'))
    .map((s) => s.split(',').at(-1).trim())
  assert.equal(md5.length, frames)
  assert.equal(new Set(md5).size, frames)
  const keys = index === 0 ? [0, 24, 47, 48, 60, 71] : [0, 6, 11]
  assert.deepEqual(
    m.images.map((s) => s.frame),
    keys
  )
  const stills = []
  for (const k of m.images) {
    const color = local(dir, k.file),
      depth = local(dir, k.depth)
    assert.equal(k.sha256, sha(color))
    assert.equal(k.depthSha256, sha(depth))
    for (const path of [color, depth]) {
      const d = probe(path, 'stream=codec_name,width,height,nb_read_frames').streams[0]
      assert.deepEqual([d.codec_name, d.width, d.height, +d.nb_read_frames], ['png', width, height, 1])
    }
    const yuv = analyze(depth, '-vf', 'format=yuv444p,signalstats,metadata=print:file=-', '-f', 'null', '-')
    const val = (s) => Number(yuv.match(new RegExp('signalstats\\.' + s + '=(\\d+)'))?.[1])
    for (const key of ['UMIN', 'UMAX', 'VMIN', 'VMAX']) assert.equal(val(key), 128)
    assert.ok(val('YMAX') - val('YMIN') > 16)
    const filter =
      '[0:v]select=eq(n\\,' +
      k.frame +
      '),setpts=PTS-STARTPTS[a];[1:v]format=yuv420p[b];[a][b]psnr=stats_file=-'
    const stats = analyze(
      file,
      '-threads',
      '1',
      '-i',
      color,
      '-filter_complex',
      filter,
      '-frames:v',
      '1',
      '-f',
      'null',
      '-'
    )
    const psnr = Number(stats.match(/psnr_avg:([\d.]+)/)?.[1])
    assert.ok(psnr > 30, 'matching keyframe ' + k.frame + ' ' + stats)
    const ground = groundDepth(m, k.frame, depth)
    assert.ok(
      ground.rays >= 100 && ground.visible > ground.rays * 0.25 && ground.spanM > 1,
      'visible floor coverage ' + k.frame
    )
    assert.equal(ground.behind, 0, 'no point behind the solid floor ' + k.frame)
    stills.push({ frame: k.frame, psnr, luma: [val('YMIN'), val('YMAX')], gray: true, ground })
  }
  media.push({
    clip: r.file,
    sha256: digest,
    stream,
    maxPtsDriftSeconds: maxDrift,
    distinctFrames: new Set(md5).size,
    stills,
  })
}
console.log(
  JSON.stringify(
    {
      run,
      ffmpeg: exe('ffmpeg', ['-version']).split('\n')[0],
      ffprobe: exe('ffprobe', ['-version']).split('\n')[0],
      checks,
      linked,
      passed: Object.values(checks).reduce((sum, row) => sum + row.passed, 0),
      images,
      background: true,
      voice: trace('chat').voice,
      database: integrity,
      foreignKeyErrors: sql('PRAGMA foreign_key_check').length,
      counts,
      board: physical.map(({ label, measures }) => ({ label, ...measures })),
      storedBoard: { nodes: board.nodes.length, edges: board.edges.length, ...checkBoard(board) },
      files,
      retouch: {
        sha256: retouch.artifact_sha256,
        width: changed.width,
        height: changed.height,
        ms: changed.ms,
        bytes: changed.bytes,
      },
      connections: services.connections,
      elapsedMs: {
        horizontal: stage.timing.export,
        vertical: ratios.timing.vertical,
        square: ratios.timing.square,
      },
      creditReservations: 0,
      media,
    },
    null,
    2
  )
)
