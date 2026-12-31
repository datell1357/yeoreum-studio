import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import assert from 'node:assert/strict'
import { verifyBundle } from './verify-release.mjs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

if (process.platform !== 'darwin') throw Error('macOS에서 빌드하세요.')
const root = resolve(
  process.env.CARGO_TARGET_DIR || 'src-tauri/target',
  'release/bundle/macos/여름스튜디오.app'
)
const flags =
  process.env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ??
  (process.env.RUSTFLAGS ?? '').split(/\s+/).filter(Boolean)
flags.push('--remap-path-prefix=' + homedir() + '=/home/creator')
const env = {
  ...process.env,
  CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f'),
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '1',
}
const run = (cmd, args) => execFileSync(cmd, args, { env, stdio: 'inherit' })
run(process.execPath, [
  'node_modules/@tauri-apps/cli/tauri.js',
  'build',
  '--bundles',
  'app',
  '--',
  '--locked',
])
run(process.execPath, ['scripts/scope.mjs', '--app', root])
run('/usr/bin/plutil', ['-lint', root + '/Contents/Info.plist'])
console.log('제품 구성 대조', verifyBundle(root, JSON.parse(readFileSync('package.json', 'utf8')).version))
const media = resolve(root, 'Contents/Resources/media')
for (const name of ['ffmpeg', 'ffprobe']) {
  const binary = resolve(media, name)
  run(binary, ['-hide_banner', '-version'])
}
for (const name of ['NOTICE.md', 'LICENSE.md', 'COPYING.LGPLv2.1', 'THIRD_PARTY.txt']) {
  if (!statSync(resolve(media, name)).isFile()) throw Error('영상 도구 고지 파일 누락')
}
const source = resolve('src-tauri/extension')
const bundled = resolve(root, 'Contents/Resources/extension')
const files = (path) =>
  readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => resolve(e.parentPath, e.name).slice(path.length + 1))
    .sort()
const expected = files(source)
assert.deepEqual(files(bundled), expected)
for (const relative of expected) {
  assert.deepEqual(
    readFileSync(resolve(bundled, relative)),
    readFileSync(resolve(source, relative)),
    relative
  )
}
const manifest = JSON.parse(readFileSync(resolve(bundled, 'manifest.json'), 'utf8'))
assert.equal(manifest.version, JSON.parse(readFileSync('package.json', 'utf8')).version)
assert.equal(manifest.manifest_version, 3)
assert.equal(expected.filter((p) => p.startsWith('sites/')).length, 5)
console.log('확장 원본과 번들 대조', expected.length, '파일 일치')
