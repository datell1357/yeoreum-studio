// One fresh headless browser, local test tab, native app-qa backend and private inbox.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import {
  mkdtempSync,
  existsSync,
  writeFileSync,
  readFileSync,
  statSync,
  lstatSync,
  openSync,
  closeSync,
  readSync,
  readdirSync,
  cpSync,
  constants,
  realpathSync,
} from 'node:fs'
import { start, serve, waitFor, root as evidence } from './extension-browser.mjs'
import { paths, media, read, sha } from './review-assets.mjs'

const run = process.argv[2]
const p = paths(run)
const { root, inbox, assets, work, db } = p
const bin = resolve('src-tauri/target/debug/yeoreum-studio')
assert.match(execFileSync('nm', [bin], { encoding: 'utf8', maxBuffer: 128 << 20 }), / T _ys_qa_background$/m)
const sql = (query) =>
  JSON.parse(execFileSync('sqlite3', ['-readonly', '-json', db, query], { encoding: 'utf8' }).trim() || '[]')
const result = media(p)
const data = Object.fromEntries(['image', 'video'].map((k) => [k, readFileSync(result[k])]))
const before = sql("SELECT media_kind FROM takes WHERE adapter_kind='web_bridge'").map((t) => t.media_kind)
const need = ['video', 'image'].filter((k) => !before.includes(k))
assert.ok(need.length, '모두 수령한 작업실입니다.')
const fifo = join(root, 'pair.fifo')
if (!existsSync(fifo)) execFileSync('mkfifo', ['-m', '600', fifo])
assert.ok(lstatSync(fifo).isFIFO())
const pipe = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW)
const unrelated = join(inbox, '무관한_자료.txt')
if (!existsSync(unrelated)) writeFileSync(unrelated, '검증 범위 밖의 파일\n', { flag: 'wx' })
const identity = () => [statSync(unrelated).ino, statSync(unrelated).mtimeMs, sha(readFileSync(unrelated))]
const original = identity()
const guards = ['draft', 'conflict', 'mixed', 'files', 'login', 'prior', 'unrelated', 'different-form', 'otp']
const layouts = {
  capcut: '<div class="prompt"><div contenteditable="true"> </div></div>',
  dreamina: '<div data-testid="prompt-input"><div contenteditable="true"> </div></div>',
  gemini: '<rich-textarea><div contenteditable="true"> </div></rich-textarea>',
  higgsfield: '<textarea name="prompt"></textarea>',
  xbrush: '<textarea id="prompt"></textarea>',
}
const traffic = []
const server = await serve((req, res) => {
  const type = req.url === '/video.mp4' ? 'video' : req.url === '/image.png' ? 'image' : ''
  if (type) {
    traffic.push(type)
    res.writeHead(200, {
      'Content-Type': type === 'video' ? 'video/mp4' : 'image/png',
      'Content-Disposition': 'attachment',
      'Content-Length': data[type].length,
      'Cache-Control': 'no-store',
    })
    res.end(data[type])
    return
  }
  if (req.url === '/favicon.ico') {
    res.writeHead(204)
    res.end()
    return
  }
  if (
    req.method !== 'GET' ||
    !['video', 'image', ...guards, ...Object.keys(layouts)].includes(req.url.slice(1))
  ) {
    traffic.push('unexpected')
    res.writeHead(404)
    res.end()
    return
  }
  const name = req.url.slice(1)
  const material = req.url === '/image' ? 'image.png' : 'video.mp4'
  res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(
    '<!doctype html><meta charset="utf-8"><title>' +
      (guards.includes(name) || layouts[name] ? 'guard' : name) +
      '</title><form>' +
      (req.url === '/login' ? '<input type=password style="display:none"><input type=password>' : '') +
      (name === 'otp' ? '<input autocomplete="one-time-code">' : '') +
      (layouts[name]
        ? '<div style="min-height:2em">' + layouts[name] + '</div>'
        : name === 'unrelated'
          ? '<textarea placeholder="검색"></textarea>'
          : req.url === '/image'
            ? '<div style="white-space:pre-wrap;min-height:40px" class="ql-editor" contenteditable="true"></div>'
            : '<textarea placeholder="프롬프트">' +
              (req.url === '/draft' ? '보존할 문장' : '') +
              '</textarea>') +
      (req.url === '/conflict' ? '<textarea placeholder="프롬프트"></textarea>' : '') +
      (req.url === '/mixed' ? '<textarea></textarea>' : '') +
      (name === 'different-form' ? '</form><form>' : '') +
      (req.url === '/files' ? '<input type=file accept="text/plain">' : '') +
      '<input type=file multiple accept="image/*,video/*"><button id="generate">생성</button><button id="buy">결제</button></form><a href="/' +
      material +
      '" download="' +
      material +
      '">결과</a>' +
      '<script>window.count={generate:0,buy:0,submit:0,enter:0,input:0,attach:0};for(const id of ["generate","buy"])document.getElementById(id).onclick=()=>count[id]++;document.forms[0].onsubmit=e=>{e.preventDefault();count.submit++};document.onkeydown=e=>{if(e.key==="Enter")count.enter++};document.oninput=e=>count[e.target.type==="file"?"attach":"input"]++</script>'
  )
})
const ext = mkdtempSync(join(evidence, '로컬확장-'))
cpSync('src-tauri/extension', ext, { recursive: true })
const config = join(ext, 'sites/gemini.json')
const spec = read(config)
writeFileSync(config, JSON.stringify({ ...spec, origin: server.origin }))
const info = { run, origin: '격리 루프백', offscreen: false, tests: [], rounds: [], files: [], traffic }
let app,
  b,
  exit,
  log = '',
  phase = '시작',
  exited = false
async function nextCode() {
  let pending = ''
  return waitFor(() => {
    if (exited) throw Error('앱 확인 실패 ' + read(join(root, 'bridge.json')).failure)
    const buffer = Buffer.alloc(128)
    try {
      const n = readSync(pipe, buffer, 0, 128, null)
      pending += buffer.subarray(0, n).toString('utf8')
    } catch (e) {
      if (e.code !== 'EAGAIN') throw e
    }
    return pending.includes('\n') && pending.trim()
  }, 35000)
}
try {
  b = await start(ext, inbox)
  info.browser = (await b.cdp('Browser.getVersion')).product

  // Reuse one isolated page for every selector and refusal case.
  const probe = await b.page(server.origin + '/draft')
  const pages = {}
  for (const name of need) pages[name] = await b.page(server.origin + '/' + name)
  phase = '확장 시작'
  const sw = await waitFor(async () =>
    (await b.cdp('Target.getTargets')).targetInfos.find(
      (t) =>
        t.type === 'service_worker' && t.url.startsWith('chrome-extension:') && t.url.endsWith('/worker.js')
    )
  )
  const popup = await b.page(sw.url.replace('worker.js', 'popup.html'))
  const view = (expr) => popup.evaluate(expr, true)
  const state = () => view('document.body.dataset.phase')
  async function capture(expected) {
    // Only public result states. Never snapshot the input, credentials or an account tab.
    assert.ok(['waiting', 'done'].includes(expected))
    assert.equal(await state(), expected)
    const size = await view(`(()=>{
      const box=document.body.getBoundingClientRect()
      const input=document.getElementById('code')
      const safe=!input.value&&!input.getClientRects().length&&!document.getElementById('error').textContent
      return {width:Math.ceil(box.width),height:Math.ceil(box.height),safe,overflow:document.body.scrollWidth>box.width}
    })()`)
    assert.ok(size.safe && !size.overflow && size.height > 100 && size.height < 590)
    const { data } = await popup.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 },
    })
    const image = Buffer.from(data, 'base64')
    assert.equal(image.readUInt32BE(16), size.width)
    assert.equal(image.readUInt32BE(20), size.height)
    writeFileSync(join(root, 'popup_' + expected + '.png'), image)
    return { ...size, sha: sha(image) }
  }
  const problem = () => view('document.getElementById("error").textContent')
  async function expect(expected) {
    await waitFor(async () => {
      const issue = await problem()
      if (issue) throw Error(issue)
      return (await state()) === expected
    }, 16000)
  }
  const choose = async (name) => {
    const found = await view(
      '(()=>{const el=document.getElementById("choice");const item=Array.from(el.options).find(o=>o.textContent.endsWith(' +
        JSON.stringify(name) +
        '));if(!item?.value)return false;el.value=item.value;el.dispatchEvent(new Event("change"));document.getElementById("primary").click();return true})()'
    )
    assert.ok(found, name + ' 항목')
  }
  await expect('idle')
  await view(`(()=>{
    window.issued=[]
    window.owned=[]
    window.finished=[]
    chrome.storage.onChanged.addListener((c,area)=>{const j=c.job?.newValue;if(area==='session'&&j?.phase==='receiving')issued.push(j.id)})
    chrome.downloads.onCreated.addListener(d=>owned.push(d.id))
    chrome.downloads.onChanged.addListener(d=>{if(owned.includes(d.id)&&d.state?.current==='complete')finished.push(d.id)})
 })()`)
  phase = '서비스별 선택자'
  info.siteProbes = []
  for (const name of Object.keys(layouts)) {
    await probe.navigate(server.origin + '/' + name)
    const ok = await view(`(async()=>{
       const {fields}=await import(chrome.runtime.getURL('page.js'))
       const spec=await (await fetch(chrome.runtime.getURL('sites/'+${JSON.stringify(name)}+'.json'))).json()
       const site=${JSON.stringify(server.origin)}
       const tabs=await chrome.tabs.query({url:'http://127.0.0.1/*'})
       const target=tabs.find(t=>t.title==='guard'&&t.url===site+'/'+${JSON.stringify(name)})
       if(!target)return false
       const check=async origin=>{
         const [entry]=await chrome.scripting.executeScript({target:{tabId:target.id,frameIds:[0]},world:'ISOLATED',func:fields,args:[{...spec,origin},null]})
         return entry.result
       }
       const ready=await check(site)
       const wrong=await check('https://wrong.invalid')
       return ready?.ready && ready.hasFiles && !!wrong?.error
    })()`)
    assert.ok(ok, name + ' 전용 원문 칸과 출처')
    info.siteProbes.push(name)
  }
  await probe.navigate(server.origin + '/draft')
  app = spawn(bin, [], {
    env: {
      ...process.env,
      STUDIO_QA_CASE: 'bridge',
      STUDIO_QA_RUN: run,
      STUDIO_QA_PORT: new URL(server.origin).port,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  app.stderr.on('data', (chunk) => {
    log = (log + chunk).slice(-2000)
  })
  exit = once(app, 'exit').then(([code, signal]) => {
    exited = true
    return { code, signal }
  })
  for (const [index, kind] of need.entries()) {
    phase = kind + ' 코드 대기'
    const code = await nextCode()
    if (!/^\d{4,5}\.[0-9a-f]{32}$/.test(code)) throw Error('일회용 코드 형식 오류')
    if ((await state()) === 'done') {
      await view('document.getElementById("primary").click()')
      await expect('idle')
    }
    phase = kind + ' 연결'
    await view(
      'document.getElementById("code").value=' +
        JSON.stringify(code) +
        ';document.getElementById("primary").click()'
    )
    await expect('connected')
    if (index === 0) {
      for (const name of guards) {
        phase = '거절 ' + name
        if (name !== 'draft') await probe.navigate(server.origin + '/' + name)
        if (name === 'prior')
          await probe.evaluate(
            `(()=>{const dt=new DataTransfer();dt.items.add(new File(['old'],'earlier.txt',{type:'text/plain'}));document.querySelector('input[type=file]').files=dt.files})()`
          )
        await choose('guard')
        await waitFor(problem)
        assert.equal(await state(), 'connected')
        const proof = await probe.evaluate('({text:document.querySelector("textarea").value,events:count})')
        assert.equal(proof.text, name === 'draft' ? '보존할 문장' : '')
        assert.ok(Object.values(proof.events).every((n) => n === 0))
        if (name === 'prior')
          assert.equal(
            await probe.evaluate('document.querySelector("input[type=file]").files[0].text()'),
            'old'
          )
        info.tests.push(name)
      }
    }
    phase = kind + ' 입력'
    await choose(kind)
    try {
      await expect('waiting')
    } catch (e) {
      console.error('입력 이벤트 수', await pages[kind].evaluate('count'))
      throw e
    }
    const t = pages[kind]
    const actual = await t.evaluate(`(async()=>{
       const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
       const text=document.querySelector('textarea')?.value??document.querySelector('[contenteditable]').innerText
       const files=Array.from(document.querySelector('input[type=file]').files)
       return {raw:await hash(new TextEncoder().encode(text)),files:await Promise.all(files.map(async f=>({hash:await hash(await f.arrayBuffer()),size:f.size}))),events:count}
    })()`)
    const [v] = sql(
      "SELECT raw_text,ref_snapshot_json FROM prompt_versions WHERE target_platform='gemini' ORDER BY version_no DESC LIMIT 1"
    )
    const expected = JSON.parse(v.ref_snapshot_json).map((r) => {
      const raw = readFileSync(join(assets, r.rel))
      assert.equal(sha(raw), r.hash)
      return { hash: r.hash, size: raw.length }
    })
    assert.equal(actual.raw, sha(v.raw_text))
    assert.equal(expected.length, 3)
    assert.deepEqual(actual.files, expected)
    assert.deepEqual(actual.events, { generate: 0, buy: 0, submit: 0, enter: 0, input: 1, attach: 1 })
    info.rounds.push({ kind, ...actual })
    await new Promise((ok) => setTimeout(ok, 2400))
    assert.equal(traffic.length, index)
    assert.deepEqual(await t.evaluate('count'), actual.events)
    if (kind === 'video') info.waiting = await capture('waiting')
    phase = kind + ' 다운로드'
    await choose(kind === 'video' ? 'MP4' : 'PNG')
    try {
      await expect('done')
    } catch (e) {
      console.error(
        '다운로드 상태',
        await view(
          'chrome.downloads.search({limit:1,orderBy:["-startTime"]}).then(rows=>rows.map(v=>[v.state,v.byExtensionId===chrome.runtime.id,/Yeoreum-/.test(v.filename),v.exists,v.fileSize,!!v.endTime]))'
        )
      )
      throw e
    }
    const [registered] = sql(
      "SELECT media_kind,adapter_kind,file_rel_path,file_sha256 FROM takes WHERE adapter_kind='web_bridge' AND media_kind='" +
        kind +
        "'"
    )
    assert.equal(registered.media_kind, kind)
    const output = realpathSync(join(kind === 'video' ? work : assets, registered.file_rel_path))
    assert.ok(output.startsWith(root + '/'))
    assert.equal(sha(data[kind]), registered.file_sha256)
    assert.equal(sha(readFileSync(output)), registered.file_sha256)
    assert.equal(statSync(output).nlink, 1)
    assert.deepEqual(identity(), original)
    const rest = readdirSync(inbox).filter((name) => name.startsWith('Yeoreum-'))
    assert.equal(rest.length, 0)
    assert.deepEqual(readdirSync(inbox), ['무관한_자료.txt'])
    const stream = await view(
      'chrome.storage.session.get("job").then(({job})=>({finished:job.phase==="done",keys:Object.keys(job).sort()}))'
    )
    assert.ok(stream.finished)
    if (kind === 'image') info.done = await capture('done')
    assert.deepEqual(stream.keys, ['expires', 'media', 'phase', 'platform'])
    info.files.push({
      kind,
      sha: registered.file_sha256,
      bytes: data[kind].length,
      unrelatedUntouched: true,
      inboxFiles: rest.length,
    })
  }
  phase = '브라우저와 앱 대조'
  const { issued, owned, finished, verified } = await view(`(async()=>{
    const verified=[]
    for(const id of issued){
      const [event]=await chrome.downloads.search({id})
      verified.push(event?.id===id&&event.state==='complete'&&event.byExtensionId===chrome.runtime.id&&/Yeoreum-[a-f0-9-]+[.](mp4|png)$/.test(event.filename))
    }
    return {issued,owned,finished,verified}
 })()`)
  console.log(
    '티켓·생성·완료·확장 확인',
    issued.length,
    owned.length,
    finished.length,
    verified.filter(Boolean).length
  )
  assert.deepEqual(issued, owned)
  assert.ok(verified.every(Boolean))
  assert.equal(owned.length, need.length)
  assert.equal(new Set(owned).size, need.length)
  assert.deepEqual(owned, finished)
  info.downloads = { began: owned.length, finished: finished.length, matched: true }
  assert.deepEqual(traffic, need)
  const ended = await exit
  const native = read(join(root, 'bridge.json'))
  assert.ok(native.background)
  assert.ok(native.ok, native.failure)
  assert.equal(ended.code, 0)
  info.offscreen = native.background
  info.nativeChecks = native.checks.length
  writeFileSync(join(root, 'browser.json'), JSON.stringify(info, null, 2))
  console.log(
    info.browser,
    '완료',
    JSON.stringify({
      selectors: info.siteProbes,
      cases: info.tests,
      files: info.files,
      checks: info.nativeChecks,
      downloads: info.downloads,
      background: info.offscreen,
    })
  )
} catch (e) {
  console.error('실패 구간', phase, String(e).slice(0, 240))
  process.exitCode = 1
} finally {
  if (b) await b.close()
  server.close()
  closeSync(pipe)
  if (exit) {
    const signal = await exit
    console.log('화면 밖 앱 종료', signal, '격리 확인', log.includes('검증 격리 1'))
    if (existsSync(join(root, 'bridge.json'))) {
      const result = read(join(root, 'bridge.json'))
      if (!result.ok) console.log(result.failure, result.message, result.errors)
    }
  }
}
