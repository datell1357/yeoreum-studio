// node tests/retain-run.mjs [--prepare] <group> <name>
// 16단계 수신 완료 사본을 한 번 복제한다. --prepare에서는 앱과 실행이력을 열지 않는다.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync, closeSync, constants, copyFileSync, cpSync, createReadStream, fstatSync,
  lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, writeSync,
} from 'node:fs'
import { join as joinPath, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const prepare = args[0] === '--prepare'
if (prepare) args.shift()
const [group, name] = args
assert(args.length === 2 && name && /^[a-z0-9]{1,34}$/.test(name),
  '그룹과 영문 소문자·숫자로 된 고유 실행 이름을 지정하세요.')

const cases = {
  split: ['s16all01', 'split', 'back'],
  long: ['s16long01', 'long', 'back'],
  audio: ['s16all01', 'audio', 'back'],
  sound: ['s16long01', 'sound', 'back'],
  trim: ['s16all01', 'trim', 'back'],
  burn: ['s16all01', 'burn', 'back'],
  send: ['s16all01', 'split', 'send', 'back'],
  race: ['s16all01', 'race'],
  guards: ['s16all01', 'guards'],
  cancel: ['s16long01', 'cancel'],
  bad: ['s16all01', 'bad'],
  repeat: ['s16all01', 'repeat', 'back'],
  simple: ['s16mix01', 'simple', 'back'],
}
assert(Object.hasOwn(cases, group), '알 수 없는 재출력 검증 그룹입니다.')
const [from, ...steps] = cases[group]
const scenarios = steps.map(step => 'editkeep' + step)
const run = 'P3-s17' + name
const join = (...parts) => joinPath(...parts).normalize('NFC')
const repo = resolve(import.meta.dirname, '..').normalize('NFC')
const qa = join(repo, '_검수')
const prior = join(qa, '앱-P3-' + from)
const root = join(qa, '앱-' + run)
const evidence = join(qa, '17단계')
const entry = file => lstatSync(file, { throwIfNoEntry: false })
function checked(file) {
  assert.equal(realpathSync(file).normalize('NFC'), file, '격리 경로에 링크가 있습니다.')
  return file
}

function cloneWorkspace() {
  checked(prior)
  mkdirSync(root, { mode: 0o700 })
  checked(root)
  cpSync(join(prior, '봄날 작업실'), join(root, '봄날 작업실'), {
    recursive: true, mode: constants.COPYFILE_FICLONE, force: false, errorOnExist: true,
    filter(file) {
      const stat = lstatSync(file)
      assert(stat.isDirectory() || stat.isFile(), '사본에 외부 연결을 포함할 수 없습니다.')
      return true
    },
  })
  // 원본 DB는 열지 않고 WAL까지 복사한다. 공유 색인은 새 사본에서 재구성한다.
  for (const file of ['studio.sqlite', 'studio.sqlite-wal']) {
    const src = join(prior, file)
    if (file.endsWith('-wal') && !entry(src)) continue
    assert(lstatSync(checked(src)).isFile())
    copyFileSync(src, join(root, file), constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
  }
  function remap(path) {
    const rel = relative(prior, path.normalize('NFC'))
    assert(rel.startsWith('봄날 작업실/'))
    return checked(join(root, rel))
  }
  const db = new DatabaseSync(join(root, 'studio.sqlite'))
  const one = (sql, ...params) => db.prepare(sql).get(...params)
  try {
    assert.equal(one('PRAGMA integrity_check').integrity_check, 'ok')
    assert.equal(one('SELECT count(*) n FROM profiles').n, 1)
    assert.equal(one('SELECT count(*) n FROM projects').n, 1)
    const profile = one('SELECT id,config_json FROM profiles WHERE is_active=1')
    const config = JSON.parse(profile.config_json)
    assert.equal(config.id, profile.id)
    const project = one('SELECT id,profile_id,work_dir FROM projects WHERE id=?', config.prefs.project)
    assert.equal(project.profile_id, profile.id)
    for (const key of ['works_root', 'assets_root', 'wiki_root']) config[key] = remap(config[key])
    config.backup_dir = config.asset_server_url = config.prefs.whisper_model = null
    config.prefs.bins = {}
    const work = remap(project.work_dir)
    assert(work.startsWith(config.works_root + '/'))

    const doc = key => one('SELECT rev,v FROM docs WHERE project_id=? AND k=?', project.id, key)
    const production = doc('production')
    const { timeline } = JSON.parse(production.v)
    assert(timeline?.clips?.length, '수신 완료된 편집판이 필요합니다.')
    const take = timeline.clips[0].take
    const { data } = JSON.parse(doc('camera/' + take).v)
    assert.equal(data.project, project.id)
    assert.equal(data.id, take)
    assert.equal(data.received?.clips, timeline.clips.length)
    assert(timeline.clips.every(clip => clip.take === take))
    assert.match(data.name.normalize('NFC'), /^인계영상_\d+_[a-f0-9]{6}\.mp4$/)
    const movie = checked(join(work, '03_테이크', data.name))
    const stat = lstatSync(movie)
    assert(stat.isFile() && stat.nlink === 1 && stat.size > 0)
    const baseAudit = one('SELECT count(*) n FROM audit_events').n

    // 인계 원본 등록과 편집 이력에 묶인 회차 ID는 그대로 유지한다.
    config.id = randomUUID()
    db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON')
    db.prepare('UPDATE profiles SET id=?,config_json=? WHERE id=?')
      .run(config.id, JSON.stringify(config), profile.id)
    for (const table of ['projects', 'asset_index', 'calendar_events', 'backup_snapshots']) {
      db.prepare('UPDATE ' + table + ' SET profile_id=? WHERE profile_id=?').run(config.id, profile.id)
    }
    db.prepare('UPDATE projects SET work_dir=? WHERE id=?').run(work, project.id)
    assert.equal(one("SELECT json_extract(config_json,'$.prefs.project') id FROM profiles WHERE is_active=1").id, project.id)
    assert.deepEqual(doc('production'), production)
    assert.equal(one('SELECT count(*) n FROM audit_events').n, baseAudit)
    assert.equal(one('PRAGMA foreign_key_check'), undefined)
    db.exec('COMMIT')
    return {
      movie, baseRev: production.rev, baseAudit, baseClips: timeline.clips.length,
      baseCues: timeline.cues.length, baseFrames: data.frames, source: take,
      bytes: stat.size, sha256: data.hash, archive: data.received.sha256,
    }
  } finally {
    db.close()
  }
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(checked(file))) hash.update(chunk)
  return hash.digest('hex')
}

function damageLastByte(movie) {
  assert(movie.startsWith(root + '/봄날 작업실/'))
  const fd = openSync(checked(movie), constants.O_RDWR | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    assert(stat.isFile() && stat.nlink === 1 && stat.size > 0)
    const byte = Buffer.alloc(1)
    assert.equal(readSync(fd, byte, 0, 1, stat.size - 1), 1)
    byte[0] ^= 1
    assert.equal(writeSync(fd, byte, 0, 1, stat.size - 1), 1)
  } finally {
    closeSync(fd)
  }
}

const app = join(repo, 'src-tauri/target/debug/yeoreum-studio')
function appIdentity() {
  const { dev, ino, size, ctimeNs } = lstatSync(checked(app), { bigint: true })
  return [dev, ino, size, ctimeNs]
}
function checkApp() {
  assert.equal(process.platform, 'darwin')
  const binary = appIdentity()
  const built = lstatSync(app).mtimeMs
  for (const file of ['src/production/timeline.ts', 'src/production/AssemblyPanel.tsx',
    'src-tauri/src/production/timeline/audio.rs', 'src-tauri/src/production/timeline/retained.rs',
    'tests/retain-qa.js', 'tests/timeline-qa.js']) {
    assert(lstatSync(join(repo, file)).mtimeMs <= built, '최종 소스로 검증 앱을 다시 빌드하세요. ' + file)
  }
  const symbols = execFileSync('/usr/bin/nm', ['-gU', app], { encoding: 'utf8', maxBuffer: 100 * 1024 ** 2 })
  assert.match(symbols, / T _ys_qa_background$/m)
  assert.match(symbols, / T _ys_qa_place$/m)
  return binary
}

checked(qa)
assert(!entry(root), '이미 사용한 검증 이름입니다.')
const binary = !prepare && checkApp()
const { movie, ...baseline } = cloneWorkspace()
const info = { run, from, group, ...baseline }
if (!prepare) info.appSha256 = await digest(app)
assert.equal(await digest(movie), info.sha256, '복제한 인계 영상의 지문이 일치하지 않습니다.')
if (group === 'bad') {
  damageLastByte(movie)
  info.damagedSha256 = await digest(movie)
  assert.notEqual(info.damagedSha256, info.sha256)
}

function checkScreens(trace, size) {
  for (const item of trace.sizes ?? []) assert.deepEqual(item.requested, size)
  for (const screen of trace.screens ?? []) {
    assert.match(screen.label, /^[a-zA-Z0-9_-]{1,40}$/)
    assert.deepEqual(screen.window, size)
    const png = readFileSync(checked(join(root, screen.label + '.png')))
    assert.equal(png.toString('ascii', 1, 4), 'PNG')
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], size)
  }
}

async function execute(scenario) {
  const size = scenario === 'editkeepback' || scenario === 'editkeepsend' ? [1440, 900] : [1280, 800]
  const log = join(checked(evidence), run + '-' + scenario + '.log')
  const traceFile = join(root, scenario + '.json')
  assert(!entry(traceFile), '이미 기록된 검증 결과입니다.')
  const { PATH, HOME, USER, TMPDIR, LANG } = process.env
  assert.deepEqual(appIdentity(), binary, '검증 중 앱 실행 파일이 바뀌었습니다.')
  const fd = openSync(log, 'wx', 0o600)
  const meta = { ...info, scenario, time: Date.now(), size, status: null, ok: false }
  let child
  try {
    child = spawn('/usr/bin/time', ['-l', '/usr/bin/nice', '-n', '14', app], {
      cwd: repo, stdio: ['ignore', fd, fd],
      env: { PATH, HOME, USER, TMPDIR, LANG, STUDIO_QA_RUN: run, STUDIO_QA_CASE: scenario },
    })
    ;[meta.status, meta.signal] = await once(child, 'close')
    meta.elapsed = Date.now() - meta.time
    const trace = JSON.parse(readFileSync(checked(traceFile), 'utf8'))
    meta.background = trace.background
    meta.checks = trace.checks.length
    meta.screens = (trace.screens ?? []).map(s => s.label)
    meta.mode = trace.mode
    for (const key of ['rev', 'files', 'clips', 'cues', 'frames', 'enterMs', 'openMs', 'saveMs', 'seekMs', 'renderMs', 'sendMs']) {
      if (Number.isFinite(trace[key])) meta[key] = trace[key]
    }
    assert.equal(trace.scenario, scenario)
    assert.equal(meta.status, 0, trace.failure || '격리 실행 실패')
    assert(trace.background === true && trace.ok === true && trace.errors.length === 0, '화면 격리 또는 검증 실패')
    assert.match(readFileSync(log, 'utf8'), /검증 격리 1 ·/)
    checkScreens(trace, size)
    meta.ok = true
  } finally {
    closeSync(fd)
    if (child?.pid) {
      meta.elapsed ??= Date.now() - meta.time
      const line = JSON.stringify(meta)
      appendFileSync(join(checked(evidence), '실행이력.jsonl'), line + '\n', {
        flag: constants.O_APPEND | constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, mode: 0o600,
      })
      console.log(line)
    }
  }
}

if (prepare) {
  console.log(JSON.stringify({ ...info, prepared: true, root: relative(repo, root), scenarios }))
} else {
  if (!entry(evidence)) mkdirSync(evidence, { mode: 0o700 })
  for (const scenario of scenarios) await execute(scenario)
}
