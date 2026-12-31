// Run explicitly from the QA project root. The extension always comes from this worktree.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const modulePath = process.argv[2] || fileURLToPath(new URL('./extension-browser.mjs', import.meta.url))
const { start, waitFor } = await import(pathToFileURL(modulePath).href)
const extension = fileURLToPath(new URL('../src-tauri/extension', import.meta.url))
const dreamina = 'https://dreamina.capcut.com/'
const capcut = 'https://www.capcut.com/'
const command = { prompt: '여름스튜디오 입력 대조', requires_human_submit: true, files: [] }
const expected = createHash('sha256').update(command.prompt).digest('hex')

// No whitespace nodes between the guide, the editor separator and the trailing break.
const editor = (content) =>
  '<div class="prompt-editor"><div class="tiptap ProseMirror" contenteditable="true" ' +
  'role="textbox" aria-label="프롬프트">' + content + '</div></div>'
const guide = (extra = '') =>
  '<span class="document-placeholder-widget ProseMirror-widget" contenteditable="false">' +
  '장면을 설명하세요.' + extra + '참조를 추가하세요.' + '</span>'
const paragraph = (content, source = '') =>
  `<p data-document-placeholder="">${content}<img class="ProseMirror-separator" alt=""${source}>` +
  '<br class="ProseMirror-trailingBreak"></p>'
// Empty presentation elements stand in for the signed-in editor's mention tip.
const mention = '<button type="button" aria-label="@ 멘션"><svg role="presentation"><g><path/></g></svg></button>'
const empty = editor(paragraph(guide(mention)))
const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAkQBADs='
const image = `<img src="${pixel}">`
const widget = '<span contenteditable="false" class="ProseMirror-widget"></span>'
const cases = [
  ['초안', editor('<p>보존할 초안</p>')],
  ['안내문 옆 초안', editor(paragraph(guide() + '보존할 초안'))],
  ['실제 이미지', editor('<p>' + image + '</p>')],
  ['안내문 안의 이미지', editor(paragraph(guide(image)))],
  ['구분 이미지에 src 지정', editor(paragraph(guide(), ` src="${pixel}"`))],
  ['구분 이미지에 srcset 지정', editor(paragraph(guide(), ` srcset="${pixel} 1x"`))],
  ['비편집 위젯', editor('<p>' + widget + '<br></p>')],
  ['안내문 대신 비편집 위젯', editor(paragraph(widget))],
  ['안내문 안의 비편집 위젯', editor(paragraph(guide(widget)))],
  ['임의의 도움말', editor(paragraph(guide('<button type="button">저장</button>')))],
  ['버튼 옆 추가 위젯', editor(paragraph(guide(mention + widget)))],
  ['멘션 버튼 2개', editor(paragraph(guide(mention + mention)))],
  ['중복 안내문', editor(paragraph(guide() + guide()))],
  ['중복 입력칸', empty + empty],
]
const html =
  '<!doctype html><meta charset="utf-8"><title>ys-local-guide</title>' +
  `<link rel="icon" href="${pixel}"><form><main>${empty}` +
  '</main><button type="button">생성</button><button type="button">결제</button></form>'

// This runs in the loaded extension. Keep its packaged selectors and origins intact.
async function inject(url, site, documentId, payload) {
  const tabs = await chrome.tabs.query({ url })
  if (tabs.length !== 1 || tabs[0].url !== url || tabs[0].title !== 'ys-local-guide')
    throw Error('격리된 시험 탭을 확인하세요.')
  const { fields } = await import(chrome.runtime.getURL('page.js'))
  const spec = await (await fetch(chrome.runtime.getURL('sites/' + site + '.json'))).json()
  return chrome.scripting.executeScript({
    target: { tabId: tabs[0].id, ...(documentId ? { documentIds: [documentId] } : { frameIds: [0] }) },
    world: 'ISOLATED',
    func: fields,
    args: [spec, payload],
  })
}

const expression = (fn, ...args) => `(${fn})(...${JSON.stringify(args)})`
async function testTab(browser, popup) {
  const { targetId } = await browser.cdp('Target.createTarget', { url: 'about:blank', background: true })
  const { sessionId } = await browser.cdp('Target.attachToTarget', { targetId, flatten: true })
  // Drive only the isolated headless test tab. Hidden editors can suspend their timers.
  await browser.cdp('Target.activateTarget', { targetId })
  const send = (method, params) => browser.cdp(method, params, sessionId)
  await send('Page.enable')
  await send('Network.enable')
  await send('Network.setBypassServiceWorker', { bypass: true })
  await send('Network.setCacheDisabled', { cacheDisabled: true })
  await send('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  })
  const { frameTree } = await send('Page.getFrameTree')
  let pending, failure
  const served = []
  async function respond({ requestId, request, resourceType, frameId }) {
    if (
      resourceType !== 'Document' ||
      frameId !== frameTree.frame.id ||
      request.method !== 'GET' ||
      request.url !== pending
    ) {
      failure = Error('예상하지 않은 요청을 차단했습니다.')
      return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
    }
    pending = null
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'text/html; charset=utf-8' },
        { name: 'Cache-Control', value: 'no-store' },
        { name: 'X-DNS-Prefetch-Control', value: 'off' },
        {
          name: 'Content-Security-Policy',
          value: "default-src 'none'; img-src data:; base-uri 'none'; form-action 'none'",
        },
      ],
      body: Buffer.from(html).toString('base64'),
    })
    served.push(request.url)
  }
  browser.events.on('Fetch.requestPaused', (event, id) => {
    if (id === sessionId) respond(event).catch((error) => { failure = error })
  })
  // Intercept every request before the first navigation and keep interception until browser shutdown.
  await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  async function evaluate(fn, ...args) {
    if (failure) throw failure
    const reply = await send('Runtime.evaluate', {
      expression: expression(fn, ...args), awaitPromise: true, returnByValue: true,
    })
    if (failure) throw failure
    assert.ok(!reply.exceptionDetails, '로컬 시험 문서 확인 실패')
    return reply.result.value
  }
  let current, documentId
  async function load(url) {
    assert.ok([dreamina, capcut].includes(url) && !served.includes(url))
    pending = url
    const navigation = await send('Page.navigate', { url })
    assert.ok(!navigation.errorText, '로컬 응답으로 문서를 열 수 없습니다.')
    await waitFor(async () => {
      if (failure) throw failure
      if (!served.includes(url)) return false
      return evaluate(
        (address) =>
          location.href === address && isSecureContext &&
          document.readyState === 'complete' && document.title === 'ys-local-guide',
        url
      ).catch(() => false)
    })
    current = url
    documentId = null
    await evaluate(() => {
      window.count = { submit: 0, click: 0, keydown: 0, input: 0 }
      for (const type of Object.keys(window.count)) {
        document.addEventListener(type, (event) => {
          window.count[type]++
          if (type !== 'input') event.preventDefault()
        }, true)
      }
    })
  }
  async function run(payload, site = 'dreamina') {
    const entries = await popup.evaluate(expression(inject, current, site, documentId, payload))
    assert.equal(entries.length, 1)
    const [entry] = entries
    assert.equal(entry.frameId, 0)
    assert.ok(entry.documentId && entry.result, '확장 실행 결과 누락')
    documentId ??= entry.documentId
    assert.equal(entry.documentId, documentId)
    return entry.result
  }
  return { load, evaluate, run, served }
}

const browser = await start(extension)
try {
  assert.match((await browser.cdp('Browser.getVersion')).userAgent, /HeadlessChrome/)
  const worker = await waitFor(async () =>
    (await browser.cdp('Target.getTargets')).targetInfos.find((t) =>
      t.type === 'service_worker' && /^chrome-extension:\/\/[a-p]{32}\/worker\.js$/.test(t.url))
  )
  const popup = await browser.page(worker.url.replace('worker.js', 'popup.html'))
  const { load, evaluate, run, served } = await testTab(browser, popup)
  const snapshot = () => evaluate(() => ({ html: document.body.innerHTML, count: window.count }))
  const reset = (markup) => evaluate(async (content) => {
    document.querySelector('main').innerHTML = content
    for (const img of document.querySelectorAll('img[src],img[srcset]')) await img.decode()
  }, markup)
  async function refuse(name, site) {
    const before = await snapshot()
    for (const payload of [null, command]) {
      const result = await run(payload, site)
      assert.ok(result.error && !result.ready && !result.text, name + (payload ? ' 입력 차단' : ' 사전 차단'))
      const after = await snapshot()
      assert.ok(after.html === before.html, name + ' 원문 보존')
      assert.deepEqual(after.count, before.count, name + ' 이벤트 없음')
    }
  }

  await load(dreamina)
  assert.ok(await evaluate(() => {
    const field = document.querySelector('.tiptap.ProseMirror')
    const hint = field.querySelector('.document-placeholder-widget')
    return hint.innerText.trim() && hint.textContent === field.textContent && hint.children.length === 1
  }), '안내문 외 텍스트가 없는 입력칸')
  await reset(editor(paragraph(guide())))
  assert.deepEqual(await run(null), { ready: true, hasFiles: false }, '텍스트만 있는 안내문 인식')
  await reset(empty)
  const initial = await snapshot()
  assert.deepEqual(await run(null), { ready: true, hasFiles: false }, '빈 안내문 인식')
  assert.deepEqual(await snapshot(), initial, '사전 확인 시 원문 보존')
  assert.deepEqual(await run(command), { text: expected, hashes: [] }, '입력 지문 대조')
  const checkText = async () => {
    assert.ok(await evaluate((text) => document.querySelector('.ProseMirror').innerText === text, command.prompt))
    assert.deepEqual((await snapshot()).count, { submit: 0, click: 0, keydown: 0, input: 1 })
  }
  await checkText()
  await pause(2100)
  await checkText()
  await refuse('같은 원문 재입력')
  for (const [name, markup] of cases) {
    await reset(markup)
    await refuse(name)
  }
  assert.deepEqual((await snapshot()).count, { submit: 0, click: 0, keydown: 0, input: 1 })

  // The same guide must stay protected even when the other site's own selectors and origin match.
  await load(capcut)
  await refuse('다른 출처의 안내문', 'capcut')
  await reset(editor('<p><br></p>'))
  assert.equal((await run(null, 'capcut')).ready, true, '다른 출처의 일반 빈 칸 대조')
  await refuse('Dreamina 출처 불일치')
  assert.deepEqual((await snapshot()).count, { submit: 0, click: 0, keydown: 0, input: 0 })
  assert.deepEqual(served, [dreamina, capcut])
} finally {
  await browser.close()
}
console.log('Dreamina 로컬 확장 시험 통과 · 입력 1회 · 2.1초 뒤 일치 · 차단', cases.length + 3, '건')
