// Local package and restored archive are read-only. Tamper tests only touch private copies.
import { verifyBundle } from '../scripts/verify-release.mjs'
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const safe = (rel) => {
  assert.equal(realpathSync(rel).normalize('NFC'), resolve(rel).normalize('NFC'))
  return resolve(rel)
}
const [, stage, patch] = version.split('.')
const qa = safe('_검수/' + (patch === '0' ? stage + '단계' : '업데이트_' + version))
const app = safe('_작업/로컬빌드/' + version + '/여름스튜디오.app')
const restored = safe(join(qa, '압축본검사/여름스튜디오.app'))
const result = verifyBundle(app, version)
assert.deepEqual(verifyBundle(restored, version), result)
const inventory = (root) =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((x) => x.isFile())
      .map((f) => {
        const path = join(f.parentPath, f.name)
        return [path.slice(root.length + 1), createHash('sha256').update(readFileSync(path)).digest('hex')]
      })
  )
const native = inventory(app)
assert.deepEqual(native, inventory(restored))
const directory = mkdtempSync(join(qa, '배포시험-'))
const copy = (name, source = app) => {
  const dest = join(directory, name + '.app')
  execFileSync('/usr/bin/ditto', [source, dest])
  return dest
}
assert.throws(() => verifyBundle(app, '0.0.0'), /버전 불일치/)
const debug = copy('진단혼입')
copyFileSync('src-tauri/target/debug/yeoreum-studio', join(debug, 'Contents/MacOS/yeoreum-studio'))
assert.throws(() => verifyBundle(debug, version), /시험 기능 포함/)
const damaged = copy('변경')
appendFileSync(join(damaged, 'Contents/Resources/extension/popup.css'), '\n')
assert.throws(() => verifyBundle(damaged, version), /codesign/)
assert.notDeepEqual(native, inventory(damaged))
appendFileSync(join(damaged, 'Contents/Resources/test.json'), '{}')
assert.throws(() => verifyBundle(damaged, version), /파일 목록 불일치/)
assert.deepEqual(inventory(app), native)
assert.deepEqual(inventory(restored), native)
const notarization = {}
if (process.argv.includes('--stapled')) {
  const submitted = safe(join(qa, '공증/신청검사/여름스튜디오.app'))
  const signed = safe('_작업/로컬빌드/' + version + '-DeveloperID/여름스튜디오.app')
  const extracted = safe(join(qa, '공증/최종검사/여름스튜디오.app'))
  const options = { stapled: true }
  assert.throws(() => verifyBundle(submitted, version, options), /파일 목록 불일치/)
  assert.throws(() => verifyBundle(signed, version), /파일 목록 불일치/)
  const forged = copy('잘못된티켓', submitted)
  appendFileSync(join(forged, 'Contents/CodeResources'), 'invalid')
  assert.throws(() => verifyBundle(forged, version, options), /stapler|codesign/)
  const verified = verifyBundle(signed, version, options)
  assert.deepEqual(verifyBundle(extracted, version, options), verified)
  const signedFiles = inventory(signed)
  assert.deepEqual(inventory(extracted), signedFiles)
  const { 'Contents/CodeResources': ticket, ...payload } = signedFiles
  assert.deepEqual(payload, inventory(submitted))
  notarization.stapled = { ...verified, ticket, payloadIdentical: true, invalidTicketRejected: true }
}
console.log(
  JSON.stringify(
    { ...result, ...notarization, failClosed: ['version', 'debug', 'modified', 'extra', 'archiveMismatch'], native },
    null,
    2
  )
)
