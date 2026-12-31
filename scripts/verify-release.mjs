import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

function requireMatch(ok, message) {
  if (!ok) throw Error(message)
}

export function verifyBundle(app, version, { stapled = false } = {}) {
  const root = join(app, 'Contents')
  const files = readdirSync(app, { recursive: true, withFileTypes: true })
  requireMatch(
    files.every((f) => f.isFile() || f.isDirectory()),
    '앱 내부 링크 또는 특수 파일'
  )
  const known = [
    'Info.plist',
    ...(stapled ? ['CodeResources'] : []),
    'MacOS/yeoreum-studio',
    '_CodeSignature/CodeResources',
    'Resources/icon.icns',
    ...['COPYING.LGPLv2.1', 'LICENSE.md', 'NOTICE.md', 'THIRD_PARTY.txt', 'ffmpeg', 'ffprobe'].map(
      (name) => 'Resources/media/' + name
    ),
    ...[
      'manifest.json',
      'page.js',
      'popup.css',
      'popup.html',
      'popup.js',
      'worker.js',
      'sites/capcut.json',
      'sites/dreamina.json',
      'sites/gemini.json',
      'sites/higgsfield.json',
      'sites/xbrush.json',
    ].map((name) => 'Resources/extension/' + name),
  ]
  const list = new Set(files.filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)))
  requireMatch(
    list.size === known.length && known.every((path) => list.has(join(root, path))),
    '제품 파일 목록 불일치'
  )
  const read = (bin, args) =>
    execFileSync('/usr/bin/' + bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const plist = read('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(root, 'Info.plist')])
  const ext = JSON.parse(readFileSync(join(root, 'Resources/extension/manifest.json'), 'utf8'))
  requireMatch(plist === version && ext.version === version, '제품 버전 불일치')
  const binary = join(root, 'MacOS/yeoreum-studio')
  const data = readFileSync(binary)
  for (const symbol of [
    'ys_qa_background',
    'STUDIO_QA_CASE',
    'STUDIO_QA_RUN',
    'STUDIO_QA_CANVAS',
    'benchmarkTest',
    'window.updateTest',
    'updatenew',
    'editionsTest',
    'changesTest',
    'alignmentTest',
    'recordTest',
    'editrecordprep',
    'editrestoreverify',
    'restoreTest',
    'reviewNotesTest',
    'handoffTest',
    'editgivemake',
    'portableTest',
    'editpackmake',
    'editnotemake',
    'editalignmix',
    'editchangeprep',
    'editeditions',
    'editbenchlost',
  ]) {
    requireMatch(!data.includes(symbol), '시험 기능 포함')
  }
  for (const part of [binary, join(root, 'Resources/media/ffmpeg'), join(root, 'Resources/media/ffprobe')]) {
    requireMatch(read('lipo', ['-archs', part]) === 'arm64', '제품 아키텍처 불일치')
    read('codesign', ['--verify', '--strict', part])
  }
  read('codesign', ['--verify', '--strict', '--deep', app])
  if (stapled) read('xcrun', ['stapler', 'validate', app])
  return { version, files: list.size, arch: 'arm64', qa: false, localIntegrity: true }
}
