import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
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
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', root])
const media = resolve(root, 'Contents/Resources/media')
for (const name of ['ffmpeg', 'ffprobe']) {
  const binary = resolve(media, name)
  run('/usr/bin/codesign', ['--verify', '--strict', binary])
  run(binary, ['-hide_banner', '-version'])
}
for (const name of ['NOTICE.md', 'LICENSE.md', 'COPYING.LGPLv2.1', 'THIRD_PARTY.txt']) {
  if (!statSync(resolve(media, name)).isFile()) throw Error('영상 도구 고지 파일 누락')
}
