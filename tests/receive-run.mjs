// node tests/receive-run.mjs [--prepare] <group> <name>
// 새 사본에서만 순차 실행한다. --prepare는 QA 바이너리나 실행이력을 열지 않는다.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync, closeSync, constants, copyFileSync, cpSync, createReadStream, lstatSync,
  mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { join as joinPath, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const prepare = args.includes('--prepare')
const [group, name] = args.filter(arg => arg !== '--prepare')
assert(args.length === (prepare ? 3 : 2) && name && /^[a-z0-9]{1,34}$/.test(name),
  '그룹과 영문 소문자·숫자로 된 고유 실행 이름을 지정하세요.')
if (group === 'mix') assert.match(name, /0[1-5]$/, 'mix 이름 끝에 01부터 05까지의 번호가 필요합니다.')

// 각 행은 이동검사 원본과 순서대로 실행할 QA 사례다.
const base = 's15check01'
const receive = ['editgetmake', 'editgetback']
const cases = {
  fresh: ['s15all01', 'editgetnew', ...receive],
  mix: ['s15check' + name.slice(-2), ...receive],
  all: ['s15all01', ...receive], ko: ['s15ko01', ...receive], en: ['s15en01', ...receive],
  ja: ['s15ja01', ...receive], koen: ['s15koen01', ...receive], enja: ['s15enja01', ...receive],
  none: ['s15none01', ...receive], oldcut: ['s15oldcut01', ...receive],
  cross: ['s15cross01', ...receive], legacy: ['s15legacy01', ...receive],
  long: ['s15verifylong01', 'editgetlong', 'editgetback'],
  render: ['s15all01', 'editgetmake', 'editgetrender', 'editgetdone'],
  blocked: [base, 'editgetblocked'], empty: [null, 'editgetempty'], guards: [base, 'editgetguards'],
  dirty: [base, 'editgetdirty'], race: [base, 'editgetrace'], cancel: ['s15verifylong01', 'editgetcancel'],
  replace: [base, 'editgetreplace'], bad: [base, 'editgetbad'], link: [base, 'editgetbad'],
  compat: [null, 'editpackmake', 'editpackback'],
}
assert(Object.hasOwn(cases, group), '알 수 없는 수신 검증 그룹입니다.')
const [archive, ...scenarios] = cases[group]

const run = ('P3-s16' + name).normalize('NFC')
const from = group === 'compat' ? 's14check01' : base
const join = (...parts) => joinPath(...parts).normalize('NFC')
const repo = resolve(import.meta.dirname, '..').normalize('NFC')
const qa = join(repo, '_검수')
const prior = join(qa, '앱-P3-' + from)
const root = join(qa, '앱-' + run)
const evidence = join(qa, '16단계')
const filename = '받은파일.otioz'.normalize('NFC')
const outside = join(root, filename)
const entry = file => lstatSync(file, { throwIfNoEntry: false })
function checked(file) {
  assert.equal(realpathSync(file).normalize('NFC'), file, '격리 경로에 링크가 있습니다.')
  return file
}
function bundle(key) {
  return checked(join(qa, '15단계', '이동검사', 'P3-' + key, '발행본.otioz'))
}
function copy(src, dest) {
  assert(lstatSync(checked(src)).isFile())
  copyFileSync(src, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
}
async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(checked(file))) hash.update(chunk)
  return hash.digest('hex')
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
  // 원본 DB를 열지 않는다. WAL의 확정 내역은 복사하고 공유 색인은 사본에서 재구성한다.
  copy(join(prior, 'studio.sqlite'), join(root, 'studio.sqlite'))
  const wal = join(prior, 'studio.sqlite-wal')
  if (entry(wal)) copy(wal, join(root, 'studio.sqlite-wal'))
  function remap(path) {
    const rel = relative(prior, path.normalize('NFC'))
    assert(rel.startsWith('봄날 작업실/'))
    return checked(join(root, rel))
  }
  const db = new DatabaseSync(join(root, 'studio.sqlite'))
  const one = sql => db.prepare(sql).get()
  try {
    assert.equal(one('PRAGMA integrity_check').integrity_check, 'ok')
    assert.equal(one('SELECT count(*) n FROM profiles').n, 1)
    assert.equal(one('SELECT count(*) n FROM projects').n, 1)
    const profile = one('SELECT id,config_json FROM profiles WHERE is_active=1')
    const project = one('SELECT id,profile_id,work_dir FROM projects')
    const config = JSON.parse(profile.config_json)
    assert.equal(config.id, profile.id)
    assert.equal(project.profile_id, profile.id)
    assert.equal(config.prefs.project, project.id)
    for (const key of ['works_root', 'assets_root', 'wiki_root']) config[key] = remap(config[key])
    config.backup_dir = config.asset_server_url = config.prefs.whisper_model = null
    config.prefs.bins = {}
    const work = remap(project.work_dir)
    assert(work.startsWith(config.works_root + '/'))
    const takes = checked(join(work, '03_테이크'))
    assert(!readdirSync(takes).some(file => /\.otioz$/i.test(file)), '기준 사본에 인계 파일이 있습니다.')

    // 기존 회차 ID는 촬영 원본의 지문과 추가 전용 이력에 묶여 있다.
    config.id = randomUUID()
    db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON')
    db.prepare('UPDATE profiles SET id=?,config_json=? WHERE id=?')
      .run(config.id, JSON.stringify(config), profile.id)
    for (const table of ['projects', 'asset_index', 'calendar_events', 'backup_snapshots']) {
      db.prepare('UPDATE ' + table + ' SET profile_id=? WHERE profile_id=?').run(config.id, profile.id)
    }
    db.prepare('UPDATE projects SET work_dir=? WHERE id=?').run(work, project.id)
    const keep = group === 'blocked' || group === 'compat' || group === 'fresh'
    if (!keep) {
      const clear = db.prepare("UPDATE docs SET v=json_remove(v,'$.timeline') WHERE project_id=? AND k='production'")
      assert.equal(clear.run(project.id).changes, 1)
    }
    const { rev, v } = one("SELECT rev,v FROM docs WHERE k='production'")
    const { timeline } = JSON.parse(v)
    assert(keep ? timeline?.clips?.length > 0 : timeline === undefined)
    const audit = one('SELECT count(*) n FROM audit_events').n
    assert.equal(one('PRAGMA foreign_key_check'), undefined)
    db.exec('COMMIT')
    return { takes, baseRev: rev, baseAudit: audit, baseClips: timeline?.clips.length ?? 0 }
  } finally {
    db.close()
  }
}

// version.txt의 본문과 ZIP 구조는 그대로 두고 로컬·중앙 헤더의 CRC만 똑같이 틀리게 한다.
function damaged(src, dest) {
  const bytes = readFileSync(src)
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50)
  const central = bytes.readUInt32LE(bytes.length - 6)
  assert.equal(bytes.readUInt32LE(central), 0x02014b50)
  assert.equal(bytes.readUInt32LE(central + 42), 0)
  assert.equal(bytes.toString('ascii', 30, 41), 'version.txt')
  assert.equal(bytes.readUInt32LE(14), bytes.readUInt32LE(central + 16))
  bytes[14] ^= 1
  bytes[central + 16] ^= 1
  writeFileSync(dest, bytes, { flag: 'wx', mode: 0o600 })
}

const app = join(repo, 'src-tauri/target/debug/yeoreum-studio')
function appIdentity() {
  const { dev, ino, size, ctimeNs } = lstatSync(checked(app), { bigint: true })
  return [dev, ino, size, ctimeNs]
}
function checkApp() {
  assert.equal(process.platform, 'darwin')
  const binary = appIdentity()
  const symbols = execFileSync('/usr/bin/nm', ['-gU', app], { encoding: 'utf8', maxBuffer: 100 * 1024 ** 2 })
  assert.match(symbols, / T _ys_qa_background$/m)
  assert.match(symbols, / T _ys_qa_place$/m)
  return binary
}

checked(qa)
assert(!entry(root), '이미 사용한 검증 이름입니다.')
const binary = !prepare && checkApp()
if (!prepare) {
  if (!entry(evidence)) mkdirSync(evidence, { mode: 0o700 })
  checked(evidence)
}
const src = archive && bundle(archive)
const { takes, ...baseline } = cloneWorkspace()
let input = join(takes, filename)
if (group === 'link') {
  copy(src, outside)
  symlinkSync(outside, input)
} else if (group === 'bad') damaged(src, input)
else if (src && group !== 'fresh') copy(src, input)
if (group === 'guards') copy(bundle('s15all01'), join(takes, '추가파일.otioz'))
const initial = group === 'link' ? outside : group === 'fresh' ? src : input
const info = { run, from, group, archive, ...baseline, bytes: entry(initial)?.size ?? 0 }
if (src) info.sha256 = await digest(initial)

// 점검 화면의 swap.png가 원자적으로 생성된 다음에만 같은 이름의 정상 파일로 교체한다.
async function launch(scenario, fd, meta) {
  const replacement = join(root, '교체본.otioz')
  const signal = join(root, 'swap.png')
  const swap = scenario === 'editgetreplace'
  if (swap) {
    assert(!entry(signal))
    copy(bundle('s15all01'), replacement)
    meta.replacementSha256 = await digest(replacement)
    assert.notEqual(meta.replacementSha256, info.sha256)
    meta.changed = false
  }
  const { PATH, HOME, USER, TMPDIR, LANG } = process.env
  assert.deepEqual(appIdentity(), binary, '검증 중 앱 실행 파일이 바뀌었습니다.')
  meta.time = Date.now()
  const child = spawn('/usr/bin/time', ['-l', '/usr/bin/nice', '-n', '14', app], {
    cwd: repo, stdio: ['ignore', fd, fd],
    env: { PATH, HOME, USER, TMPDIR, LANG, STUDIO_QA_RUN: run, STUDIO_QA_CASE: scenario },
  })
  let timer, swapError
  if (swap) timer = setInterval(() => {
    try {
      const shot = entry(signal)
      if (!shot) return
      clearInterval(timer)
      assert(shot.isFile() && shot.size > 0)
      checked(input)
      renameSync(checked(replacement), input)
      meta.swapMs = Math.round(Date.now() - shot.mtimeMs)
      meta.changed = true
    } catch (error) {
      clearInterval(timer)
      swapError = error
    }
  }, 25)
  try {
    ;[meta.status, meta.signal] = await once(child, 'close')
  } finally {
    clearInterval(timer)
  }
  if (swapError) throw swapError
}

function checkScreens(trace, size) {
  if (trace.scenario !== 'editgetnew' && (scenarios.length > 1 || group === 'replace')) assert(trace.screens.length, '화면 캡처 누락')
  for (const screen of trace.screens) {
    assert.match(screen.label, /^[a-zA-Z0-9_-]{1,40}$/)
    assert.deepEqual(screen.window, size)
    const png = readFileSync(checked(join(root, screen.label + '.png')))
    assert.equal(png.toString('ascii', 1, 4), 'PNG')
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], size)
  }
}

async function execute(scenario, index) {
  const size = index && scenario !== 'editgetmake' ? [1440, 900] : [1280, 800]
  const log = join(evidence, run + '-' + scenario + '.log')
  const fd = openSync(log, 'wx', 0o600)
  const meta = { ...info, scenario, time: Date.now(), size, status: null, ok: false }
  try {
    if (index && group !== 'compat' && scenario !== 'editgetmake') {
      assert(!entry(input), '재시작 전 인계 파일이 남았습니다.')
      assert.equal(await digest(outside), info.sha256)
    }
    await launch(scenario, fd, meta)
    meta.elapsed = Date.now() - meta.time
    const trace = JSON.parse(readFileSync(checked(join(root, scenario + '.json')), 'utf8'))
    meta.background = trace.background
    meta.checks = trace.checks.length
    meta.screens = trace.screens.map(s => s.label)
    for (const key of ['rev', 'files', 'clips', 'cues', 'frames', 'enterMs', 'openMs', 'inspectMs', 'saveMs', 'seekMs', 'renderMs']) {
      if (Number.isFinite(trace[key])) meta[key] = trace[key]
    }
    assert.equal(trace.scenario, scenario)
    assert.equal(meta.status, 0, trace.failure || '격리 실행 실패')
    assert(trace.background === true && trace.ok === true && trace.errors.length === 0, '화면 격리 또는 검증 실패')
    assert.match(readFileSync(log, 'utf8'), /검증 격리 1 ·/)
    checkScreens(trace, size)
    if (scenario === 'editgetnew') {
      const db = new DatabaseSync(join(root,'studio.sqlite'),{readOnly:true})
      const fresh = db.prepare("SELECT work_dir FROM projects WHERE id = (SELECT json_extract(config_json,'$.prefs.project') FROM profiles WHERE is_active=1)").get()
      db.close()
      assert(fresh && fresh.work_dir.normalize().startsWith(join(root,'봄날 작업실/작품')+'/'))
      const slot = checked(join(fresh.work_dir,'03_테이크'))
      assert.notEqual(takes,slot)
      assert.deepEqual(readdirSync(slot),[])
      input=join(slot,filename)
      copy(src,input)
    }
    if (group === 'link' || group === 'empty') assert.equal(trace.files, 0, '수신 목록에서 제외되어야 합니다.')
    if (scenario === 'editgetreplace') {
      assert(meta.changed && meta.swapMs < 1000, 'swap.png 신호 후 1초 이내 교체 실패')
      assert.equal(await digest(input), meta.replacementSha256)
    }
    if (scenario === 'editgetmake' || scenario === 'editgetlong') {
      assert.equal(await digest(input), info.sha256)
      assert(!entry(outside))
      renameSync(input, outside)
      meta.moved = filename
    }
    meta.ok = true
  } finally {
    closeSync(fd)
    meta.elapsed ??= Date.now() - meta.time
    const line = JSON.stringify(meta)
    appendFileSync(join(checked(evidence), '실행이력.jsonl'), line + '\n', {
      flag: constants.O_APPEND | constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, mode: 0o600,
    })
    console.log(line)
  }
}

if (prepare) {
  console.log(JSON.stringify({ ...info, prepared: true, root: relative(repo, root), scenarios }))
} else {
  for (const [index, scenario] of scenarios.entries()) await execute(scenario, index)
}
