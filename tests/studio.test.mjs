import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeUpdate, chosenUpdate, isDirty, layout, listed, matches } from '../src/model.ts'
import { insertDictation } from '../src/dictation-text.ts'
test('1440, 1280, 분할 창에서 작업 영역을 확보한다', () => {
  for (const width of [768, 840, 1024, 1279, 1280, 1439, 1440, 1512, 1920]) {
    for (const left of [false, true])
      for (const right of [false, true]) {
        const l = layout(width, left, right)
        assert(l.stage >= (width >= 1440 ? 880 : 720))
        assert.equal(l.drawer, width < 1440 && right)
        if (width < 1280) assert(l.rail)
      }
  }
  assert.equal(layout(1440, true, true).stage, 880)
  assert.equal(layout(1280, true, false).stage, 1040)
  assert(layout(1280, true, true).rail)
})
test('미저장 원고는 외부 변경 전후에 자동 교체하지 않는다', () => {
  const d = { project: 'a', file: { rel: 'text', text: '시작', hash: 'a' }, body: '편집' }
  const f = { rel: 'text', text: '외부', hash: 'b' }
  const merged = mergeUpdate(d, f)
  assert.equal(merged.body, '편집')
  assert(chosenUpdate(merged, 'compare').compare)
  const keep = chosenUpdate(merged, 'keep')
  assert.equal(keep.file.hash, 'b')
  assert(isDirty(keep))
  assert.equal(keep.body, '편집')
  const reload = chosenUpdate(merged, 'reload')
  assert.equal(reload.body, '외부')
  assert(!isDirty(reload))
  assert.equal(mergeUpdate({ ...d, body: '시작' }, f).body, '외부')
})
test('한글 정규화와 분류 필터', () => {
  assert(matches('바다', '여름 바다'.normalize('NFD')))
  const p = [
    { title: '바다', genre: '드라마', series_group: '바다' },
    { title: '달', genre: '광고' },
  ]
  assert.equal(listed(p, '', '시리즈', '드라마', '이름순').length, 1)
  assert.equal(listed(p, '달', '단편', '', '이름순')[0].title, '달')
})
test('음성 전사는 참조 이름과 이모지를 훼손하지 않는다', () => {
  const name = '@{작품 이름}'
  assert.throws(() => insertDictation(name, 3, 3, '오류'))
  assert.throws(() => insertDictation('🎬', 1, 1, '오류'))
  assert.equal(insertDictation(name, name.length, name.length, '을 열어줘').text, name + '을 열어줘')
})
