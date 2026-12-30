import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runAgent, validReceipts } from '../src/agent-loop.ts'
import { verifyCheckpoint } from '../src/agent-checkpoint.ts'
const call = { tool: 'wiki_query', args: { q: '대본' } }
function run(answers, execute = async () => ['확인'], observe = () => {}) {
  return runAgent({
    goal: '기획',
    ask: async (_, n) => answers[n - 1],
    execute,
    observe,
    stopped: () => false,
  })
}
test('완료는 검증한 영수증만 인용하고 원자료는 체크포인트에 남기지 않는다', async () => {
  const r = await run([{ calls: [call] }, { done: '완료', checked: [1] }])
  assert.equal(r.verified, true)
  assert.equal(await verifyCheckpoint('기획', r.proof), true)
  assert.equal(await verifyCheckpoint('다른 대화', r.proof), false)
  assert(!JSON.stringify(r.proof).includes('확인'))
  for (const bad of [[2], [0], [1, 1], [], ['1'], null]) assert(!validReceipts(bad, r.proof.proof))
  r.proof.proof[0].ok = false
  assert(!(await verifyCheckpoint('기획', r.proof)))
  await assert.rejects(run([{ done: '확인', checked: [1] }]), /결과 번호/)
})
test('실패 뒤 일괄 요청을 보류한다', async () => {
  let n = 0
  await assert.rejects(
    run([{ calls: [call, call, call] }, { done: '완료', checked: [] }], async () => {
      n++
      throw Error()
    }),
    /거절/
  )
  assert.equal(n, 1)
  const handoff = await run([{ handoff: '자료가 필요합니다.' }])
  assert(!handoff.verified)
})
test('허용 도구, 입력값, 배치 상한을 지킨다', async () => {
  for (const bad of [
    { tool: 'shell', args: {} },
    { tool: 'constructor' },
    { tool: 'wiki_query', args: { q: 'ok', path: 'bad' } },
  ])
    await assert.rejects(run([{ calls: [bad] }]), /도구/)
  await assert.rejects(run([{ calls: Array(17).fill(call) }]), /16개/)
  await assert.rejects(run(Array(4).fill({ calls: [] })), /네 번/)
  await assert.rejects(run(Array(5).fill({ calls: [call] })), /네 번/)
})
