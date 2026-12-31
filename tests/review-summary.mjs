// Assemble the independent decodes, signed receipts, measured DOM and GUI captures.
// Reads only the three test suites named here, never the active user's DB.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join, dirname } from 'node:path'
const args = process.argv.slice(2)
assert.equal(args.length, 3)
const root = realpathSync('_검수')
const qa = args.map((key) => {
  assert.match(key, /^P3-[a-zA-Z0-9_-]{1,32}$/)
  const dir = realpathSync(join(root, '앱-' + key))
  assert.equal(dirname(dir), root)
  return dir
})
const [main, orders, base] = qa
const read = (root, name) => JSON.parse(readFileSync(join(root, name + '.json'), 'utf8'))
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const captures = []
const runs = {}
function take(folder, key) {
  const r = read(folder, key)
  const name = key === 'create' && folder === orders ? 'setup' : key
  assert.equal(r.scenario, key)
  assert.ok(r.ok && r.background && r.errors.length === 0, key)
  assert.ok(r.checks.length > 0)
  const sizes = new Set()
  for (const shot of r.screens) {
    assert.deepEqual(shot.outer, [0, 0], shot.label)
    assert.deepEqual(shot.overflow, [], shot.label)
    assert.match(shot.label, /^[a-z0-9_]+$/)
    const png = readFileSync(join(folder, shot.label + '.png'))
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    const size = [png.readUInt32BE(16), png.readUInt32BE(20)]
    assert.deepEqual(size, shot.window)
    sizes.add(size.join('x'))
    captures.push({ name: shot.label, size, sha256: sha(png) })
  }
  runs[name] = { checks: r.checks.length, captures: r.screens.length, sizes: [...sizes], ms: r.timing.total }
  return r
}
const suite = ['bridge', 'review', 'reviewrestart', 'recheck', 'modes', 'disarmed']
const cases = Object.fromEntries(suite.map((k) => [k, take(main, k)]))
const cost = take(orders, 'orders')
const noteLayout = cases.reviewrestart.noteLayout
assert.deepEqual(
  noteLayout.map((m) => m.width),
  [1280, 1440]
)
for (const row of noteLayout) {
  assert.equal(row.boxes.length, 5)
  assert.ok(row.boxes.every((b) => b.overflow <= 1))
}
assert.ok(cases.modes.checks.some((c) => c.label.includes('중단 창이 다시 열리지 않음')))
const sum = (o) => Object.values(o).reduce((a, r) => a + r.checks, 0)
const screens = new Set(captures.map((r) => r.size.join('x')))
for (const name of ['1280x800', '1440x900']) assert.ok(screens.has(name))
assert.equal(new Set(captures.map((r) => r.name)).size, captures.length)
assert.equal(cost.checks.find((r) => r.label.startsWith('6종')).details.length, 6)
assert.equal(cost.local.count, 3)
assert.equal(cost.local.spent, '6')
assert.equal(cost.local.reserved, '0')
assert.equal(cost.local.remaining, '0')
assert.equal(cost.local.flat.all_flat, true)
assert.equal(cost.local.corrected.all_flat, false)
const headless = read(main, 'headless-player'),
  bridge = read(main, 'browser')
assert.equal(headless.count, 72)
assert.equal(headless.rows.length, 72)
assert.ok(headless.max <= 1)
assert.equal(bridge.browser, headless.product)
assert.equal(bridge.tests.length, 9)
assert.equal(bridge.siteProbes.length, 5)
assert.ok(bridge.offscreen)
assert.deepEqual(bridge.traffic, ['video', 'image'])
assert.ok(bridge.files.every((f) => f.unrelatedUntouched && f.inboxFiles === 0))
assert.equal(bridge.rounds.length, 2)
assert.deepEqual(bridge.rounds[0].files, bridge.rounds[1].files)
assert.deepEqual(bridge.rounds[0].raw, bridge.rounds[1].raw)
for (const round of bridge.rounds) {
  assert.equal(round.files.length, 3)
  assert.deepEqual(round.events, { generate: 0, buy: 0, submit: 0, enter: 0, input: 1, attach: 1 })
}
const { playback: frames, visible } = cases.recheck
assert.equal(frames.length, 72)
for (const [i, row] of headless.rows.entries()) {
  assert.equal(i, row.frame)
  assert.equal(frames[i].at, i)
  assert.deepEqual(frames[i].sha, row.pair)
}
const report = join(root, process.env.STUDIO_QA_REPORT==='4'?'4단계':'3단계')
const source = readFileSync(join(report, '독립실측.log'), 'utf8')
const oracle = JSON.parse(source.slice(source.indexOf('{\n  "run":')))
assert.equal(oracle.run, args[0])
assert.equal(oracle.stats.decoded.samples, visible.length)
for (const k of suite) assert.equal(oracle.checks[k], runs[k].checks)
const trace = [...oracle.trace.first, ...oracle.trace.second]
const decoded = trace.reduce((n, t) => n + t.count, 0)
assert.equal(decoded, 372)
assert.ok(trace.every((t) => t.maxError <= 1 && t.ambiguous === 0 && t.count === t.unique))
const regression = read(report, '기존기능대조')
assert.equal(regression.run, args[2])
assert.equal(regression.foreignKeyErrors, 0)
assert.equal(regression.background, true)
assert.ok(regression.passed > 0)
assert.equal(regression.creditReservations, 0)
for (const [k, c] of Object.entries(regression.checks))
  if (k !== 'linked') assert.equal(read(base, k).checks.length, c.passed)
const summary = {
  scope: {
    checks: sum(runs),
    captures: captures.length,
    regressionChecks: regression.passed,
    regressionCaptures: regression.images.length,
    overflow: 0,
    background: true,
  },
  layout: oracle.layout,
  noteLayout,
  extension: [bridge.waiting, bridge.done],
  runs,
  comparison: {
    ...oracle.stats,
    elapsed: oracle.elapsed,
    independent: decoded,
    unique: trace.every((t) => t.count === t.unique),
    maxError: Math.max(...trace.map((t) => t.maxError)),
    maxMean: Math.max(...trace.map((t) => t.maxMean)),
    strips: oracle.sampleCounts,
    headless: {
      count: headless.count,
      time: headless.ms,
      maxError: headless.max,
      matchedNative: frames.length,
    },
  },
  browser: {
    version: bridge.browser,
    negative: bridge.tests,
    selectors: bridge.siteProbes,
    downloads: bridge.downloads,
    events: bridge.rounds.map((r) => r.events),
    files: bridge.files,
  },
  ledger: cost.local,
  feedbackEntries: oracle.entries,
  release: cases.disarmed.ledger,
  captures,
}
console.log(JSON.stringify(summary, null, 2))
