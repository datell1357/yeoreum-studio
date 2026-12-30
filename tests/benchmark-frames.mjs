// Independent full-resolution cross-check of the two editors and the imported strips.
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
const root = realpathSync('_검수/7단계')
const json = (p) => JSON.parse(readFileSync(p))
const cmp = join(root, '경쟁앱')
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
function pixels(dir, rel, w = 480, h = 854) {
  const path = realpathSync(join(dir, rel))
  assert(path.normalize('NFC').startsWith(resolve(dir).normalize('NFC') + '/'))
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-xerror',
      '-cpucount',
      '1',
      '-nostdin',
      '-threads',
      '1',
      '-i',
      path,
      '-an',
      '-vf',
      'crop=' + w + ':' + h + ',format=gray',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 120 * 1024 ** 2 }
  )
}
function bright(dir, plain, withCaption) {
  const a = pixels(dir, plain),
    b = pixels(dir, withCaption)
  const n = 480 * 854
  assert(a.length === 164 * n && a.length === b.length)
  const changes = Array.from({ length: 164 }, (_, k) => {
    let light = 0,
      peak = 0
    for (let y = 530; y < 760; y++)
      for (let x = 150; x < 330; x++) {
        const i = k * n + y * 480 + x
        const d = b[i] - a[i]
        if (d >= 32) light++
        peak = Math.max(peak, d)
      }
    return { k, light, peak }
  })
  const visible = changes.filter((x) => x.light >= 48).map((x) => x.k)
  const outside = visible.filter((f) => f < 60 || f >= 80)
  return { frames: visible.length, first: visible[0], last: visible.at(-1), outside, changes }
}
const results = []
for (let i = 1; i <= 5; i++) {
  const sa = readdirSync(cmp).filter((n) => n.startsWith('SA' + i + '-'))
  assert.equal(sa.length, 1)
  const path = join(cmp, sa[0])
  const recipe = json(join(path, 'receipt.json'))
  const test = join(root, '..', '앱-P3-s7cut0' + i)
  const own = json(join(test, 'editbenchsame.json'))
  assert(own.ok && own.background && recipe.passed && recipe.intact)
  const dir = join(test, '봄날 작업실/작품/01_파도_우체국/01화')
  for (const out of recipe.outputs) assert.equal(hash(join(path, out.label + '.mp4')), out.sha256)
  for (const out of [own.plain, own.captioned]) assert.equal(hash(join(dir, out.file)), out.hash)
  results.push({
    i,
    studio: bright(dir, own.plain.file, own.captioned.file),
    shoty: bright(path, 'base.mp4', 'caption.mp4'),
  })
}
const editor = []
for (const key of ['cut01', 'talk01', 'long01']) {
  const root2 = join(root, '인계', '다른 위치 ' + key)
  const media = json(join(root2, '확인.json')).Video
  const files = readdirSync(root2)
    .filter((n) => /^재생_\d+\.png$/u.test(n.normalize('NFC')))
    .sort()
  const w = key === 'cut01' ? 432 : 480,
    h = key === 'cut01' ? 768 : 854
  const cache = new Map()
  for (const file of files) {
    const at = Number(file.split('_')[1].split('.')[0]) - 1
    const c = media.find((c) => c.at <= at && at < c.at + c.length)
    const expected = c.start + at - c.at
    assert.equal(hash(join(root2, c.path)), c.digest)
    if (!cache.has(c.path)) cache.set(c.path, pixels(root2, c.path, w, h))
    const value = pixels(root2, file, w, h)
    const src = cache.get(c.path)
    const n = w * h
    assert.equal(value.length, n)
    const ranked = Array.from({ length: src.length / n }, (_, frame) => {
      let error = 0,
        edges = 0
      // Tone curves can shift grey values. Match adjacent-pixel differences across both axes.
      for (let j = 0; j < n; j += 3) {
        const start = frame * n + j
        const d = src[start] - value[j]
        error += Math.abs(d)
        if ((j % w) + 1 < w) edges += Math.abs(d - src[start + 1] + value[j + 1])
        if (j + w < n) edges += Math.abs(d - src[start + w] + value[j + w])
      }
      return {
        frame,
        mae: +(error / Math.ceil(n / 3)).toFixed(6),
        gradient: +(edges / Math.ceil(n / 3) / 2).toFixed(6),
      }
    }).sort((a, b) => a.gradient - b.gradient)
    editor.push({
      key,
      at,
      expected,
      matched: ranked[0].frame === expected && ranked[0].gradient < ranked[1].gradient,
      first: ranked[0],
      second: ranked[1],
    })
  }
}
const history = readFileSync(join(root, '과제이력.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s))
const pairs = []
let end = 0
for (const i of [1, 2, 3, 4, 5]) {
  const shoty = readdirSync(cmp).filter((n) => n.startsWith('PA' + i + '-'))
  const base = readdirSync(cmp).filter((n) => n.startsWith('SA' + i + '-'))
  assert(shoty.length === 1 && base.length === 1)
  const receipt = json(join(cmp, shoty[0], 'receipt.json'))
  const closed = json(join(cmp, shoty[0], 'save1.json'))
  assert(receipt.passed && receipt.intact && receipt.saves === 1 && closed.saved)
  assert.equal(closed.project, json(join(cmp, base[0], 'open1.json')).project)
  assert.equal(hash(join(cmp, shoty[0], 'caption.mp4')), receipt.outputs[0].sha256)
  const run = 'P3-s7pair0' + i
  const studio = history.filter((r) => r.run === run)
  assert(studio.length === 2 && studio.every((s) => s.ok))
  const studioStart = studio[0].time,
    studioEnd = studio[1].time + studio[1].elapsed
  const shotyStart = Date.parse(receipt.started),
    shotyEnd = Date.parse(receipt.ended)
  assert(i % 2 ? studioEnd <= shotyStart : shotyEnd <= studioStart)
  assert(Math.min(studioStart, shotyStart) >= end)
  end = Math.max(studioEnd, shotyEnd)
  const caseDir = join(root, '..', '앱-' + run)
  const { plain } = json(join(caseDir, 'editbenchsame.json'))
  const record = json(join(caseDir, 'editbenchpair.json'))
  const dir = join(caseDir, '봄날 작업실/작품/01_파도_우체국/01화')
  for (const out of [plain, record.captioned]) assert.equal(hash(join(dir, out.file)), out.hash)
  const sa = bright(cmp, base[0] + '/base.mp4', shoty[0] + '/caption.mp4')
  const own = bright(dir, plain.file, record.captioned.file)
  assert.equal(record.timings.length, 1)
  assert(record.background && record.ok && record.captioned.frames === 164 && receipt.exportMs > 0)
  pairs.push({
    i,
    studioStart,
    studioEnd,
    shotyStart,
    shotyEnd,
    studioMs: record.timings[0].ms,
    shotyMs: receipt.exportMs,
    studioVisible: own.frames,
    shotyVisible: sa.frames,
    studioOutside: own.outside,
    shotyOutside: sa.outside,
  })
}
console.log(JSON.stringify({ results, editor, pairs }, null, 2))
assert.equal(editor.length, 14)
assert(editor.every((s) => s.matched))
