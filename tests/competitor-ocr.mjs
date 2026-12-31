// 편집기 출력이 아닌, 이번 시험에서 만든 번인 표본의 별도 판독 시간.
import { join } from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { root, plain, save, fresh, trial, hash } from './competitor-local.mjs'

const [index, set = 's7trial01', key = 'captioned'] = process.argv.slice(2)
assert(/^s7[a-z]{1,14}\d{1,3}$/.test(set))
const options = { captioned: ['same', '한 구절만', 60, 80, 164], vertical: ['spot', '여름스튜디오', 12, 348, 360],
  horizontal: ['spot', '여름스튜디오', 12, 348, 360], insert: ['talk', '안녕하세요', 0, 23, 96] }
assert(Object.hasOwn(options, key))
const [task, text, start, end, count] = options[key]
const base = join(root, '_검수/앱-P3-' + set)
const report = JSON.parse(fs.readFileSync(plain(join(base, 'editbench' + task + '.json'))))
const render = report[key]
assert(report.ok && report.background && render.frames === count && render.fps === 24 && render.burn)
assert(/^06_최종\/최종_v\d+_[a-f0-9-]+\/최종\.mp4$/.test(render.file))
const file = join(base, '봄날 작업실/작품/01_파도_우체국/01화', render.file)
assert.equal(hash(file), render.hash)
const dir = fresh('OCR', index)
const { run, finish } = trial(dir, [file])
const fps = index === '0' ? 1 : 4
const result = { task: 'OCR', index, key, fps, set, directDesktop: false, text, start, end, count }
try {
  const data = JSON.parse(run('ocr', 'recognize', [file, String(fps), 'ko-KR', index === '0' ? '4' : String(count)]))
  save(join(dir, 'ocr.json'), data)
  const frames = data.frames.map(({ t, items }) => {
    const n = Math.round(t * 24)
    const found = items.some(i => i.text.normalize('NFC').replace(/[^가-힣]/g, '') === text.replaceAll(' ', ''))
    return { t, n, found, expected: n >= start && n < end }
  })
  result.sampled = frames.length
  result.positive = frames.filter(f => f.expected).length
  result.match = frames.filter(f => f.found && f.expected).length
  result.outside = frames.filter(f => f.found && !f.expected).length
  result.frames = frames
  assert(frames.length && new Set(frames.map(f => f.n)).size === frames.length)
  console.log(result.sampled, result.positive, result.match, result.outside)
} finally { finish(result) }
