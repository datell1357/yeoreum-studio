// Offline, read-only cross-check of isolated desktop runs. No service calls or video writes.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join, sep } from 'node:path'
import { mkdtempSync, existsSync, realpathSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { checkBoard } from '../src/production/board.ts'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' })
const decoded = mkdtempSync('_검수/6단계/원본대조-')
const results = { decoded, runs: {}, reservations: {}, boards: [], media: [], assertions: 0 }
const work = {}
const jobs = {
  live01: ['s6live', 's6external'],
  order01: ['orders', 's6probe'],
  tail01: ['s6local', 's6restore'],
  take03: ['s6receipt', 's6resume', 's6linked', 's6changes', 's6marks'],
  cut01: ['s6revision'],
  reg01: ['editpro', 'editresume'],
  web01: ['create', 'stage', 'sheets', 'restore', 'bridge', 'review', 'reviewrestart'],
}
for (const [name, tests] of Object.entries(jobs)) {
  const dir = realpathSync('_검수/앱-P3-s6' + name)
  const db = new DatabaseSync(join(dir, 'studio.sqlite'), { readOnly: true })
  assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok')
  const root = realpathSync(db.prepare('select work_dir from projects limit 1').get().work_dir)
  assert(root.startsWith(dir + sep))
  const graph = db.prepare('select graph_json from canvas_boards').all()
  assert(graph.length > 0)
  for (const row of graph) {
    const board = JSON.parse(row.graph_json)
    const report = checkBoard(board)
    const columns = [...new Set(board.nodes.map((n) => n.column))].sort()
    assert.deepEqual(columns, [1, 2, 3, 4, 5])
    assert(report.valid && board.nodes.length >= 6)
    const anchor = board.nodes.find((n) => n.step === 4)
    results.boards.push({ name, columns, nodes: board.nodes.length, edges: board.edges.length, ...report })
    if (name === 'live01') {
      const draft = read('_검수/6단계/초안재조회.json')
      assert.equal(draft.total, 1)
      assert.equal(draft.resources, 0)
      assert.equal(draft.items[0][0], read(join(dir, 's6live.json')).node)
      assert.deepEqual([anchor.x, anchor.y], [draft.layout.x, draft.layout.y])
    }
  }
  work[name] = {
    dir,
    root,
    rows: db
      .prepare(
        "select id,adapter_kind as adapter, file_rel_path as file,file_sha256 as hash,is_locked as locked,qa_status as state from takes where media_kind='video' order by rowid"
      )
      .all(),
  }
  const amounts = db.prepare('select maximum,actual,status from credit_reservations order by rowid').all()
  results.reservations[name] = amounts
  if (name === 'take03') {
    assert.equal(amounts.length, 1)
    assert(
      amounts[0].status === 'settled' &&
        Number(amounts[0].maximum) === 2000000 &&
        Number(amounts[0].actual) === 2000000
    )
  } else if (name !== 'order01') assert.equal(amounts.length, 0, name)
  db.close()
  for (const scenario of tests) {
    const test = read(join(dir, scenario + '.json'))
    assert(test.ok && test.background && !test.errors.length && test.checks.length > 0, scenario)
    results.runs[scenario] = {
      name,
      checks: test.checks.length,
      ms: test.timing.total,
      background: test.background,
    }
    results.assertions += test.checks.length
  }
}

function frames(file, fromSource, scale) {
  const common = [
    '-v',
    'error',
    '-xerror',
    '-nostdin',
    '-cpucount',
    '1',
    '-threads',
    '1',
    '-filter_threads',
    '1',
  ]
  const filter =
    'scale=' +
    scale +
    ':' +
    scale +
    ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=rgb24'
  const args = fromSource
    ? ['-i', file, '-vf', filter]
    : ['-framerate', '24', '-start_number', '0', '-i', file, '-pix_fmt', 'rgb24']
  const output = run('ffmpeg', [
    ...common,
    ...args,
    '-an',
    '-threads',
    '1',
    '-f',
    'framehash',
    '-hash',
    'sha256',
    '-',
  ])
  return output
    .split('\n')
    .filter((l) => l.startsWith('0,'))
    .map((l) => l.split(',').at(-1).trim())
}
function verify(name, take, track, label, count, sourceFile, sourceHash) {
  const { root } = work[name]
  const slot = join(root, '05_검수')
  const proof = readdirSync(slot).filter(
    (path) =>
      existsSync(join(slot, path, 'frames.json')) && read(join(slot, path, 'frames.json')).id === take.id
  )
  assert.equal(proof.length, 1)
  const folder = join(slot, proof[0])
  const manifest = read(join(folder, 'frames.json'))
  const file = realpathSync(join(root, sourceFile || take.file))
  assert(file.startsWith(root + sep))
  const digest = hash(file)
  assert.equal(digest, sourceHash || take.hash)
  assert.equal(digest, track === 'a' ? manifest.preview : manifest.source)
  const metadata = readProbe(file)
  assert.equal(+metadata.nb_read_frames, count)
  assert.equal(metadata.avg_frame_rate, '24/1')
  const hashes = manifest[track]
  assert.equal(hashes.length, count)
  hashes.forEach((v, i) => assert.equal(hash(join(folder, track + String(i).padStart(5, '0') + '.png')), v))
  // Compare a straight decode (no temporal filters) to the actual review cache.
  const scale = track === 's' ? 144 : 576
  const resize =
    'scale=' + scale + ':' + scale + ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1'
  const prefix = name + '-' + track + '-' + take.id.slice(0, 8) + '-'
  const pattern = join(folder, track + '%05d.png')
  run('./src-tauri/media/ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-n',
    '-cpucount',
    '1',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-i',
    file,
    '-vf',
    resize,
    '-an',
    '-threads',
    '1',
    '-c:v',
    'png',
    '-start_number',
    '0',
    join(decoded, prefix + '%05d.png'),
  ])
  const repeat = hashes.map((v, i) => hash(join(decoded, prefix + String(i).padStart(5, '0') + '.png')))
  const matches = repeat.filter((v, i) => v === hashes[i]).length
  assert.equal(matches, count, label + ' 동일 변환기에서 불일치')
  // Different versions of swscale can round RGB values differently. Retain
  // both the exact comparison and PSNR from the separately installed binary.
  const ref = frames(file, true, scale)
  const review = frames(join(folder, track + '%05d.png'), false)
  assert.equal(ref.length, count)
  assert.equal(review.length, count)
  const systemMatches = ref.filter((v, i) => v === review[i]).length
  const stats = run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-threads',
    '1',
    '-filter_complex_threads',
    '1',
    '-i',
    file,
    '-framerate',
    '24',
    '-start_number',
    '0',
    '-i',
    pattern,
    '-lavfi',
    '[0:v]' + resize + ',format=rgb24,format=gbrp[a];[1:v]format=gbrp[b];[a][b]psnr=stats_file=-',
    '-an',
    '-f',
    'null',
    '-',
  ])
  const db = [...stats.matchAll(/psnr_avg:([\d.]+|inf)/g)].map((m) =>
    m[1] === 'inf' ? Infinity : Number(m[1])
  )
  assert.equal(db.length, count)
  const minPsnr = Math.min(...db)
  assert(minPsnr > 0)
  results.media.push({
    label,
    track,
    ...metadata,
    bytes: statSync(file).size,
    digest,
    matches,
    systemMatches,
    minPsnr: Number.isFinite(minPsnr) ? minPsnr : 'inf',
    first: review[0],
    last: review.at(-1),
  })
  return file
}
function readProbe(file) {
  return JSON.parse(
    run('ffprobe', [
      '-v',
      'error',
      '-threads',
      '1',
      '-count_frames',
      '-show_entries',
      'stream=codec_name,width,height,avg_frame_rate,duration,nb_read_frames',
      '-select_streams',
      'v:0',
      '-of',
      'json',
      file,
    ])
  ).streams[0]
}
const ext = work.live01.rows.find((t) => t.adapter === 'manual_import')
assert.equal(ext.hash, read('_검수/6단계/외부생성.json').actualSHA256)
const local = read(join(work.tail01.dir, 's6restore.json')).local
const output = work.tail01.rows.find((t) => t.id === local.result.id)
assert(output.adapter === 'local_comfyui' && !output.locked && output.state === 'pending')
const linked = work.take03.rows.find((t) => t.adapter === 'mcp_cli')
const control = work.take03.rows.find((t) => t.file.normalize('NFC').endsWith('변화 대조.mp4'))
verify('live01', ext, 'b', '외부 원본', 97)
const src = verify('tail01', output, 'a', '발행 원본', 60, local.source, local.hash)
const dst = verify('tail01', output, 'b', '로컬 처리본', 60)
verify('take03', linked, 'b', '접수 응답 재현 영상', 96)
verify('take03', control, 's', '변화 검사 축소본', 96)
const browser = read(join(work.web01.dir, 'browser.json'))
assert(browser.offscreen && browser.siteProbes.length === 5 && browser.tests.length === 9)
assert.deepEqual(browser.downloads, { began: 2, finished: 2, matched: true })
assert.equal(browser.rounds.length, 2)
for (const item of browser.rounds)
  assert.deepEqual(item.events, { generate: 0, buy: 0, submit: 0, enter: 0, input: 1, attach: 1 })
const web = work.web01.rows.find((t) => t.adapter === 'web_bridge')
const previs = read(join(work.web01.dir, 'stage.json')).render
assert.equal(browser.files.find((f) => f.kind === 'video').sha, web.hash)
verify('web01', web, 'a', '웹 시험의 발행 프리비즈', 72, previs.file, previs.digest)
verify('web01', web, 'b', '격리 탭에서 회수한 영상', 72)
const compare = execFileSync(
  'ffmpeg',
  [
    '-nostdin',
    '-hide_banner',
    '-threads',
    '1',
    '-filter_complex_threads',
    '1',
    '-i',
    src,
    '-threads',
    '1',
    '-i',
    dst,
    '-lavfi',
    '[0:v]scale=480:856:flags=bicubic[a];[a][1:v]ssim=stats_file=-',
    '-an',
    '-f',
    'null',
    '-',
  ],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
)
const values = [...compare.matchAll(/All:([0-9.]+)/g)].map((m) => Number(m[1]))
assert.equal(values.length, 60)
assert(values.every((n) => n >= 0 && n < 1))
results.ssim = {
  frames: values.length,
  mean: values.reduce((a, b) => a + b, 0) / values.length,
  min: Math.min(...values),
  max: Math.max(...values),
}
results.matches = results.media.reduce((n, row) => n + row.matches, 0)
console.log(JSON.stringify(results, null, 2))
