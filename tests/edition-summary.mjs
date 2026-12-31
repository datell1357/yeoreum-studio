// Summarize the predeclared five pairs only. Do not hide the separate pilot history.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '8단계')
const read = (file) => JSON.parse(readFileSync(file))
const log = readFileSync(join(qa, '실행이력.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
const indices = ['01', '02', '03', '04', '05']
const select = (run, scenario) => {
  const found = log.filter((x) => x.run === 'P3-s8' + run && x.scenario === scenario)
  assert.equal(found.length, 1, run)
  const [event] = found
  const row = read(join(root, '앱-' + event.run, scenario + '.json'))
  assert(event.ok && event.status === 0 && row.ok && row.background && !row.errors.length, run)
  assert.equal(row.checks.length, event.checks)
  return { event, row }
}
function stats(values) {
  assert(values.length > 0 && values.every((v) => Number.isFinite(v) && v >= 0))
  const sorted = values.toSorted((a, b) => a - b)
  const n = sorted.length
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2
  return { n, min: sorted[0], median, p95: sorted[Math.ceil(n * 0.95) - 1], max: sorted.at(-1) }
}
const compare = (before, after) => {
  const old = stats(before), next = stats(after)
  return { old, next, reductionPct: +((1 - next.median / old.median) * 100).toFixed(1) }
}
function sample(prefix, suffix, series) {
  const extended = ['prev', 'seek'].includes(prefix)
  const { event, row } = select(series + prefix + suffix, extended ? 'editseek' : 'editload')
  assert.equal(event.from, 'long' + suffix)
  if (!extended) return { time: event.time, open: row.openMs, end: row.seekMs }
  assert.equal(row.seeks.length, 20)
  // WebKit can set complete and naturalWidth before dispatching load.
  // Preserve both clocks, even when the event is delivered later.
  assert(row.seeks.every((v) => v.loadMs > 0 && v.ms >= v.inputMs && v.inputMs > 0))
  assert(row.paused.index > 43000 && row.paused.index < 43199)
  return { time: event.time, first: row.firstLoadMs, end: row.seeks[0].loadMs, seeks: row.seeks, play: row.playMs }
}
// Use the final metadata-preload series by default. An explicit empty argument selects the earlier trial.
const prefix = process.argv[2] ?? 'warm'
assert(/^[a-z]{0,6}$/.test(prefix))
const raw = indices.map((n, index) => {
  const old = sample('old', n, prefix), next = sample('new', n, prefix)
  const prior = sample('prev', n, prefix), current = sample('seek', n, prefix)
  assert.equal(old.time < next.time, index % 2 === 0)
  assert.equal(prior.time < current.time, index % 2 === 0)
  assert.deepEqual(prior.seeks.map((s) => s.index), current.seeks.map((s) => s.index))
  assert.equal(prior.seeks[0].index, 43199)
  const source = (run) => {
    const db = new DatabaseSync(join(root, '앱-P3-' + run, 'studio.sqlite'), { readOnly: true })
    try {
      const edit = db.prepare("SELECT json_extract(v,'$.timeline') t FROM docs WHERE k='production'").get()
      const { final } = JSON.parse(db.prepare("SELECT v FROM docs WHERE k='delivery'").get().v)
      const { clips } = JSON.parse(edit.t)
      assert.equal(clips.length, 300)
      assert.equal(new Set(clips.map((c) => c.take)).size, 1)
      assert(clips.every((c) => c.end - c.start === 144))
      assert.equal(final.frames, 43200)
      return { timeline: edit.t, hash: final.hash, stamp: final.stamp }
    } finally {
      db.close()
    }
  }
  const base = source('s7long' + n)
  for (const name of ['old', 'new', 'prev', 'seek'])
    assert.deepEqual(source('s8' + prefix + name + n), base)
  return { n, hash: base.hash, old, next, prior, current }
})
const metric = (name, x = 'prior', y = 'current') => compare(raw.map((r) => r[x][name]), raw.map((r) => r[y][name]))
const seek = (key) => raw.flatMap((r) => r[key].seeks.map((s) => s.loadMs))
const timings = {
  entry: metric('open', 'old', 'next'), legacyEnd: metric('end', 'old', 'next'),
  firstImage: metric('first'), endImage: metric('end'), repeated: compare(seek('prior'), seek('current')),
  playAfterSeek: metric('play'),
}
const copy = read(join(qa, '독립대조.json'))
assert(copy.ok && copy.total === 5 && copy.passed === 5)
for (const key of ['mp4', 'srt', 'audio', 'video', 'restart']) assert.equal(copy.matches[key], 5)
const deliveries = indices.map((n, i) => {
  const { row } = select('cut' + n, 'editeditions')
  select('cut' + n, 'editreceipt')
  const e = copy.results[i]
  assert.equal(e.baseline, 'P3-s7cut' + n)
  assert.equal(e.run, 'P3-s8cut' + n)
  assert.equal(e.audit.origin.hash, row.receipt.hash)
  assert.equal(e.redelivery.matchedFrames, 164)
  return { n, ms: row.deliverMs, audit: e.audit, oldFrameDiff: e.legacyReencode.differentFrames.length,
    newFrameDiff: e.redelivery.differentFrames.length, samplesPerChannel: e.delivered.decoded.samplesPerChannel }
})
timings.deliver = stats(deliveries.map((a) => a.ms))
function audit(run) {
  const dir = join(root, '앱-P3-' + run)
  const db = new DatabaseSync(join(dir, 'studio.sqlite'), { readOnly: true })
  try {
    const { work_dir: work } = db.prepare('select work_dir from projects').get()
    assert(work.normalize().startsWith(dir.normalize() + '/'))
    const rows = db.prepare("select id,target_id,artifact_sha256 from audit_events where event_type='timeline_exported' order by id").all()
    const files = readdirSync(join(work, '06_최종')).map((n) => n.normalize()).sort()
    assert(!files.some((n) => n.startsWith('.edit-')))
    return { rows, files }
  } finally {
    db.close()
  }
}
const probes = {
  unlocked: 'editunlock',
  badmovie: 'editdamaged', nosrt: 'editdamaged', linksrt: 'editdamaged', badmanifest: 'editdamaged',
  corrupt: 'editinvalid', halt: 'editcancel', during: 'editrace', rerender: 'editbenchpair'
}
const protection = {}
for (const [run, scenario] of Object.entries(probes)) {
  const { event, row } = select(run, scenario)
  const before = audit('s7' + event.from), after = audit('s8' + run)
  const added = ['corrupt', 'rerender'].includes(run) ? 1 : 0
  assert.deepEqual(after.rows.slice(0, before.rows.length), before.rows)
  assert.equal(after.rows.length, before.rows.length + added)
  assert.equal(after.files.length, before.files.length + added)
  assert(before.files.every((n) => after.files.includes(n)))
  if (run === 'during') {
    select(run, 'editempty')
    assert(row.rejectAfterMs > row.saveAfterMs && row.rejected.includes('바뀌었습니다'))
  }
  protection[run] = { scenario, newOutputs: added, kept: before.files.length, rejected: row.rejected,
    saveMs: row.saveAfterMs, rejectionMs: row.rejectAfterMs }
}
const totals = (rows) => ({ launches: rows.length, ok: rows.filter((r) => r.ok).length,
  checks: rows.reduce((n, r) => n + (r.checks || 0), 0) })
const measured = new RegExp('^P3-s8(' + prefix + '(old|new|prev|seek)|cut)0[1-5]$')
const main = log.filter((r) => measured.test(r.run) || Object.hasOwn(probes, r.run.slice(5)))
assert.equal(main.length, 40)
assert(main.every((e) => e.ok))
const results = {
  prefix, timings, deliveries, protection, raw, formal: totals(main), all: totals(log),
  exploratoryFailures: log.filter((r) => !r.ok).map((r) => r.run),
  gates: {
    open30: timings.entry.reductionPct >= 30,
    legacyEnd: timings.legacyEnd.next.median < timings.legacyEnd.old.median,
    endImage: timings.endImage.next.median < timings.endImage.old.median,
  }
}
console.log(JSON.stringify(results, null, 2))
