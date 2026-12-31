import { fields, results } from './page.js'
const store = chrome.storage.session
const set = (job) => store.set({ job })
const fail = (message) => {
  throw new Error(message)
}
const state = async () => {
  const { job } = await store.get('job')
  if (!job) return null
  if (job.expires < Date.now()) {
    await store.remove('job')
    return null
  }
  return job
}
const actions = {
  pair: '연결',
  claim: '원본 수신',
  filled: '입력 대조',
  ticket: '회수 발급',
  started: '다운로드 등록',
  complete: '이동 확인',
  stop: '연결 종료',
}
const send = async (job, action, extra = {}) => {
  const reply = await fetch('http://127.0.0.1:' + job.port + '/transfer', {
    method: 'POST',
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(24000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, key: job.key, ...extra }),
  }).catch(() => fail(actions[action] + ' 중 앱에 연결하지 못했습니다. 연결 상태와 남은 시간을 확인하세요.'))
  if (!reply.ok) fail(actions[action] + ' 요청이 거절됐습니다. 앱에서 작업 범위와 시간을 확인하세요.')
  return reply.json().catch(() => fail(actions[action] + ' 응답을 확인하지 못했습니다.'))
}
async function site(platform) {
  if (!['dreamina', 'higgsfield', 'capcut', 'xbrush', 'gemini'].includes(platform))
    fail('지원하지 않는 서비스입니다.')
  return (await fetch(chrome.runtime.getURL('sites/' + platform + '.json'))).json()
}
async function tabs(spec) {
  const { protocol, hostname } = new URL(spec.origin)
  const found = await chrome.tabs.query({ url: protocol + '//' + hostname + '/*' })
  return found
    .filter((t) => !t.discarded && !t.incognito && t.url && new URL(t.url).origin === spec.origin)
    .map((t) => ({ id: t.id, label: t.index + 1 + ' · ' + (t.title || spec.name).slice(0, 52) }))
}
async function run(job, func, args) {
  const target = { tabId: job.tab, ...(job.document ? { documentIds: [job.document] } : { frameIds: [0] }) }
  const data = await chrome.scripting
    .executeScript({ target, func, args, world: 'ISOLATED' })
    .catch(() =>
      fail(
        '선택한 문서에서 ' +
          (func === results
            ? '결과를 읽을 수 없습니다.'
            : '원문과 참조를 입력할 수 없습니다. 탭이 바뀌었는지 확인하세요.')
      )
    )
  const entry = data[0]
  if (
    data.length !== 1 ||
    entry?.frameId !== 0 ||
    !entry.documentId ||
    (job.document && entry.documentId !== job.document) ||
    !entry.result
  )
    fail('열린 탭의 화면이 바뀌었습니다.')
  if (entry.result.error) fail(entry.result.error)
  return entry
}
async function present(job) {
  if (!job) return { phase: 'idle' }
  const { phase, platform, media } = job
  const spec = await site(platform)
  const view = { phase, name: spec.name, media }
  if (phase === 'connected') view.tabs = await tabs(spec)
  if (phase === 'waiting') view.results = (await run(job, results, [spec.origin, media, null])).result
  return view
}
const blocked = '해당 작업의 원본을 확인할 수 없습니다. 앱에서 다시 연결하세요.'
async function stop(job) {
  if (job?.key) await send(job, 'stop').catch(() => {})
  await store.remove('job')
}
// Aside can replace download({ filename }) with a generic name for an
// extensionless URL. Reassert this ticket only while our selected file starts.
async function downloadSelected(url, filename) {
  const names = chrome.downloads.onDeterminingFilename
  const choice = { filename, conflictAction: 'uniquify' }
  let id
  const release = () => {
    clearTimeout(timer)
    names.removeListener(assign)
  }
  const assign = (item, suggest) => {
    if (item.byExtensionId !== chrome.runtime.id || item.url !== url || (id !== undefined && id !== item.id)) {
      suggest()
      return
    }
    suggest(choice)
    release()
  }
  const timer = setTimeout(release, 24000)
  names.addListener(assign)
  try {
    id = await chrome.downloads.download({ url, ...choice, saveAs: false })
    return id
  } catch (error) {
    release()
    throw error
  }
}
async function onMessage(request) {
  let job = await state()
  if (request.action === 'reset') {
    await stop(job)
    return present(null)
  }
  if (request.action === 'view') {
    if (job?.phase === 'receiving') await complete(job.id)
    return present(await state())
  }
  if (request.action === 'pair') {
    if (job && job.phase !== 'done') fail('기존 연결을 종료한 뒤 연결하세요.')
    const match = /^(\d{4,5})\.([0-9a-f]{32})$/.exec(request.code.trim())
    if (!match || Number(match[1]) > 65535 || Number(match[1]) < 1024)
      fail('앱에 표시된 연결 코드를 붙여 넣으세요.')
    const port = Number(match[1])
    const { platform, access, media, expires } = await send({ port, key: match[2] }, 'pair')
    job = { port, key: access, platform, media, expires, phase: 'connected' }
    await set(job)
    return present(job)
  }
  if (!job) fail(blocked)
  const spec = await site(job.platform)
  if (request.action === 'fill' && job.phase === 'connected') {
    if (!(await tabs(spec)).some((t) => t.id === request.tab)) fail('이 서비스의 열린 탭을 선택하세요.')
    job.tab = request.tab
    const probe = await run(job, fields, [spec, null])
    job.document = probe.documentId
    const tab = job.tab
    try {
      const payload = await send(job, 'claim', { tab, site: spec.origin })
      const { text, hashes } = (await run(job, fields, [spec, payload])).result
      const receipt = await send(job, 'filled', { tab, text, hashes })
      job.phase = 'waiting'
      job.expires = receipt.expires
      await set(job)
    } catch (err) {
      await stop(job)
      throw err
    }
    return present(job)
  }
  if (request.action === 'receive' && job.phase === 'waiting') {
    const selected = (await run(job, results, [spec.origin, job.media, request.result])).result.find(
      (x) => x.id === request.result
    )
    if (!selected?.url) fail('선택한 결과가 바뀌었습니다. 목록을 새로 고치세요.')
    const tab = job.tab
    const ticket = await send(job, 'ticket', { tab, ext: selected.ext })
    const name = /^Yeoreum-[a-f0-9-]{36}\.(mp4|png|jpg|jpeg|ysimage)$/.exec(ticket.file)
    if (!name || name[1] !== selected.ext) fail(blocked)
    try {
      const id = await downloadSelected(selected.url, ticket.file)
      await send(job, 'started', { tab, download: id })
      job = { ...job, id, ...ticket, phase: 'receiving' }
      await set(job)
      await complete(id)
    } catch (err) {
      await stop(job)
      throw err
    }
    return present(await state())
  }
  fail(blocked)
}

// A browser event can arrive before download() resolves. Check once again
// after recording its exact ID. Neither the URL nor the path is persisted.
const completing = new Set()
async function complete(id) {
  if (completing.has(id)) return
  completing.add(id)
  try {
    const job = await state()
    if (!job || job.phase !== 'receiving' || job.id !== id) return
    const [entry] = await chrome.downloads.search({ id })
    if (entry?.state === 'in_progress') return
    if (
      !entry ||
      entry.id !== id ||
      entry.state !== 'complete' ||
      entry.byExtensionId !== chrome.runtime.id ||
      !entry.exists ||
      entry.filename.split('/').pop() !== job.file ||
      !(entry.fileSize > 0) ||
      !(Date.parse(entry.startTime) >= job.start - 1000 && Date.parse(entry.endTime) <= job.expires)
    ) {
      await stop(job)
      fail(blocked)
    }
    await send(job, 'complete', { tab: job.tab, download: id, bytes: entry.fileSize })
    await set({ phase: 'done', platform: job.platform, media: job.media, expires: Date.now() + 600000 })
  } finally {
    completing.delete(id)
  }
}
chrome.downloads.onChanged.addListener((delta) => {
  if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted')
    void complete(delta.id).catch(() => {})
})
let busy = false
chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return
  if (busy) {
    respond({ error: '진행 중인 작업을 기다리세요.' })
    return
  }
  busy = true
  onMessage(request)
    .then(respond)
    .catch((error) => {
      const reason = /^[가-힣]/.test(error.message)
        ? error.message
        : '연결에 실패했습니다. 앱과 선택한 탭을 확인하세요.'
      respond({ error: reason })
    })
    .finally(() => {
      busy = false
    })
  return true
})
