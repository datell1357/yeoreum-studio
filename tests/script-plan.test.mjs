import test from 'node:test'
import assert from 'node:assert/strict'
import { fromScript, insertScript, parseScript, sampleScript } from '../src/production/script-plan.ts'
import { startProduction } from '../src/production/production.ts'
import { makeBoard, checkBoard } from '../src/production/board.ts'

test('대본을 줄별로 나누고 따옴표 안 대사와 동작을 분리한다', () => {
  const { beats, frames } = parseScript('\n' + sampleScript.replaceAll('\n', '\r\n\n'), 4)
  assert.equal(frames, 192)
  assert.deepEqual(beats.map((b) => b.pose), ['walk', 'stand', 'reach'])
  assert.equal(beats[1].dialogue, '아직 여기 있네.')
  assert.equal(parseScript('"걸어가" [내용]', 4).beats[0].pose, 'stand')
  assert.equal(parseScript('[1.25초] 인사한다.\n다음 줄', 2).frames, 78)
})
test('대본의 누락이나 시간 초과는 일부 적용하지 않는다', () => {
  for (const text of [' ', '[3초]', '[2] 의미', '[0초] 글', '[13초] 글', 'ㄱ'.repeat(241),
    '가\n'.repeat(25), '가\u0000나', '[12초] 글\n'.repeat(6)]) {
    const p = parseScript(text, 3)
    assert.ok(p.error)
    assert.equal(p.beats.length, 0)
  }
  assert.equal(parseScript('[12초] 글\n'.repeat(5), 3).frames, 1440)
})
test('기존 작품과 편집을 보존하고 새 블록의 연결과 동선을 검증한다', () => {
  const p = startProduction()
  p.timeline = { clips: [{ take: '기존' }] }
  p.blocks[0].scenes[0].request = '원문 보존'
  const prior = structuredClone(p)
  const block = fromScript(parseScript(sampleScript, 3).beats, '9:16', '드라마')
  assert.equal(block.scenes[0].request, '')
  assert.equal(block.scenes[0].scriptLine, '늦은 오후, 작업실로 천천히 걸어온다.')
  insertScript(p, block, false)
  assert.deepEqual(p.blocks[0], prior.blocks[0])
  assert.deepEqual(p.timeline, prior.timeline)
  assert.equal(p.current, block.scenes[0].id)
  assert.equal(block.scenes[2].aspect, '9:16')
  assert.deepEqual(block.scenes[1].cuts[0].actors[0].from, block.scenes[0].cuts[0].actors[0].to)
  assert.equal(checkBoard(makeBoard(p)).valid, true)
  const fresh = startProduction()
  insertScript(fresh, block, true)
  assert.equal(fresh.blocks.length, 1)
  assert.equal(makeBoard(fresh).nodes.length, 18)
  p.blocks = Array(99).fill(block)
  assert.throws(() => insertScript(p, block, false))
})
