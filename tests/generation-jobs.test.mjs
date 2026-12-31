import test from 'node:test'
import assert from 'node:assert/strict'
import {
  byFilter, costText, edition, jobKey, jobStatus, needsLookup, summarize, verifiedTake,
} from '../src/production/GenerationJobsModel.ts'

const pending = {
  scene: 'first', version: 'one', number: 1, state: 'unknown', submit: 'first-order',
  remote: 'studio', node: 'clip', authScope: 'team', image: false, ceiling: 4, settled: null,
}
const draft = { ...pending, draft: true, state: 'saved', submit: null, ceiling: null }
const free = { ...pending, state: 'succeeded', settled: 0, resource: 'completed', submit: 'zero' }
const charged = {
  ...free, scene: 'second', version: 'two', submit: 'second-order', settled: 2, take: 'take',
  method: 'user_confirmed', qa: 'pending',
}

test('검수에 열 수 있는 원본은 선택한 접수와 같은 씬, 발행판, 테이크여야 한다', async () => {
  const valid = { id: charged.take, version: charged.version, scene: charged.scene }
  const verify = async (request) => {
    assert.deepEqual(request, { op: 'connect', request: { kind: 'verify_receipt', submit: charged.submit } })
    return valid
  }
  assert.equal(await verifiedTake(verify, charged), 'take')
  for (const key of ['scene', 'version', 'id']) {
    await assert.rejects(verifiedTake(async () => ({ ...valid, [key]: 'other' }), charged), /변경/)
  }
  await assert.rejects(verifiedTake(verify, pending), /수령 기록/)
  await assert.rejects(verifiedTake(verify, { ...charged, blocked: '불일치' }), /수령 기록/)
})

test('과거 씬과 같은 씬의 판본, 접수 전 초안을 분리한다', () => {
  const other = { ...pending, submit: 'new', number: 2, version: 'newer' }
  const rows = [other, charged, pending, draft]
  assert.equal(new Set(rows.map(jobKey)).size, 4)
  assert.equal(edition(pending), 'v01')
  assert.equal(edition(other), 'v02')
  assert.deepEqual(byFilter(rows, '현재 씬', 'second'), [charged])
  assert.deepEqual(byFilter(rows, '미수령', 'second'), [other, pending])
  assert.deepEqual(byFilter(rows, '초안', 'second'), [draft])
  assert.deepEqual(byFilter(rows, '검수 전', 'first'), [charged])
  assert.equal(jobStatus(charged), '검수 전')
  assert.equal(jobStatus({ ...charged, locked: true }), '확정 잠금')
})

test('실제 0과 미정산, 상한 0의 미확인 및 원장 불일치를 구분한다', () => {
  const rows = [pending, { ...pending, ceiling: 0 }, free, charged, draft, { ...charged, blocked: '원장 확인' }]
  assert.deepEqual(summarize(rows), {
    held: 4, spent: 2, pending: 2, drafts: 1, unreceived: 3, unresolved: 1,
  })
  assert.match(costText(free), /실제 0 크레딧/)
  assert.match(costText(rows[1]), /실제 미확인/)
  assert.match(costText(draft), /예약 없음/)
  assert.equal(byFilter(rows, '미정산', 'second').length, 3)
})

test('재진입 조회는 접수된 원장만 대상으로 하며 정산 뒤 규격 누락도 찾는다', () => {
  const ready = { ...free, video: { width: 432, height: 768, duration: 4, fps: 24 } }
  assert.equal(jobStatus(free), '규격 확인 필요')
  assert.equal(jobStatus(ready), '영상 연결 대기')
  assert.equal(jobStatus({ ...pending, issue: 'cost_conflict' }), '비용 불일치 · 규격 확인 필요')
  assert.equal(jobStatus({ ...pending, state: 'failed' }), '생성 실패 · 정산 확인')
  assert.equal(needsLookup(pending), true)
  assert.equal(needsLookup(free), true)
  for (const row of [draft, charged, ready, { ...free, image: true }, { ...pending, authScope: null },
    { ...pending, blocked: '판본 불일치' }]) assert.equal(needsLookup(row), false)
})
