import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const worker = readFileSync(new URL('../src-tauri/extension/worker.js', import.meta.url), 'utf8')
const url = 'https://media.example.org/result/42'
const filename = 'Yeoreum-12345678-1234-1234-1234-123456789abc.mp4'
const own = { id: 7, url, filename: '다운로드.mp4', byExtensionId: 'studio' }

function harness(download) {
  const listeners = new Set()
  const onDeterminingFilename = {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
  }
  const event = { addListener() {} }
  const chrome = {
    runtime: { id: own.byExtensionId, onMessage: event },
    storage: { session: {} },
    downloads: { onDeterminingFilename, onChanged: event, download },
  }
  let timeout
  const context = {
    chrome,
    setTimeout: (fn) => { timeout = fn },
    clearTimeout: () => { timeout = undefined },
  }
  const start = runInNewContext(worker.replace(/^import .*$/m, '') + '\ndownloadSelected', context)
  return {
    begin: () => start(url, filename),
    expire: () => timeout(),
    clean: () => !listeners.size && !timeout,
    suggest(item) {
      const replies = []
      for (const fn of [...listeners]) fn(item, (choice) => replies.push(choice))
      assert.equal(replies.length, 1)
      return replies[0]
    },
  }
}

test('Aside 파일명 결정이 다운로드 ID보다 앞서도 같은 확장과 주소에만 수신 이름을 제안한다', async () => {
  const h = harness(async (options) => {
    assert.deepEqual({ ...options }, { url, filename, conflictAction: 'uniquify', saveAs: false })
    assert.equal(h.suggest({ ...own, byExtensionId: 'other' }), undefined)
    assert.equal(h.suggest({ ...own, url: url + '0' }), undefined)
    assert.deepEqual({ ...h.suggest(own) }, { filename, conflictAction: 'uniquify' })
    return own.id
  })
  assert.equal(await h.begin(), own.id)
  assert.ok(h.clean())
})

test('다운로드 ID가 먼저 오면 해당 ID만 허용하고 취소·시간 초과 때 제안을 해제한다', async () => {
  const h = harness(async () => own.id)
  await h.begin()
  assert.equal(h.suggest({ ...own, id: 8 }), undefined)
  assert.equal(h.suggest(own).filename, filename)
  assert.ok(h.clean())
  await h.begin()
  h.expire()
  assert.ok(h.clean())
  const failed = harness(async () => { throw Error('취소') })
  await assert.rejects(failed.begin(), /취소/)
  assert.ok(failed.clean())
})
