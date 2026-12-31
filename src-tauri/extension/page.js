// These functions run in the isolated world of one top-level document.
// Text and File inputs are the only writable page elements.
export async function fields(spec, command) {
  const refuse = (message) => ({ error: message })
  if (
    location.origin !== spec.origin ||
    window.top !== window ||
    Array.from(
      document.querySelectorAll(
        'input[type=password],input[autocomplete=one-time-code],input[autocomplete=username]'
      )
    ).some((el) => el.getClientRects().length > 0)
  )
    return refuse('탭과 로그인 상태를 확인하세요.')
  function choose(groups, filter) {
    // One element may match multiple selectors. Multiple elements are ambiguous.
    const nodes = Array.from(document.querySelectorAll(groups.join(','))).filter(filter)
    return nodes.length > 1 ? null : nodes[0]
  }
  const prompt = choose(
    [...spec.fields, 'textarea', '[contenteditable=true]'],
    (el) =>
      (el instanceof HTMLTextAreaElement || el.isContentEditable) &&
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility === 'visible' &&
      !el.readOnly &&
      !el.disabled &&
      el.getAttribute('aria-disabled') !== 'true'
  )
  if (!prompt || !prompt.matches(spec.fields.join(','))) return refuse('사용할 원문 칸 한 곳을 확인하세요.')
  const textarea = prompt instanceof HTMLTextAreaElement
  const read = () => (textarea ? prompt.value : prompt.innerText.replace(/\r\n/g, '\n'))
  // Dreamina paints its empty editor hint as a read-only widget and a separator image.
  // Only accept that complete shape. A mention, draft or attachment must still block input.
  function emptyPrompt() {
    if (!read().trim() && !prompt.querySelector('img,video,audio,[contenteditable=false]')) return true
    if (
      location.origin !== 'https://dreamina.capcut.com' ||
      !prompt.matches('.tiptap.ProseMirror[contenteditable=true][role=textbox]') ||
      prompt.childNodes.length !== 1
    )
      return false
    const p = prompt.firstElementChild
    if (!p?.matches('p[data-document-placeholder]') || p.childNodes.length !== 3) return false
    const [hint, separator, end] = p.children
    if (
      !hint?.matches('span.document-placeholder-widget.ProseMirror-widget[contenteditable=false]') ||
      !separator?.matches('img.ProseMirror-separator:not([src]):not([srcset])') ||
      !end?.matches('br.ProseMirror-trailingBreak') ||
      !hint.innerText.trim()
    )
      return false
    // Signed-in editors also show a single textless @ help button inside the hint.
    if (!hint.childElementCount) return true
    const icon = hint.firstElementChild
    return (
      hint.childElementCount === 1 &&
      icon.matches('button[type=button][aria-label*="@"]') &&
      !icon.textContent.trim() &&
      !icon.querySelector('[contenteditable]') &&
      !icon.hasAttribute('contenteditable') &&
      icon.querySelectorAll('*').length === 3 &&
      !!icon.querySelector(':scope > svg[role=presentation] > g > path')
    )
  }
  if (!emptyPrompt())
    return refuse('작성 중인 원문을 보존했습니다. 빈 칸에서 다시 시도하세요.')
  const input = choose(
    spec.files,
    (el) => el instanceof HTMLInputElement && el.type === 'file' && !el.disabled
  )
  if (input === null || input?.files.length)
    return refuse('기존 첨부를 보존했습니다. 사용할 빈 참조 칸 한 곳을 확인하세요.')
  if (input && (input.form || prompt.closest('form')) && input.form !== prompt.closest('form'))
    return refuse('원문과 참조가 같은 작성 양식에 있는지 확인하세요.')
  if (!command) return { ready: true, hasFiles: !!input }
  if (command.requires_human_submit !== true || typeof command.prompt !== 'string' || !command.prompt.trim())
    return refuse('입력 권한을 다시 확인하세요.')
  const hash = async (bytes) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
      n.toString(16).padStart(2, '0')
    ).join('')
  const matches = (f, accept) =>
    !accept.trim() ||
    accept
      .toLowerCase()
      .split(',')
      .map((v) => v.trim())
      .some(
        (x) =>
          x === f.mime ||
          x === '*/*' ||
          (x.startsWith('.') && f.name.endsWith(x)) ||
          (x.endsWith('/*') && f.mime.startsWith(x.slice(0, -1)))
      )
  const files = command.files
  if (
    files.length &&
    (!input ||
      input.files.length ||
      (!input.multiple && files.length > 1) ||
      files.some((f) => !matches(f, input.accept)))
  )
    return refuse('빈 참조 칸과 허용하는 파일 형식 및 개수를 확인하세요.')
  const transfer = new DataTransfer()
  for (const item of files) {
    const bytes = Uint8Array.from(atob(item.data), (ch) => ch.charCodeAt(0))
    if ((await hash(bytes)) !== item.sha256) return refuse('참조 파일이 변경됐습니다.')
    transfer.items.add(new File([bytes], item.name, { type: item.mime }))
  }
  if (
    !prompt.isConnected ||
    !emptyPrompt() ||
    location.origin !== spec.origin ||
    (files.length && (!input.isConnected || input.files.length))
  )
    return refuse('입력 중 화면이 변경됐습니다.')
  if (textarea)
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(prompt, command.prompt)
  else prompt.innerText = command.prompt
  prompt.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertText', data: command.prompt })
  )
  prompt.dispatchEvent(new Event('change', { bubbles: true }))
  if (files.length) {
    if (!input.isConnected || input.files.length)
      return refuse('입력 후 참조 칸이 변경됐습니다. 현재 탭을 확인하세요.')
    input.files = transfer.files
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  await new Promise((done) => setTimeout(done, 160))
  const readBack = read()
  if (
    !prompt.isConnected ||
    readBack !== command.prompt ||
    (files.length && (!input.isConnected || input.files.length !== files.length))
  )
    return refuse('입력값을 확인할 수 없습니다. 전송하지 말고 탭을 확인하세요.')
  const hashes = []
  for (let i = 0; i < files.length; i++) hashes.push(await hash(await input.files[i].arrayBuffer()))
  return { text: await hash(new TextEncoder().encode(readBack)), hashes }
}

export async function results(origin, kind, chosen) {
  if (location.origin !== origin || window.top !== window) return []
  const selector = kind === 'video' ? 'video,a[download]' : 'img,a[download]'
  const seen = new Set(),
    list = []
  for (const element of document.querySelectorAll(selector)) {
    if (!element.getClientRects().length || getComputedStyle(element).visibility === 'hidden') continue
    const address = element.currentSrc || element.src || element.href
    if (!address) continue
    let url
    try {
      url = new URL(address, location.href)
    } catch {
      continue
    }
    if (url.username || url.password || seen.has(url.href)) continue
    if (url.protocol !== 'https:' && url.origin !== origin) continue
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
    const anchor = element.tagName === 'A'
    if (!anchor && kind === 'image' && element.naturalWidth < 96) continue
    let ext = (element.download || url.pathname).split('.').pop().toLowerCase()
    if (kind === 'video') {
      if (anchor && ext !== 'mp4') continue
      ext = 'mp4'
    } else if (!['png', 'jpg', 'jpeg'].includes(ext)) {
      if (anchor) continue
      // Only the downloaded bytes can distinguish an unnamed JPEG from a PNG.
      ext = 'ysimage'
    }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.href))
    const id = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
    const dimensions = anchor
      ? '다운로드 링크'
      : (element.videoWidth || element.naturalWidth || element.clientWidth) +
        ' × ' +
        (element.videoHeight || element.naturalHeight || element.clientHeight)
    seen.add(url.href)
    list.push({
      id,
      ext,
      label: list.length + 1 + ' · ' + dimensions + ' · ' + (ext === 'ysimage' ? '이미지' : ext.toUpperCase()),
      ...(id === chosen ? { url: url.href } : {}),
    })
    if (list.length === 80) break
  }
  return list
}
