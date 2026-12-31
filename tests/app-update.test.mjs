import assert from 'node:assert/strict'
import { test } from 'node:test'
import { updateMonitor } from '../src/app-update.ts'

const ok = { current: '1.9.0', latest: null, status: 'ok' }
const newer = { ...ok, latest: '1.10.0' }

test('시작 한 번, 복귀 10분, 자동 확인 1시간, 직접 확인은 즉시 실행', async (t) => {
  let calls = 0
  let now = 10_000
  t.mock.method(Date, 'now', () => now)
  const monitor = updateMonitor(async () => { calls++; return ok }, assert.fail)
  await monitor.check('start')
  await monitor.check('start')
  now += 599_999
  await monitor.check('focus')
  assert.equal(calls, 1)
  now++
  await monitor.check('focus')
  now += 3_599_999
  await monitor.check('timer')
  assert.equal(calls, 2)
  now++
  await monitor.check('timer')
  assert.equal(calls, 3)
  let text
  await monitor.press((s) => { text = s })
  assert.equal(calls, 4)
  assert.equal(text, '최신 버전 1.9.0')
})

test('조회와 열기 모두 중복 방지, 수동 발견 후 두 번째 동작으로만 요청', async () => {
  let reads = 0
  const opened = [], notices = []
  const notice = (s) => notices.push(s)
  const monitor = updateMonitor(async () => { reads++; return newer }, async v => { opened.push(v) })
  const busy = []
  const unlisten = monitor.subscribe(() => busy.push(monitor.snapshot().busy))
  await Promise.all([monitor.press(notice), monitor.press(notice)])
  assert.equal(reads, 1)
  assert.deepEqual(opened, [])
  assert.match(notices[0], /1\.10\.0.*한 번 더/)
  await Promise.all([monitor.press(notice), monitor.press(notice)])
  assert.deepEqual(opened, ['1.10.0'])
  assert.equal(notices.length, 2)
  assert.equal(monitor.snapshot().busy, null)
  assert.ok(busy.includes('check') && busy.includes('open'))
  unlisten()
})

test('실패는 확인된 새 버전을 지우지 않고, 이후 정상 확인 시 철회도 반영', async () => {
  let reply = newer
  const monitor = updateMonitor(async () => reply, assert.fail)
  await monitor.check('start')
  for (const status of ['missing', 'failed']) {
    reply = { ...ok, status }
    await monitor.check('manual')
    assert.equal(monitor.snapshot().latest, newer.latest)
  }
  reply = ok
  await monitor.check('manual')
  assert.equal(monitor.snapshot().latest, null)
})

test('자동 실패는 조용히 유지, 직접 확인한 미공개와 일시 오류를 구분', async () => {
  const notes = []
  const note = (text, bad) => notes.push([text, bad])
  let status = 'missing'
  const monitor = updateMonitor(async () => ({ ...ok, status }), assert.fail)
  await monitor.check('start')
  assert.deepEqual(notes, [])
  await monitor.press(note)
  status = 'failed'
  await monitor.press(note)
  assert.match(notes[0][0], /공개된 업데이트/)
  assert.match(notes[1][0], /실패/)
  assert.ok(notes.every(([text, bad]) => bad && !text.includes('최신')))
})

test('브리지 오류 뒤에도 재시도 가능하며 실패한 열기를 다운로드 성공으로 표시하지 않음', async () => {
  let calls = 0
  const notes = []
  const press = () => monitor.press((s, bad) => notes.push([s,bad]))
  const monitor = updateMonitor(async () => {
    if (!calls++) throw Error('offline')
    return newer
  }, async () => { throw Error('no browser') })
  await press()
  await press()
  await press()
  assert.equal(notes[0][1], true)
  assert.match(notes[2][0], /열지 못/)
  assert.equal(notes[2][1], true)
  assert.equal(monitor.snapshot().busy, null)
  assert.equal(monitor.snapshot().latest, '1.10.0')
})
