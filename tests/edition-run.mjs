// One app-qa process at a time. Only cloned phase 7 fixtures can be opened.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync, execFileSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import {
  appendFileSync, closeSync, cpSync, existsSync, openSync,
  readFileSync, realpathSync, renameSync, symlinkSync, constants,
} from 'node:fs'

const [task, name] = process.argv.slice(2)
const changes = task?.startsWith('change-')
const group = changes ? task.slice(7) : task
const from = name?.match(/0[1-5]$/)?.[0] ?? '01'
const cases = changes ? {
  old: ['editchanges'],
  fresh: ['editchangeprep','editchanges'],
  damage: ['editchangebad'],
  missing: ['editchangebad'],
  link: ['editchangebad'],
  meta: ['editchangebad'],
  altered: ['editchangebad'],
  unlock: ['editchangeunlock'],
  extended: ['editchangelong','editchanges'],
  cancel: ['editchangelong','editchangestop','editchangerace'],
  reload: ['editeditions','editreceipt','editchanges'],
} : {
  old: ['editload'],
  next: ['editload'],
  prior: ['editseek'],
  seek: ['editseek'],
  match: ['editeditions', 'editreceipt'],
  damage: ['editdamaged'],
  unlock: ['editunlock'],
  missing: ['editdamaged'],
  link: ['editdamaged'],
  meta: ['editdamaged'],
  altered: ['editinvalid'],
  cancel: ['editcancel'],
  race: ['editrace', 'editempty'],
  oldedit: ['editbenchpair'],
}
assert(Object.hasOwn(cases, group) && /^[a-z][a-z0-9]{1,18}$/.test(name) && /^0[1-5]$/.test(from))
const binaries = { old: '_작업/8단계/qa-070', prior: '_작업/8단계/qa-070-seek' }
const app = resolve((!changes ? binaries[group] : undefined) ?? 'src-tauri/target/debug/yeoreum-studio')
assert.equal(realpathSync(app).normalize('NFC'), app.normalize('NFC'))
const symbols = execFileSync('/usr/bin/nm', [app], { encoding: 'utf8', maxBuffer: 100 * 1024 ** 2 })
assert.match(symbols, / T _ys_qa_background$/m)
const qa = realpathSync('_검수')
const evidence = join(qa, changes ? '9단계' : '8단계')
const run = (changes ? 'P3-s9' : 'P3-s8') + name
const root = join(qa, '앱-' + run)
const long = changes ? ['cancel', 'extended'].includes(group) : ['old', 'prior', 'next', 'seek', 'cancel', 'race'].includes(group)
const source = group === 'oldedit' ? 'pair' : long ? 'long' : 'cut'
const prior = join(qa, '앱-P3-s7' + source + from)
const check = (p) => assert.equal(realpathSync(p).normalize('NFC'), p.normalize('NFC'))
check(prior)
check(evidence)
assert(!existsSync(root))
for (const file of ['studio.sqlite', 'studio.sqlite-wal', 'studio.sqlite-shm', '봄날 작업실']) {
  if (!existsSync(join(prior, file))) continue
  cpSync(join(prior, file), join(root, file), {
    recursive: true, mode: constants.COPYFILE_FICLONE, force: false, errorOnExist: true, verbatimSymlinks: true,
  })
}
check(root)
const db = new DatabaseSync(join(root, 'studio.sqlite'))
const one = (sql) => db.prepare(sql).get()
assert.equal(one('pragma integrity_check').integrity_check, 'ok')
assert.equal(one('select count(*) n from profiles').n, 1)
assert.equal(one('select count(*) n from projects').n, 1)
const profile = one('select id, config_json from profiles where is_active=1')
const project = one('select id, work_dir from projects')
const p = JSON.parse(profile.config_json)
assert.equal(p.prefs.project, project.id)
function remap(file) {
  const rel = relative(prior.normalize('NFC'), file.normalize('NFC'))
  assert(!rel.startsWith('..') && rel)
  const local = join(root, rel)
  check(local)
  return realpathSync(local)
}
for (const k of ['works_root', 'wiki_root', 'assets_root']) p[k] = remap(p[k])
p.backup_dir = null
const local = remap(project.work_dir)
db.exec('BEGIN IMMEDIATE')
db.prepare('update profiles set config_json=? where id=?').run(JSON.stringify(p), profile.id)
db.prepare('update projects set work_dir=? where id=?').run(local, project.id)
db.exec('COMMIT')

if (['damage', 'missing', 'link', 'meta'].includes(group)) {
  const { target_id } = one(
    "SELECT target_id FROM audit_events WHERE event_type='timeline_exported' AND " +
    "json_extract(payload_json,'$.rev')=29 AND json_extract(payload_json,'$.kind')='final'"
  )
  const target = join(local, target_id)
  assert(target.startsWith(local + '/06_최종/'))
  const file = group === 'damage' ? target : join(target, '..', group === 'meta' ? '파일목록.json' : '자막.ko.srt')
  check(file)
  if (group === 'link' || group === 'missing') {
    assert(!existsSync(file + '.saved'))
    renameSync(file, file + '.saved')
    if (group === 'link') symlinkSync(file + '.saved', file)
  } else appendFileSync(file, ' ')
}
if (group === 'altered') {
  const receipt = JSON.parse(one("select v from docs where k='delivery'").v)
  const target = join(local, receipt.final.file)
  assert(target.startsWith(local + '/06_최종/'))
  check(target)
  appendFileSync(target, ' ')
}
db.close()

for (const scenario of cases[group]) {
  const log = join(evidence, run + '-' + scenario + '.log')
  const fd = openSync(log, 'wx', 0o600)
  const time = Date.now()
  const proc = spawnSync('/usr/bin/time', ['-l', '/usr/bin/nice', '-n', '14', app], {
    env: { ...process.env, STUDIO_QA_RUN: run, STUDIO_QA_CASE: scenario },
    stdio: ['ignore', fd, fd],
  })
  closeSync(fd)
  const path = join(root, scenario + '.json')
  const trace = existsSync(path) ? JSON.parse(readFileSync(path)) : {}
  const meta = {
    run, from: source + from, group, scenario, time, elapsed: Date.now() - time, status: proc.status,
    ok: trace.ok === true && trace.background === true && proc.status === 0 && trace.errors?.length === 0,
    uiMs: trace.uiMs, scanMs: trace.scanMs, frames: trace.frames,
    checks: trace.checks?.length, openMs: trace.openMs, seekMs: trace.seekMs, deliverMs: trace.deliverMs,
  }
  appendFileSync(join(evidence, '실행이력.jsonl'), JSON.stringify(meta) + '\n')
  console.log(JSON.stringify(meta))
  assert(meta.ok, trace.failure || trace.errors?.join(' ') || proc.error?.message || '격리 실행 실패')
}
