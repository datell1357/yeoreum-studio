// Change exactly one byte per generated QA file while the background-only negative test runs.
// Reject every non-fixture location. Keep the original in place and restore through the same descriptor.
import { execFileSync } from 'node:child_process'
import {
  constants,
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
  fsyncSync,
} from 'node:fs'
import { join, dirname, sep } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const run = process.argv[2]
assert.match(run, /^P3-s[45][a-z0-9_-]{1,24}$/)
const root = realpathSync('_검수')
const base = realpathSync(join(root, '앱-' + run))
assert.equal(dirname(base), root)
const project = join(base, '봄날 작업실', '작품', '01_파도_우체국', '01화')
const json = (name) => JSON.parse(readFileSync(join(base, name + '.json')))
const agenda = json('editschedule')
const report = json('editrestart')
assert.ok([agenda, report, json('editcheck')].every((r) => r.ok && r.background))
const movie = report.delivery.final
const manual = agenda.agenda.backups.find((b) => b.id.includes('_manual_'))
const video = json('입력자료').movies[0]
assert.equal(video.name, '인사 & 손짓.mp4')
const target = 'src-tauri/target/debug/yeoreum-studio'
assert.match(
  execFileSync('nm', [target], { encoding: 'utf8', maxBuffer: 32 << 20 }),
  / T _ys_qa_background$/m
)
const hash = (b) => createHash('sha256').update(b).digest('hex')
const saves = []
try {
  for (const [file, digest] of [
    [join(base, '백업', manual.id + '.json'), manual.hash],
    [join(project, '03_테이크', video.name), video.hash],
    [join(project, movie.file), movie.hash],
  ]) {
    assert.ok(file.startsWith(base + sep))
    assert.equal(realpathSync(file).normalize('NFC'), file.normalize('NFC'))
    const fd = openSync(file, constants.O_RDWR | constants.O_NOFOLLOW)
    const st = fstatSync(fd)
    assert.ok(st.isFile() && st.size > 100 && st.size < 32 * 1024 * 1024 && st.nlink === 1)
    const bytes = readFileSync(fd)
    assert.equal(hash(bytes), digest)
    const pos = st.size - 1
    saves.push({ fd, pos, original: bytes.subarray(pos), file, digest })
    assert.equal(writeSync(fd, Buffer.from([bytes[pos] ^ 1]), 0, 1, pos), 1)
    fsyncSync(fd)
    assert.notEqual(hash(readFileSync(file)), digest)
  }
  execFileSync(target, [], {
    env: { ...process.env, STUDIO_QA_RUN: run, STUDIO_QA_CASE: 'editguards' },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const check = json('editguards')
  assert.ok(check.ok && check.background)
} finally {
  const errors = []
  for (const { fd, pos, original, file, digest } of saves.reverse()) {
    try {
      assert.equal(writeSync(fd, original, 0, 1, pos), 1)
      fsyncSync(fd)
      assert.equal(hash(readFileSync(file)), digest)
    } catch (error) {
      errors.push(error)
    } finally {
      closeSync(fd)
    }
  }
  if (errors.length) throw new AggregateError(errors, '시험 자료 복원 실패')
  console.log('시험 파일 복구와 SHA-256 재검사', saves.length)
}
