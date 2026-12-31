// Start only the isolated, non-activating QA executable, one instance at a time.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import {
  realpathSync,
  readFileSync,
  existsSync,
  renameSync,
  symlinkSync,
  openSync,
  closeSync,
  appendFileSync,
} from 'node:fs'

const [group, ...runs] = process.argv.slice(2)
const groups = {
  A: ['same', 'change', 'reopen'],
  pair: ['same', 'pair'],
  B: ['spot'],
  C: ['talk'],
  reading: ['talk', 'reading'],
  D: ['one', 'two', 'three'],
  E: ['size', 'stop', 'move', 'lost', 'long', 'editload'],
  recovery: ['talk', 'move', 'lost', 'check'],
  all: ['same', 'change', 'reopen', 'spot', 'talk', 'one', 'two', 'three'],
}
assert(Object.hasOwn(groups, group) && runs.length > 0)
const app = resolve('src-tauri/target/debug/yeoreum-studio')
const names = execFileSync('/usr/bin/nm', [app], { maxBuffer: 100 * 1024 ** 2, encoding: 'utf8' })
assert.match(names, / T _ys_qa_background$/m)
const root = realpathSync('_검수')
const currentStudy = process.env.STUDIO_BENCH_VARIANT === '22'
const evidence = join(root, currentStudy ? '22단계' : '7단계')
assert.equal(realpathSync(evidence), evidence)
for (const suffix of runs) {
  assert.match(suffix, /^[a-z][a-z0-9]{1,15}$/)
  const run = (currentStudy ? 'P3-s22' : 'P3-s7') + suffix
  const data = join(root, '앱-' + run)
  assert(!existsSync(data))
  if (groups[group].includes('spot')) assert(existsSync(join(root, '7단계', '광고입력', '회전.mp4')))
  execFileSync(process.execPath, ['tests/pro-prepare.mjs', run])
  const dir = join(data, '봄날 작업실/작품/01_파도_우체국/01화/03_테이크')
  assert.equal(realpathSync(dir).normalize('NFC'), dir.normalize('NFC'))
  for (const step of groups[group]) {
    if (step === 'move') {
      const target = join(dir, '이동한 촬영본.mp4')
      assert(!existsSync(target))
      renameSync(join(dir, '촬영 시험.mp4'), target)
      symlinkSync('이동한 촬영본.mp4', join(dir, '임시 연결.mp4'))
      continue
    }
    const scenario = step === 'editload' ? step : 'editbench' + step
    const fd = openSync(join(evidence, run + '-' + scenario + '.log'), 'wx', 0o600)
    const time = Date.now()
    const child = spawnSync('/usr/bin/time', ['-l', '/usr/bin/nice', '-n', '14', app], {
      env: { ...process.env, STUDIO_QA_RUN: run, STUDIO_QA_CASE: scenario },
      stdio: ['ignore', fd, fd],
    })
    closeSync(fd)
    const path = join(data, scenario + '.json')
    const trace = existsSync(path) ? JSON.parse(readFileSync(path)) : {}
    const item = {
      run,
      group,
      scenario,
      time,
      elapsed: Date.now() - time,
      status: child.status,
      ok: trace.ok === true && trace.background === true && child.status === 0,
      checks: trace.checks?.length,
    }
    appendFileSync(join(evidence, '과제이력.jsonl'), JSON.stringify(item) + '\n')
    console.log(run, step, item.elapsed, item.ok)
    assert(item.ok, trace.failure || child.error?.message || '검증 앱의 격리 상태 및 로그 확인 필요')
  }
}
