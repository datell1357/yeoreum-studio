import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  stageKey,
  startProduction,
  current,
  cutAt,
  addScene,
  following,
  compile,
  describe,
  rawKey,
  rawOf,
  sheetPrompt,
  timeline,
  stamp,
  fields,
  chips,
} from '../src/production/production.ts'
import { makeBoard, checkBoard } from '../src/production/board.ts'
test('24fps 경계에서 컷 첫 프레임을 중복하지 않는다', () => {
  const cuts = current(startProduction()).shot.cuts
  cuts.push(following(cuts[0]))
  cuts[1].frames = 12
  assert.equal(cutAt(cuts, 47).local, 47)
  assert.deepEqual([cutAt(cuts, 48).i, cutAt(cuts, 48).local], [1, 0])
  assert.equal(cutAt(cuts, 60).local, 11)
  assert.equal(stamp(timeline(cuts)[1].end), '00:02:12')
  assert.equal(stamp(1442), '01:00:02')
  assert.deepEqual(cuts[1].camera.from, cuts[0].camera.to)
})
test('연출 트랙 여섯 개와 아홉 필드, 모델별 원문 분리', () => {
  const s = current(startProduction()).shot
  s.refs = [
    { role: 'character', name: '주인공' },
    { role: 'costume', name: '연회색 코트' },
  ]
  const c = s.cuts[0]
  c.actors[0].rightElbow = 50
  c.dialogue = '잘 왔어.'
  c.camera.lens = 41
  s.fields = describe(s, '단편')
  assert.equal(chips(c).length, 6)
  assert.equal(fields.length, 9)
  assert.ok(fields.every((k) => s.fields[k]))
  const text = compile(s.fields)
  for (const word of [
    '0~2초',
    '41mm',
    '@image1 주인공',
    '@image2 연회색 코트',
    '잘 왔어.',
    c.light.note,
    c.composition,
    c.edit,
    c.sound,
    '0/50°',
  ])
    assert.ok(text.includes(word), word)
  s.mode = 'raw'
  s.originals[rawKey(s)] = ' 원문\n'
  s.model = '다른 모델'
  assert.equal(rawOf(s), text)
  s.model = 'ComfyUI'
  assert.equal(rawOf(s), ' 원문\n')
})
test('공간 기준 선택, 광각·멀티컷과 변경 지시 분리', () => {
  const s = current(startProduction()).shot
  assert.throws(() => sheetPrompt('wide', s, '', '', ''))
  s.refs = [
    { name: '스툴', role: 'prop' },
    { name: '창가', role: 'space' },
  ]
  assert.match(sheetPrompt('wide', s, '', '문짝', ''), /@image2 창가.*3.5m.*반대쪽/)
  assert.match(sheetPrompt('multi', s, '', '', ''), /네 칸/)
  assert.throws(() => sheetPrompt('retouch', s, '스툴', '', ''))
  assert.match(sheetPrompt('retouch', s, '스툴', '다리', '시트'), /다리\n변경할 부분 · 시트/)
})
test('여러 블록과 복수 입력의 열·행·간격·연결 및 결함 검출', () => {
  const p = startProduction()
  current(p).shot.refs = Array.from({ length: 7 }, (_, i) => ({
    id: 'ref' + i,
    role: i % 2 ? 'character' : 'space',
  }))
  addScene(p, false, true)
  addScene(p, true, false)
  current(p).shot.refs = []
  const b = makeBoard(p)
  assert.equal(b.nodes.length, 28)
  assert.deepEqual(checkBoard(b), {
    valid: true,
    overlap: 0,
    reverse: 0,
    orphan: 0,
    spacing: 0,
    incomplete: 0,
  })
  const bad = structuredClone(b)
  bad.nodes[0].y = bad.nodes[1].y
  bad.edges[0].reverse()
  bad.edges.pop()
  const counts = checkBoard(bad)
  assert.equal(counts.overlap, 1)
  assert.equal(counts.reverse, 1)
  assert.equal(counts.orphan, 1)
  assert.equal(counts.valid, false)
})
import { dispatcher } from '../src/agent-dispatch.ts'
import { direction, observeScene } from '../src/production/direction.ts'

test('제작 채팅은 현재 컷의 제안만 생성하고 명시한 적용 전에는 수정하지 않는다', async () => {
  const p = startProduction(),
    s = current(p).shot
  s.cuts.push(following(s.cuts[0]))
  const second = s.cuts[1],
    original = structuredClone(p)
  const proposals = []
  const state = {
    ready: true,
    phase: 3,
    flags: { current: { busy: false } },
    latest: { current: p },
    time: { current: () => 48 },
    allVersions: [],
  }
  const dispatch = dispatcher(
    () => assert.fail('로컬 명령에서 외부 호출 발생'),
    {},
    { id: 'project' },
    (v) => proposals.push(v),
    () => state
  )
  const request = { tool: 'scene_3d_camera', args: { text: '/렌즈 50밀리' } }
  const reply = await dispatch(request)
  assert.equal(reply.proposed, true)
  assert.equal(reply.saved, false)
  assert.deepEqual(proposals, [{ tool: 'scene_edit', text: request.args.text, scene: s.id, cut: second.id }])
  assert.match(await dispatch({ tool: 'scene_inspect', args: {} }), /컷 02/)
  await assert.rejects(dispatch({ ...request, tool: 'scene_3d_pose' }), /다릅니다/)
  state.flags.current.busy = true
  await assert.rejects(dispatch(request), /제작 화면/)
  assert.deepEqual(p, original)
  direction(request.args.text, p, 48).change(s, p)
  assert.equal(second.camera.lens, 50)
  assert.equal(s.cuts[0].camera.lens, current(original).shot.cuts[0].camera.lens)
  assert.match(observeScene('scene_inspect', p, 48, []), /50mm/)
})
test('범위 밖 명령, 외부 실행, 잘못된 시트와 좌표는 거부한다', () => {
  const p = startProduction(),
    before = structuredClone(p)
  for (const text of [
    '/렌즈 7',
    '/렌즈 301',
    '/렌즈 42.9',
    '/렌즈 1e2',
    '/컷 0',
    '/컷 1441',
    '/카메라 1 2',
    '/조명 12.5',
    '/동선 1 2 0 -101',
    '/블록 10 값',
    '/광각',
    '/배우 0 걷기',
    '/소품 /tmp/box.glb',
    '/출력 2장',
    '/생성 실행',
    '/씬 삭제',
    '/조립 후 제출',
    '/배우 1 걷기\n/렌즈 70',
  ])
    assert.throws(() => direction(text, p, 0), undefined, text)
  assert.deepEqual(p, before)
})
test('연출 명령과 블록 편집, 원문 조립은 서로의 입력과 다른 모델의 원문을 유지한다', () => {
  const p = startProduction(),
    s = current(p).shot
  s.originals[rawKey(s)] = '기존 문장'
  s.originals['local/예비'] = '다른 모델'
  s.mode = 'raw'
  for (const item of [
    '/동선 1 0.4 0 -1',
    '/조명 0',
    '/카메라 2 1.5 4',
    '/대사 한 줄\n다음 줄',
    '/블록 04 늦여름 숲',
  ]) {
    direction(item, p, 0).change(s, p)
  }
  const c = s.cuts[0]
  assert.deepEqual(c.camera.from, [2, 1.5, 4])
  assert.deepEqual(c.camera.from, c.camera.to)
  assert.deepEqual(c.actors[0].to, [0.4, 0, -1])
  assert.equal(c.light.intensity, 0)
  assert.equal(c.dialogue, '한 줄\n다음 줄')
  assert.equal(s.fields[fields[3]], '늦여름 숲')
  assert.equal(s.originals[rawKey(s)], '기존 문장')
  direction('/조립', p, 0).change(s, p)
  assert.equal(s.originals[rawKey(s)], compile(s.fields))
  assert.equal(s.originals['local/예비'], '다른 모델')
})
test('새 씬에 다른 씬의 발행·테이크 기록이 섞이지 않는다', () => {
  const p = startProduction(),
    s = current(p).shot
  const versions = [
    {
      scene: s.id,
      summary: '이번 장면',
      number: 2,
      delta: [
        ['=', '가'],
        ['+', '나'],
      ],
      results: [{ code: 'T07', locked: true }],
    },
  ]
  assert.match(observeScene('take_list', p, 0, versions), /T07 · v02 확정/)
  assert.match(observeScene('prompt_diff_read', p, 0, versions), /이번 장면\n\+ 나/)
  direction('/씬 추가', p, 0).change(s, p)
  assert.match(observeScene('take_list', p, 0, versions), /없습니다/)
  assert.match(observeScene('prompt_diff_read', p, 0, versions), /없습니다/)
  assert.match(observeScene('board_inspect', p, 0, versions), /겹침 0 · 역방향 0 · 고립 0/)
})
test('프리비즈 갱신은 화면과 시간 변경에만 반응한다', () => {
  const s = current(startProduction()).shot,
    before = stageKey(s)
  s.notes = '편집 메모'
  s.cuts[0].light.note = '낮'
  s.cuts[0].sound = '평소보다 작게'
  s.cuts[0].title = '컷 수정'
  assert.equal(stageKey(s), before)
  s.cuts[0].frames++
  assert.notEqual(stageKey(s), before)
  s.cuts[0].frames--
  s.cuts[0].camera.lens++
  assert.notEqual(stageKey(s), before)
})
