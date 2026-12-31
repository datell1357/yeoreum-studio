import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { results } from '../src-tauri/extension/page.js'

test('확장자 없는 이미지는 PNG로 단정하지 않고 선택한 결과만 수신부로 보낸다', async () => {
  const origin = 'https://gemini.google.com'
  const window = {}
  window.top = window
  const images = ['/result/42?name=preview.png', '/photo.JPEG', '/sheet.png', 'http://example.org/a'].map(
    (src) => ({ tagName: 'IMG', src, naturalWidth: 640, naturalHeight: 480, getClientRects: () => [{}] })
  )
  const collect = runInNewContext('(' + results.toString() + ')', {
    window, URL, TextEncoder, crypto: webcrypto,
    location: { origin, href: origin + '/' },
    document: { querySelectorAll: () => images },
    getComputedStyle: () => ({ visibility: 'visible' }),
  })
  const list = await collect(origin, 'image', null)
  assert.deepEqual(Array.from(list, (item) => item.ext), ['ysimage', 'jpeg', 'png'])
  assert.ok(list.every((item) => !item.url))
  const selected = await collect(origin, 'image', list[0].id)
  assert.equal(selected[0].url, origin + images[0].src)
  assert.ok(selected.slice(1).every((item) => !item.url))
})
