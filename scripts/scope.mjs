import { readFileSync, readdirSync } from 'node:fs'
import { join, extname, relative } from 'node:path'
import assert from 'node:assert/strict'

const blocked = [
  'zc' + 're',
  'zc' + 'ut',
  'jiu' + 'jitsu',
  '/Users/' + 'yeoreum',
  '05_영상' + '생성엔진',
  'cine-' + 'acting',
  'take' + 'check',
  '00_' + '위키',
  '01_' + '에셋관리',
  '03_' + '영상제작',
  '127.0.0.1:' + '5180',
  '주짓' + '수',
  '지' + '크 전용',
].map((s) => s.toLowerCase())
const skip = new Set([
  'target',
  'gen',
  'node_modules',
  '.git',
  '.taste-skill',
  '_문서',
  '_검수',
  '_작업',
  '_워크트리',
  'AGENTS.md',
  'CLAUDE.md',
])
let files = 0
const hits = []
function scan(dir) {
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(file.name.normalize('NFC'))) continue
    const path = join(dir, file.name)
    if (file.isDirectory()) {
      scan(path)
      continue
    }
    if (!file.isFile() || ['.png', '.icns', '.woff2'].includes(extname(path))) continue
    files++
    const data = (relative('.', path) + '\n' + readFileSync(path, 'utf8')).normalize('NFC').toLowerCase()
    for (const word of blocked) if (data.includes(word)) hits.push({ path, word })
  }
}
scan('.')
assert.ok(files > 10)
if (process.argv[2] === '--app') {
  const previous = files
  scan(process.argv[3])
  assert.ok(files > previous + 1, '앱 실행 파일과 설정을 확인하세요.')
  console.log('macOS 앱 추가 검사', files - previous, '파일')
}
assert.deepEqual(hits, [])
console.log('제품 코드·설정·번들 검사', files, '파일, 금지 문자열 0건')
