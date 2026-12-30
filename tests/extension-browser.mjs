// Isolated Chrome for Testing, no shared profile, no debugging socket, one browser at a time.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once, EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
export const root = realpathSync(
  '_검수/' + (['4', '6'].includes(process.env.STUDIO_QA_REPORT) ? process.env.STUDIO_QA_REPORT : '3') + '단계'
)
export async function serve(handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
export async function start(folder, inbox) {
  const chrome = realpathSync(
    '_작업/3단계/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
  )
  const profiles = resolve(root, '독립프로필')
  mkdirSync(profiles, { recursive: true })
  const dir = mkdtempSync(profiles + '/qa-')
  if (inbox) {
    const download = realpathSync(inbox)
    assert.ok(download.normalize('NFC').startsWith(realpathSync('_검수').normalize('NFC') + '/앱-P3-'))
    mkdirSync(resolve(dir, 'Default'))
    writeFileSync(
      resolve(dir, 'Default/Preferences'),
      JSON.stringify({ download: { default_directory: download, prompt_for_download: false } }),
      { flag: 'wx', mode: 0o600 }
    )
  }
  const args = [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--remote-debugging-pipe',
    '--user-data-dir=' + dir,
  ]
  if (folder) args.push('--load-extension=' + realpathSync(folder))
  const proc = spawn(chrome, [...args, 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
  })
  const exited = once(proc, 'exit')
  const events = new EventEmitter(),
    pending = new Map()
  let buffer = '',
    serial = 0,
    errors = ''
  proc.stderr.on('data', (data) => {
    errors = (errors + data).slice(-3000)
  })
  proc.stdio[4].setEncoding('utf8')
  proc.stdio[4].on('data', (chunk) => {
    const parts = (buffer + chunk).split('\0')
    buffer = parts.pop()
    for (const part of parts) {
      if (!part) continue
      const { id, result, error, method, params, sessionId } = JSON.parse(part)
      if (id) {
        const action = pending.get(id)
        if (!action) continue
        pending.delete(id)
        clearTimeout(action.timer)
        if (error) action.reject(Error(action.method + ' 응답 실패 ' + error.code))
        else action.resolve(result)
      } else events.emit(method, params, sessionId)
    }
  })
  proc.once('exit', (code, signal) => {
    const message =
      '브라우저 종료 ' + [code, signal, /WindowServer/i.test(errors) ? 'WindowServer' : ''].join(' ')
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(Error(message))
    }
    pending.clear()
    if (code !== 0 || signal) console.error(message)
  })
  function cdp(method, params = {}, sessionId) {
    if (proc.exitCode !== null || proc.signalCode) throw Error('종료한 브라우저')
    const id = ++serial
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error(method + ' 응답 지연'))
      }, 15000)
      pending.set(id, { resolve, reject, timer, method })
      proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
    })
  }
  async function page(url) {
    assert.ok(url.startsWith('http://127.0.0.1:') || url.startsWith('chrome-extension://'))
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', background: true })
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true })
    const send = (method, p) => cdp(method, p, sessionId)
    await send('Page.enable')
    const evaluate = async (expression, userGesture = false) => {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture,
      })
      if (result.exceptionDetails) throw Error('검증 페이지 명령 실패 ' + result.exceptionDetails.text)
      return result.result.value
    }
    async function navigate(next) {
      if (new URL(url).origin !== new URL(next).origin || !next.startsWith('http://127.0.0.1:'))
        throw Error('격리 시험 주소만 전환합니다.')
      await send('Page.navigate', { url: next })
      await loaded(next)
    }
    const loaded = (address) =>
      waitFor(
        async () =>
          await evaluate(
            'location.href === ' + JSON.stringify(address) + ' && document.readyState === "complete"'
          ).catch(() => false)
      )
    await send('Page.navigate', { url })
    await loaded(url)
    return { targetId, send, evaluate, navigate }
  }
  const close = async () => {
    if (proc.exitCode === null && !proc.signalCode) await cdp('Browser.close').catch(() => {})
    const [code, signal] = await exited
    assert.equal(signal, null)
    assert.equal(code, 0)
  }
  return { page, cdp, close, events, pid: proc.pid }
}
export async function waitFor(check, timeout = 10000) {
  const end = Date.now() + timeout
  do {
    const value = await check()
    if (value) return value
    await new Promise((ok) => setTimeout(ok, 90))
  } while (Date.now() < end)
  throw Error('검증 대기 시간 초과')
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv[2], 'smoke')
  const server = await serve((_, res) => res.end('<title>background-studio</title>'))
  const b = await start()
  try {
    console.log('프로세스', b.pid, (await b.cdp('Browser.getVersion')).product)
    const p = await b.page(server.origin + '/')
    assert.equal(await p.evaluate('document.title'), 'background-studio')
    assert.ok(await p.evaluate('navigator.userAgent.includes("HeadlessChrome")'))
    console.log('격리된 헤드리스 탭 열기 및 로컬 문서 확인 성공')
  } finally {
    await b.close()
    server.close()
  }
  console.log('정상 종료')
}
