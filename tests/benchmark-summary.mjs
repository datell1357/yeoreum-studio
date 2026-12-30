// Summarize the five numbered runs. Extra diagnostic runs never replace a sample.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
const root = '_검수/7단계/'
const file = (name) => readFileSync(root + name, 'utf8')
const json = (name) => JSON.parse(file(name))
const rows = file('과제이력.jsonl')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s))
const groups = { A: 'cut', B: 'spot', C: 'talk', D: 'drama', E: 'long' }
const n = [1, 2, 3, 4, 5]
const numbered = rows.filter(
  (r) => groups[r.group] && n.some((i) => r.run === 'P3-s7' + groups[r.group] + '0' + i)
)
const sum = (vs) => vs.reduce((a, b) => a + b, 0)
const summary = (records) => ({
  runs: records.length,
  ok: records.filter((r) => r.ok).length,
  checks: sum(records.map((r) => r.checks)),
})
const stat = (raw) => {
  assert.equal(raw.length, 5)
  assert(raw.every(Number.isFinite))
  return { raw, median: [...raw].sort((a, b) => a - b)[2], min: Math.min(...raw), max: Math.max(...raw) }
}
const app = (id, task) =>
  json('../앱-P3-s7' + id + '/' + (task === 'editload' ? task : 'editbench' + task) + '.json')
const rss = (r) =>
  Number(file(r.run + '-' + r.scenario + '.log').match(/(\d+)\s+maximum resident set size/)[1])
const time = {}
assert.equal(numbered.length, 65)
for (const row of rows) {
  const record = json('../앱-' + row.run + '/' + row.scenario + '.json')
  assert(
    row.ok && record.background && record.ok && !record.errors.length && record.checks.length === row.checks
  )
}
for (const [letter, stem] of Object.entries(groups)) {
  const here = numbered.filter((r) => r.group === letter)
  const get = (i) => here.filter((r) => r.run === 'P3-s7' + stem + '0' + i)
  const set = (fn) => stat(n.map((i) => fn(get(i), stem + '0' + i)))
  const part = {
    ...summary(here),
    processMs: set((list) => sum(list.map((r) => r.elapsed))),
    peakRssBytes: set((list) => Math.max(...list.map(rss))),
  }
  for (const name of new Set(here.map((r) => r.scenario))) {
    const row = (id) => get(id).find((r) => r.scenario === name)
    const data = n.map((i) => json('../앱-' + row(i).run + '/' + name + '.json'))
    const columns = {}
    for (const key of ['openMs', 'seekMs', 'abortMs', 'restoreMs', 'plainMs', 'captionMs'])
      if (key in data[0]) columns[key] = stat(data.map((x) => x[key]))
    for (const [i, item] of (data[0].timings ?? []).entries())
      columns[item.action + i + 'Ms'] = stat(data.map((x) => x.timings[i].ms))
    if (data[0].saves) columns.savesMs = data[0].saves.map((_, i) => stat(data.map((x) => x.saves[i].ms)))
    columns.processMs = stat(n.map((i) => row(i).elapsed))
    columns.rssBytes = stat(n.map((i) => rss(row(i))))
    part[name] = columns
  }
  time[letter] = part
}
const comparisons = []
let outputs = 0,
  totalFrames = 0
for (const i of n) {
  const read = (stem, t) => {
    const id = stem + '0' + i
    const e = json('독립검사/' + id + '-' + t + '.json')
    assert(e.run === 'P3-s7' + id && e.background && e.scenario === 'editbench' + t)
    for (const v of Object.values(e.files)) {
      outputs++
      totalFrames += Number(v.v.nb_frames)
    }
    return e
  }
  const a = read('cut', 'same')
  assert(a.audio.preAndPostPCM && a.audio.compressedOutsideWith4FrameGuard && a.restoredEquality.audio)
  for (const k of ['captioned', 'fixed', 'original', 'restored'])
    assert.deepEqual(a[k + 'Order'], a.plainOrder)
  assert.equal(a.plainOrder.length, 164)
  assert.equal(a.burned.length, 20)
  const speech = ['original', 'fixed'].map((key) =>
    file('음성대조/' + key + i + '.txt')
      .trim()
      .normalize('NFC')
  )
  assert.deepEqual(
    speech.map((v) => v.replace(/\s|\./g, '')),
    ['안녕하세요오늘은날씨가나쁩니다', '안녕하세요오늘은날씨가좋습니다']
  )
  const b = read('spot', 'spot')
  assert.deepEqual(
    b.orientation.map((v) => v.distinct),
    [360, 360]
  )
  const c = read('talk', 'talk')
  assert(c.interview.match && c.interview.overlay.length === 20)
  const episodes = ['one', 'two', 'three'].map((k) => read('drama', k).episode)
  for (const e of episodes) {
    assert(e.audio && e.captions.length === 48)
    assert.deepEqual(e.references, episodes[0].references)
  }
  const e = read('long', 'long')
  assert(e.long.bad === 0 && e.long.decoded === 43200 && e.long.reused === 299)
  const differences = a.restoredEquality.differences ?? []
  comparisons.push({
    i,
    upgrade: a.upgradeEquality.video,
    restore: a.restoredEquality.video,
    differentFrames: differences.length,
    minPsnr: differences.length ? Math.min(...differences.map((x) => x.psnr)) : null,
    speech,
    interview: c.interview.removedMaxFrameRms,
    episode: episodes.map((q) => q.phrase),
    long: e.long.decoded,
    cutInput: app('cut0' + i, 'change').inputs[0].hash,
  })
}
const boardFiles = readdirSync(root + '정렬검증').filter((n) => n.endsWith('.log'))
const boards = boardFiles.map((name) => {
  const log = json('정렬검증/' + name)
  assert(log.status === 'PASS' && !log.violations.length)
  return { name: name.slice(0, -4), nodes: log.node_count, edges: log.edge_count }
})
assert(numbered.every((row) => boards.some((b) => row.run === 'P3-s7' + b.name)))
const hand = json('인계/교환검사.json')
assert.equal(hand.length, 15)
assert.equal(new Set(hand.map((e) => e.run)).size, 15)
const { results, editor, pairs } = json('공통판독.json')
assert(editor.length === 14 && editor.every((x) => x.matched))
const pack = json('배포시험.json')
assert(pack.localIntegrity && pack.version === '0.7.0' && !pack.qa && pack.failClosed.length === 5)
const boot = json('제품시작.json')
assert(!boot.visible && !boot.focus && boot.version === pack.version && boot.boot && boot.isolated)
const blind = json('눈가림/무응답.json')
const rivals = json('경쟁앱/종합.json')
const data = {
  paired: { studioMs: stat(pairs.map((p) => p.studioMs)), shotyMs: stat(pairs.map((p) => p.shotyMs)), pairs },
  numbered: summary(numbered),
  overall: summary(rows),
  outputs,
  totalFrames,
  time,
  comparisons,
  boards,
  exchange: sum(hand.map((v) => v.readers.length)),
  relocated: hand.filter((x) => x.relocated).length,
  editorChecks: editor.length,
  boot,
  caption: results.map(({ studio, shoty }) => [studio.frames, shoty.frames]),
  rivals: rivals.totals,
  judges: blind.judges,
  goal: blind.goal,
}
console.log(JSON.stringify(data, null, 2))
