import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  cpSync,
  copyFileSync,
  constants,
  readdirSync,
  lstatSync,
} from 'node:fs'
import { join, relative, dirname } from 'node:path'
import assert from 'node:assert/strict'
const run = process.argv[2]
assert.ok(['prepare', 'verify'].includes(process.argv[3]))
assert.match(run, /^P3-s4old[a-z0-9]{0,10}$/)
const root = realpathSync('_검수')
const old = realpathSync(join(root, '앱-P3-pass'))
const fresh = join(root, '앱-' + run)
const sha = (data) => createHash('sha256').update(data).digest('hex')
const fileSha = (path) => sha(readFileSync(path))
const work = '봄날 작업실'
const db = 'studio.sqlite'
assert.equal(dirname(old), root)
const historic = JSON.parse(readFileSync(join(old, 'reviewrestart.json')))
assert.ok(historic.ok && historic.background)
const dbFiles = [db, db + '-wal', db + '-shm']
function fingerprint() {
  const paths = [
    ...dbFiles,
    ...readdirSync(join(old, work), { recursive: true })
      .sort()
      .map((f) => join(work, f)),
  ]
  const rows = []
  for (const name of paths) {
    const file = join(old, name)
    const stat = lstatSync(file)
    if (stat.isDirectory()) continue
    assert.ok(stat.isFile())
    rows.push([name, fileSha(file)])
  }
  return { files: rows.length, digest: sha(JSON.stringify(rows)) }
}
const before = fingerprint()
if (process.argv[3] === 'prepare') {
  mkdirSync(fresh)
  for (const name of dbFiles) copyFileSync(join(old, name), join(fresh, name), constants.COPYFILE_EXCL)
  cpSync(join(old, work), join(fresh, work), { recursive: true, force: false, errorOnExist: true })
}
assert.equal(realpathSync(fresh).normalize('NFC'), fresh.normalize('NFC'))
assert.ok(lstatSync(join(fresh, db)).isFile())
const sql = new DatabaseSync(join(fresh, db))
const all = (q) => sql.prepare(q).all()
const query = (q) => sql.prepare(q).get()
const tables = all(
  "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name"
).map((t) => t.name)

const historicalRows = () => {
  const rows = [
    'takes',
    'prompt_versions',
    'audit_events',
    'pending_feedback',
    'credit_reservations',
    'credit_limits',
  ].map((t) => [t, all('select * from ' + t + ' order by rowid').map((r) => sha(JSON.stringify(r)))])
  return Object.fromEntries(rows)
}
const copy = join(fresh, '이전자료.json')
const current = join(fresh, 'editupgrade.json')
const active = query('select id,config_json from profiles where is_active=1')
const p = JSON.parse(active.config_json)
assert.equal(query('select count(*) n from profiles').n, 1)
assert.equal(query('select count(*) n from projects').n, 1)
assert.equal(query('pragma integrity_check').integrity_check, 'ok')
assert.deepEqual(all('pragma foreign_key_check'), [])
assert.equal(query('pragma user_version').user_version, 1)
const main = query('select id,work_dir from projects')
assert.equal(main.id, p.prefs.project)
assert.equal(p.backup_dir, null)
const here = realpathSync(join(fresh, work))
const relocate = (path) => {
  const rel = relative(old, path)
  assert.ok(!rel.startsWith('..'))
  const checked = realpathSync(join(fresh, rel))
  assert.ok(checked.startsWith(here + '/'))
  return checked
}
const phase = process.argv[3]
if (phase === 'prepare') {
  const baseline = historicalRows()
  assert.equal(baseline.takes.length, 4)
  assert.equal(baseline.prompt_versions.length, 5)
  const s = query("select rev,v from docs where k='production'")
  assert.ok(!JSON.parse(s.v).timeline)
  for (const prop of ['wiki_root', 'works_root', 'assets_root']) p[prop] = relocate(p[prop])
  assert.deepEqual(p.active_rule_packs, ['starter'])
  sql.exec('BEGIN IMMEDIATE')
  sql.prepare('update profiles set config_json=? where id=?').run(JSON.stringify(p), active.id)
  sql.prepare('update projects set work_dir=? where id=?').run(relocate(main.work_dir), main.id)
  sql.exec('COMMIT')
  assert.deepEqual(historicalRows(), baseline)
  writeFileSync(copy, JSON.stringify({ original: before, rows: baseline, rev: s.rev }, null, 2), {
    flag: 'wx',
  })
  console.log(JSON.stringify({ sourceFiles: before.files, tables: tables.length, rev: s.rev }))
} else {
  assert.equal(phase, 'verify')
  const baseline = JSON.parse(readFileSync(copy))
  assert.deepEqual(baseline.original, before)
  const actual = historicalRows()
  for (const [table, rows] of Object.entries(baseline.rows)) {
    if (table === 'audit_events') assert.deepEqual(actual[table].slice(0, rows.length), rows)
    else assert.deepEqual(actual[table], rows)
  }
  const proof = JSON.parse(readFileSync(current))
  assert.ok(proof.ok && proof.background && !proof.errors.length)
  const take = query('select id,locked_sha256,file_rel_path from takes where is_locked=1')
  const edited = query("select rev,v from docs where k='production'")
  const clip = JSON.parse(edited.v).timeline.clips
  assert.equal(edited.rev, baseline.rev + 1)
  assert.equal(clip.length, 1)
  assert.equal(clip[0].take, take.id)
  assert.ok(main.work_dir.startsWith(here + '/'))
  const local = (file) => {
    const path = realpathSync(join(main.work_dir, file))
    assert.ok(path.startsWith(main.work_dir + '/'))
    return path
  }
  assert.equal(fileSha(local(take.file_rel_path)), take.locked_sha256)
  const final = proof.movie
  assert.equal(fileSha(local(final.file)), final.hash)
  assert.equal(final.frames, clip[0].end - clip[0].start)
  const report = {
    run,
    checks: proof.checks.length,
    oldFiles: before,
    unchangedRows: Object.fromEntries(
      Object.entries(baseline.rows).map(([table, rows]) => [table, rows.length])
    ),
    addedEvents: actual.audit_events.length - baseline.rows.audit_events.length,
    oldRev: baseline.rev,
    newRev: edited.rev,
    frames: final.frames,
    video: final.hash,
    source: take.locked_sha256,
  }
  console.log(JSON.stringify(report, null, 2))
}
sql.close()
assert.deepEqual(fingerprint(), before)
