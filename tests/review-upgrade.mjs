// Rehearse the SQL upgrade on an isolated copy of the previous QA app's frozen DB and WAL.
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, copyFileSync, existsSync, realpathSync, constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const root = realpathSync('_검수/앱-P2-bg4')
const dest = mkdtempSync('_검수/3단계/구판이전-')
const sha = (data) => createHash('sha256').update(data).digest('hex')
const readHash = (path) => sha(readFileSync(path))
const base = 'studio.sqlite'
const files = [base, base + '-wal', base + '-shm'].filter((name) => existsSync(join(root, name)))
const checksum = () => files.map((name) => readHash(join(root, name)))
const original = checksum()
for (const name of files) copyFileSync(join(root, name), join(dest, name), constants.COPYFILE_EXCL)
function open() {
  const c = new DatabaseSync(join(dest, base))
  c.exec('PRAGMA recursive_triggers=ON; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;')
  assert.equal(c.prepare('PRAGMA user_version').get().user_version, 1)
  return c
}
const summarized = (c) => {
  const names = c
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
  return names.map(({ name }) => {
    assert.match(name, /^[a-z0-9_]+$/i)
    const rows = c
      .prepare('SELECT * FROM "' + name + '"')
      .all()
      .map((row) => JSON.stringify(row))
      .sort()
    return [name, rows.length, sha(rows.join('\n'))]
  })
}
const guard = (c) =>
  c.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='trigger' AND name='locked_take_contents'").get()
    .n
let c = open()
assert.equal(guard(c), 0)
const before = summarized(c)
const versions = c
  .prepare(
    "SELECT v.id,v.raw_text,v.preflight_report_json,a.artifact_sha256 FROM prompt_versions v JOIN audit_events a ON a.target_id=v.id AND a.event_type='prompt_versioned'"
  )
  .all()
assert.equal(versions.length, 2)
const work = realpathSync(join(root, '봄날 작업실', '작품', '01_파도_우체국', '01화'))
for (const v of versions) {
  const receipt = JSON.parse(v.preflight_report_json)
  const path = realpathSync(join(work, receipt.file))
  assert.ok(path.startsWith(work + '/'))
  assert.equal(readHash(path), v.artifact_sha256)
  const doc = JSON.parse(readFileSync(path))
  assert.equal(doc.id, v.id)
  assert.equal(doc.draft.id, doc.scene)
  assert.equal(doc.raw, v.raw_text)
  assert.deepEqual(doc.receipt, receipt)
}
const upgrade = readFileSync('src-tauri/migrations/take_lock.sql', 'utf8')
c.exec('BEGIN IMMEDIATE;' + upgrade + 'ROLLBACK;')
assert.equal(guard(c), 0)
assert.deepEqual(summarized(c), before)
c.exec('BEGIN IMMEDIATE;' + upgrade + 'COMMIT;')
c.close()
c = open()
assert.equal(guard(c), 1)
assert.deepEqual(summarized(c), before)
assert.deepEqual(c.prepare('PRAGMA foreign_key_check').all(), [])
assert.equal(c.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
c.close()
assert.deepEqual(checksum(), original)
console.log(
  JSON.stringify({
    fixture: 'P2-bg4',
    tables: before.length,
    rows: before.reduce((acc, row) => acc + row[1], 0),
    snapshot: sha(JSON.stringify(before)),
    published: versions.length,
    rollback: 'ok',
    reopen: 'ok',
    integrity: 'ok',
    foreignKeys: 0,
    changedSourceFiles: 0,
    changedRows: 0,
  })
)
