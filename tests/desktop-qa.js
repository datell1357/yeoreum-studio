// Runs inside the isolated native webview only when the app-qa feature is enabled.
;(async () => {
  const scenario = window.__studioCase
  const call = (op, value = null) => window.__TAURI_INTERNALS__.invoke('verify', { op, value })
  const $ = (sel) => document.querySelector(sel),
    all = (sel) => Array.from(document.querySelectorAll(sel))
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const start = performance.now()
  const checks = [],
    screens = [],
    timing = {},
    errors = []
  const trace = { scenario, ok: false, checks, screens, timing, errors }
  window.addEventListener('error', (e) => errors.push(String(e.message).slice(0, 128)))
  window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason).slice(0, 128)))
  const assert = (ok, label, details) => {
    if (!ok) throw Error(label + ' ' + JSON.stringify(details ?? ''))
    checks.push({ label, details })
  }
  const until = async (test, label, max = 12000) => {
    const end = performance.now() + max
    while (performance.now() < end) {
      if (test()) return
      await wait(42)
    }
    throw Error('기한 초과 · ' + label)
  }
  const el = async (sel) => {
    await until(() => $(sel), sel)
    return $(sel)
  }
  async function click(sel) {
    const element = typeof sel === 'string' ? await el(sel) : sel
    if (!element || element.disabled) throw Error('사용할 수 없는 제어 ' + String(sel))
    element.click()
    await wait(52)
  }
  const button = (txt, scope = '') => all(scope + ' button').find((b) => b.textContent.trim() === txt)
  const key = async (code, k, metaKey = true) => {
    const event = new KeyboardEvent('keydown', { key: k, code, metaKey, bubbles: true, cancelable: true })
    window.dispatchEvent(event)
    await wait(75)
    return event.defaultPrevented
  }
  const esc = () => key('Escape', 'Escape', false)
  const write = async (sel, value) => {
    const element = await el(sel)
    element.focus()
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    if (element.tagName === 'SELECT') element.dispatchEvent(new Event('change', { bubbles: true }))
    await wait(48)
  }
  trace.sizes = []
  const size = async (w, h) => {
    await call('size', [w, h])
    await wait(300)
    trace.sizes.push({
      requested: [w, h],
      inner: [innerWidth, innerHeight],
      outer: [outerWidth, outerHeight],
      screen: [screen.availWidth, screen.availHeight],
      viewport: [visualViewport.width, visualViewport.height],
    })
    if (innerWidth !== w || innerHeight !== h) {
      await call('size', [w + (w - innerWidth), h + (h - innerHeight)])
    }
    await until(() => innerWidth === w && innerHeight === h, w + '×' + h)
    await wait(180)
    if ($('.studio') && w >= 1440) await until(() => $('.inspector:not(.drawer)'), '작품 정보 자동 펼침')
  }
  const rect = (sel) => {
    const r = $(sel)?.getBoundingClientRect()
    return r ? [r.x, r.y, r.width, r.height].map((n) => Math.round(n)) : null
  }
  const shape = () => ({
    window: [innerWidth, innerHeight],
    outer: [outerWidth, outerHeight],
    top: rect('.topbar'),
    left: rect('.sidebar'),
    stage: rect('.stage'),
    right: rect('.inspector'),
    columns: getComputedStyle($('.library-grid') || document.body).gridTemplateColumns,
    chat: rect('.chat'),
    drawer: !!$('.drawer'),
    overflow: all(
      'html,body,.zones,.stage,.sidebar,.topbar,.inspector,.settings-body,.library,.filters,.paper,.dialog-main,.chat'
    )
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.className || e.tagName),
  })
  function finishTransitions() {
    // WebKit suspends CSS transitions when the window is off-screen.
    for (const motion of document.getAnimations()) {
      if (motion.effect?.getTiming().iterations !== Infinity && motion.playState !== 'finished')
        motion.finish()
    }
  }
  const snap = async (label) => {
    await wait(280)
    finishTransitions()
    await wait(80)
    const details = shape()
    await call('snap', label)
    await saved(label)
    screens.push({ label, ...details })
    assert(details.overflow.length === 0, '가로 넘침 없음 · ' + label, details.overflow)
  }
  async function saved(label) {
    for (let i = 0; i < 80; i++) {
      if (await call('ready', label)) return
      await wait(62)
    }
    throw Error('화면 파일 없음 · ' + label)
  }
  function geometry(label, left, stage, right, drawer = false) {
    const v = shape()
    const visible = v.stage[2] - (drawer ? right : 0)
    assert(
      v.top[3] === 48 &&
        v.left[2] === left &&
        v.stage[2] === stage &&
        (v.right?.[2] ?? 0) === right &&
        v.drawer === drawer &&
        v.stage[2] >= 720 &&
        visible >= 720,
      label,
      { ...v, visible }
    )
  }
  async function close() {
    await click('.modal[open] .dialog-head .icon-button')
    await until(() => !$('dialog[open]'), '대화창 닫기')
  }
  const readyDoc = () => $('#document-body') && !$('#document-body').readOnly
  async function savedDoc() {
    await until(
      () => readyDoc() && $('#save').disabled && !$('.paper-bar .warning') && !$('.conflict'),
      '문서 저장'
    )
  }
  const body =
    '# 대본\n\n## 장면 01\n\n늦여름. 빈 우체통에서 파도 소리가 들린다.\n\n수아  오늘은 답장이 올까?\n'
  const edited = body + '\n모래가 봉투 틈으로 흘러내린다.\n'
  async function create() {
    await el('#connect')
    await size(1280, 800)
    await wait(500)
    await snap('welcome_1280')
    await write('#workspace-label', '봄날 작업실')
    await click('#connect')
    await el('.library')
    await call('size', [1280, 800])
    await wait(250)
    await snap('library_window_1280')
    await size(1280, 800)
    geometry('14인치 기본 영역', 240, 1040, 0)
    assert(!!$('.empty-library') && all('.steps button').length === 6, '첫 실행과 제작 단계')
    await snap('library_empty')
    await click('#new-project')
    await click('#series')
    await write('#project-title', '파도 우체국')
    await write('#project-summary', '파도가 부친 편지를 한 통씩 배달하는 작은 우체국.')
    await snap('start_series')
    await click('#create')
    await el('.progress-card')
    assert(
      $('#document-body').value.includes('파도 우체국') && all('.doc-actions button').length === 3,
      '시리즈 기획 문서'
    )
    await wait(550)
    await snap('status_1280')
    await key('BracketRight', ']')
    geometry('오른쪽 서랍과 아이콘 레일', 48, 1232, 320, true)
    assert(all('.slots li').length === 6, '제작 폴더 6개')
    await snap('drawer_1280')
    await esc()
    geometry('서랍 닫기', 240, 1040, 0)
    await click('button[data-kind="대본"]')
    await until(() => readyDoc() && $('#document-body').value.startsWith('# 대본'), '대본 편집기')
    await write('#document-body', body + '[미정]')
    await key('Digit1', '1')
    await el('#proceed')
    await click('dialog [data-autofocus]')
    assert($('#document-body').value === body + '[미정]', '저장 전 이동 취소')
    await click('#check')
    await el('#apply-fix')
    assert(!!$('.preflight[data-pass="false"]'), '교정 규칙 위반 감지')
    await snap('review_soft')
    await click('#apply-fix')
    await el('.preflight[data-pass="true"]')
    assert($('#document-body').value.trim() === body.trim(), '교정 후 재검사와 원문 유지')
    await esc()
    await key('KeyS', 's')
    await savedDoc()
    const before = $('#document-body').value
    assert(before.trim() === body.trim(), '단축키 저장')
    await write('#document-body', edited)
    const mark = performance.now()
    await call('change')
    await until(() => $('.conflict'), '외부 수정 감지', 6500)
    timing.conflict = Math.round(performance.now() - mark)
    assert($('#save').disabled, '외부 수정 시 덮어쓰기 방지')
    await click(button('나란히 비교', '.conflict'))
    assert(
      $('.external-pane textarea').value.includes('외부에서 수정') && $('#document-body').value === edited,
      '두 원문 나란히 비교'
    )
    await snap('compare_1280')
    await click(button('내 편집 유지', '.conflict'))
    await click('#save')
    await savedDoc()
    assert($('#document-body').value === edited, '내 편집 저장')
    await click('button[aria-label="창작 이력"]')
    await until(() => all('.audit-list li').length >= 5, '문서 이력')
    assert(all('.audit-list li').length >= 5, '생성, 검사, 편집 이력', all('.audit-list li').length)
    await snap('history')
    await close()
    await key('Comma', ',')
    await el('.settings')
    await click(button('AI 연결', '.settings'))
    await write('#provider', 'codex')
    await click('#save-provider')
    await el('.brain-form .good')
    assert($('#provider').value === 'codex', 'AI 제공사 선택 저장')
    await click(button('런타임 및 애드온', '.settings'))
    await until(() => all('[data-addon]').length === 12, '애드온 감지', 25500)
    assert(
      true,
      '도구별 감지 상태',
      Object.fromEntries(all('[data-addon]').map((e) => [e.dataset.addon, e.dataset.status]))
    )
    await snap('addons')
    await close()
    await key('KeyJ', 'j')
    await el('.chat')
    finishTransitions()
    await until(
      () => rect('.chat')[2] === 360 && rect('.chat')[3] === 520,
      '플로팅 채팅 열림 애니메이션 완료'
    )
    assert(rect('.chat')[2] === 360 && rect('.chat')[3] === 520, '플로팅 채팅 크기')
    await click('button[aria-label="자료 참조"]')
    await el('.mention-list button')
    await click('.mention-list button')
    await el('.ref-list')
    await write('.chat textarea', $('.chat textarea').value + '이 장면의 공간 설정을 검토해 줘.')
    await click('.send')
    assert(
      !!$('#proceed') && $('.confirm-note').textContent.includes('요금'),
      'AI 요청 전 비용 고지와 사용자 확인'
    )
    await click('dialog [data-autofocus]')
    await snap('chat_reference')
    await click('button[aria-label="오른쪽 고정"]')
    assert(!!$('.chat.docked'), '채팅 도킹')
    await key('KeyJ', 'j')
    await key('KeyK', 'k')
    await write('.palette input', '파도')
    await el('.result-list button')
    assert($('.result-list button').textContent.includes('파도'), '통합 작품 검색')
    await close()
    await size(1440, 900)
    geometry('대화면 편집기', 240, 880, 320)
    await snap('editor_1440')
    await size(1024, 768)
    geometry('분할 창 편집기', 48, 976, 0)
    await click('.sidebar-tabs button[aria-label="규칙"]')
    assert(
      !!$('.side-sheet') && all('.protected li').length === 4 && all('.ruleset>.check').length === 5,
      '시스템 보호와 기본 규칙'
    )
    await snap('rules_1024')
    await esc()
    await size(768, 640)
    geometry('최소 너비 편집기', 48, 720, 0)
    await snap('editor_768')
    await size(1280, 800)
    await key('Digit1', '1')
    await el('.work-card')
    assert(
      all('.work-card').length === 1 && all('.contact-sheet>*').length === 4,
      '회차 카드와 네 칸 미리보기'
    )
    await snap('series_1280')
    await click('.work-open')
    await el('.progress-card')
    await click('[data-kind="대본"]')
    await until(() => readyDoc() && $('#document-body').value === edited, '재실행 전 문서 확인')
  }
  async function reopen() {
    await until(readyDoc, '편집기 복원', 10000)
    assert(
      $('#document-body').value === edited &&
        $('#save').disabled &&
        $('#profile').textContent.includes('파도 우체국'),
      '앱 재실행 후 최근 작품과 대본 원문 복원'
    )
    await size(1280, 800)
    await snap('reopen_1280')
    await key('Comma', ',')
    await click(button('AI 연결', '.settings'))
    assert($('#provider').value === 'codex', '재실행 후 제공사 복원')
    await close()
    await key('BracketRight', ']')
    await click(button('다음 회차 만들기', '.inspector'))
    await click('#create')
    await until(
      () =>
        readyDoc() && $('.progress-card') && $('#profile').textContent.includes('02화') && !$('dialog[open]'),
      '다음 회차'
    )
    assert(await key('Digit1', '1'), '두 번째 회차 직후 첫 단축키 처리')
    await until(() => all('.work-card').length === 2, '회차 두 개')
    await click(button('단편', '.filters'))
    assert(!$('.work-card'), '단편 필터')
    await click(button('시리즈', '.filters'))
    assert(all('.work-card').length === 2, '새 회차와 시리즈 필터')
    await click('button[aria-label="목록 보기"]')
    await snap('list_series')
    await click('button[aria-label="위키 문서 만들기"]')
    await write('#document-name', '등장인물')
    await click(button('편집 시작', 'dialog'))
    await write('#document-body', '# 등장인물\n\n수아는 우체국의 막내 집배원이다.')
    await click('#save')
    await el('#proceed')
    await click('#proceed')
    await savedDoc()
    await write('input[aria-label="위키 검색"]', '집배원')
    await until(() => $('.hit strong')?.textContent.includes('등장인물'), '위키 즉시 검색')
    assert(true, '위키 승인 저장 및 한국어 본문 검색')
    await click('.sidebar-tabs button[aria-label="규칙"]')
    await click('button[aria-label="규칙 팩 만들기"]')
    await write('#document-name', '표기 원칙')
    await click(button('편집 시작', 'dialog'))
    await el('textarea.code-text')
    await write(
      '#document-body',
      'pack_id: draft_style\npack_name: 표기 원칙\nversion: "1.0"\nenabled: true\ndescription: 대본 초안 검토\nrules:\n  - id: CHECK_PHRASE\n    title: 임시 문구\n    severity: hard\n    override_policy: forbidden\n    scope: { steps: [1] }\n    check: { engine: deterministic, op: regex_forbid, params: { pattern: "검증용문구" } }\n    message: 임시 문구를 삭제하세요.\n'
    )
    await click('#save')
    await click('#proceed')
    await savedDoc()
    await until(() => all('.ruleset').length === 2, '추가한 규칙 팩 활성화')
    await key('Digit1', '1')
    await el('.work-open')
    await click('.work-open')
    await el('.progress-card')
    const before = $('#document-body').value
    await write('#document-body', before + '검증용문구')
    await click('#save')
    await el('.preflight .issue')
    assert($('#save').disabled && !!$('.issue .hard'), '사용자 필수 규칙으로 직접 저장 차단')
    await snap('review_hard')
    await esc()
    await write('#document-body', before)
    await key('Digit1', '1')
    await el('.library')
  }
  async function linked() {
    await el('#connect')
    await size(1280, 800)
    await click(button('기존 폴더 연결', '.welcome'))
    await write('#workspace-label', '여름 작업실')
    for (const kind of ['works', 'assets', 'wiki']) {
      const s = 'button[data-pick="' + kind + '"]'
      const old = $(s).title
      await click(s)
      await until(() => $(s).title !== old, '외부 폴더 선택 ' + kind)
    }
    const mark = performance.now()
    await click('#connect')
    await until(() => $('.work-card'), '기존 작품 연결', 35000)
    timing.link = Math.round(performance.now() - mark)
    await until(
      () => all('.work-card img').filter((i) => i.naturalWidth > 0).length >= 4,
      '원본 썸네일',
      15000
    )
    await wait(1200)
    geometry('기존 라이브러리 14인치', 240, 1040, 0)
    const cards = all('.work-card')
    assert(
      cards.length > 0 && cards.every((c) => c.querySelectorAll('.contact-sheet>*').length === 4),
      '기존 작품과 네 칸 대표 이미지',
      {
        cards: cards.length,
        episodes: all('.work-card .episode').length,
        loaded: all('.work-card img').filter((i) => i.naturalWidth > 0).length,
      }
    )
    await snap('linked_1280')
    const covers = all('.work-card .contact-sheet .thumb')
    for (const card of cards) {
      const group = [...card.querySelectorAll('.thumb')]
      if (group.every((node) => node.querySelector('img')?.naturalWidth)) continue
      card.scrollIntoView({ block: 'center', behavior: 'instant' })
      await until(
        () => group.every((node) => node.querySelector('img')?.naturalWidth || node.querySelector('svg')),
        '표지 미리보기 대기',
        15000
      )
    }
    const decoded = covers.filter((node) => node.querySelector('img')?.naturalWidth > 0).length
    const complete = cards.filter((card) => card.querySelectorAll('.thumb img').length === 4).length
    const empty = cards.filter((card) => !card.querySelector('.thumb')).length
    assert(covers.length > 0 && decoded === covers.length, '연결된 전체 표지 디코딩', {
      decoded,
      expected: covers.length,
      complete,
      partial: cards.length - complete - empty,
      empty,
    })
    $('.stage').scrollTop = 0
    $('.library').scrollTop = 0
    cards[0].scrollIntoView({ block: 'nearest', behavior: 'instant' })
    await wait(180)
    await size(1440, 900)
    geometry('기존 라이브러리 대화면', 240, 880, 320)
    await snap('linked_1440')
    await click('button[aria-label="목록 보기"]')
    await snap('linked_list')
    await click('button[aria-label="카드 보기"]')
    await click(button('시리즈', '.filters'))
    assert(
      all('.work-card').length > 0 && all('.work-card').every((c) => c.querySelector('.episode')),
      '시리즈 분류'
    )
    await until(() => $('.work-card.selected .episode') && $('.inspector .episode'), '시리즈 정보 연동')
    assert(
      $('.work-card.selected .episode').textContent === $('.inspector .episode').textContent,
      '필터에 맞춰 선택 작품 갱신'
    )
    await click(button('전체', '.filters'))
    await click('.sidebar-tabs button[aria-label="에셋"]')
    await until(() => $('.asset-tile'), '원본 트리')
    await click('.asset-tile')
    await el('.asset-meta')
    assert($('.asset-meta').textContent.includes('SHA-256'), '원본 메타데이터 보기')
    await close()
    await size(1280, 800)
    await key('Comma', ',')
    await el('.settings .profile-name')
    const numbers =
      $('.profile-name p')
        .textContent.replaceAll(',', '')
        .match(/[0-9]+/g)
        ?.map(Number) ?? []
    const excluded = $('.settings-body')?.textContent.match(/하드 링크 ([0-9,]+)개/)?.[1]
    assert(numbers.length === 3 && numbers.every((n) => n > 0), '연결 폴더 집계', {
      works: numbers[0],
      documents: numbers[1],
      assets: numbers[2],
      hardlinks: Number(excluded?.replaceAll(',', '') || 0),
    })
    await close()
    await click('.sidebar-tabs button[aria-label="규칙"]')
    await click('button[aria-label="규칙 팩 만들기"]')
    await click('#import-rule')
    await until(() => $('dialog [role="status"]')?.textContent.includes('규칙 14개'), '사용자 규칙 미리보기')
    assert($('#document-name').value.endsWith('_rules'), '규칙 팩 가져오기와 적용 전 취소')
    await close()
    await click('.sidebar-tabs button[aria-label="위키"]')
    await write('.panel-tools input', '영상')
    await until(() => $('.hit strong'), '기존 한국어 위키 검색')
    assert(all('.hit').length > 0, '기존 위키 검색 결과', all('.hit').length)
    await click('.work-open')
    await el('.progress-card')
    assert(readyDoc() || $('#document-body')?.readOnly, '기존 상태 문서 열기')
  }
  try {
    await until(() => window.__TAURI_INTERNALS__ && $('#root'), '앱 초기화')
    if (scenario === 'updates' || scenario === 'updatenew')
      await window.updateTest({ scenario, trace, $, all, call, assert, until, click, el, size, write, snap, wait, finishTransitions, close })
    else if (['create', 'reopen', 'linked'].includes(scenario)) await { create, reopen, linked }[scenario]()
    else if (scenario.startsWith('studio')) await window.studioFlow({scenario,trace,$,all,button,click,el,key,snap,size,wait,readyDoc,write,geometry,assert,until,rect,esc,call})
    else if(scenario.startsWith('edit'))await window.timelineTest({scenario,trace,$,all,button,click,el,key,snap,size,wait,readyDoc,write,geometry,assert,until,rect,esc})
    else if (
      scenario.startsWith('s6') || ['bridge', 'review', 'reviewrestart', 'modes', 'disarmed', 'orders', 'recheck'].includes(scenario)
    )
      await window.reviewTest({
        scenario,
        trace,
        $,
        all,
        button,
        click,
        el,
        key,
        snap,
        size,
        wait,
        readyDoc,
        write,
        geometry,
        assert,
        until,
        rect,
        esc,
        verify: call,
      })
    else
      await window.productionTest({
        scenario,
        trace,
        $,
        all,
        button,
        click,
        el,
        key,
        snap,
        size,
        wait,
        readyDoc,
        write,
        geometry,
        assert,
        until,
        rect,
        esc,
      })
    assert(!errors.length, '웹뷰 실행 오류 없음')
    trace.ok = true
  } catch (e) {
    trace.failure = String(e)
    trace.last = shape()
    trace.message = [$('[role="alert"]'), $('.setup-status'), $('.toast'), $('.modal .error')]
      .filter(Boolean)
      .map((e) => e.textContent.slice(0, 200))
    try {
      if (scenario !== 'bridge') await snap('failed_' + scenario)
    } catch {}
  }
  timing.total = Math.round(performance.now() - start)
  await call('finish', trace)
})()
