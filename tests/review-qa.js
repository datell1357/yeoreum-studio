// In the non-activating app-qa window, with an isolated local profile.
window.reviewTest = async function ({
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
  verify,
}) {
  if (scenario === 'bridge') {
    await until(() => readyDoc() || $('.work-card'), '작품 또는 라이브러리')
    if (!readyDoc()) {
      const work=all('.work-card').find(card=>card.querySelector('.episode')?.textContent==='01화')
      await click(work?.querySelector('.work-open'))
    }
  }
  await until(readyDoc, '검증 작업실 재시작')
  const profile = $('.studio').dataset.workspace
  const send = (action) => window.__TAURI_INTERNALS__.invoke('studio', { request: { profile, action } })
  const snapshot = () => send({ type: 'snapshot' })
  const project = (await snapshot()).profile.prefs.project
  const query = (task) => send({ type: 'production', project, task })
  const take = (kind, extra = {}) => query({ op: 'take', request: { kind, ...extra } })
  const web = (kind, extra = {}) => query({ op: 'bridge', request: { kind, ...extra } })
  const load = () => query({ op: 'load' })
  const press = async (text, scope = '') => {
    await until(() => button(text, scope), text + ' 표시')
    await click(button(text, scope))
  }
  const labeled = (name) => '[aria-label="' + name + '"]'
  const input = async (label, v, tag = 'input') => {
    await write(tag + labeled(label), String(v))
    $(tag + labeled(label)).blur()
    await wait(75)
  }
  const go = async (n) => {
    await click(all('.steps button')[n - 1])
    await el('.phase-' + n)
    await wait(120)
  }
  const dismiss = async () => {
    if ($('.toast button')) await click('.toast button')
  }
  const idle = async () => {
    await until(() => !$('.production-bar .busy'), '작업 대기', 48000)
    await wait(150)
  }
  const refused = async (job, label) => {
    let rejected = false
    try {
      await job()
    } catch {
      rejected = true
    }
    assert(rejected, label)
  }
  const confirm = async () => {
    await click('#proceed')
    await idle()
  }
  const publish = async (n) => {
    await press('저장하고 검사')
    await idle()
    const label = 'v' + String(n).padStart(2, '0') + ' 발행'
    assert(
      button(label) && !button(label).disabled,
      '검사 통과 ' + n,
      $('.audit-read') ? undefined : $('.inspector')?.innerText.slice(-260)
    )
    await press(label)
    if ($('#proceed')) await confirm()
    await idle()
    assert((await load()).versions[0]?.number === n, '판본 추가 ' + n)
    await dismiss()
  }
  const activeShot = (d) =>
    d.doc.value.blocks.flatMap((b) => b.scenes).find((s) => s.id === d.doc.value.current)
  const budget = () => send({ type: 'budget', project })
  async function bridge() {
    await size(1440, 900)
    await go(4)
    const saved = await load()
    const ver = saved.versions.find((v) => v.scene === saved.doc.value.current && v.platform === 'gemini')
    if (!ver) {
      await input('플랫폼', 'gemini', 'select')
      await input('모델 원문', saved.versions[0].raw, 'textarea')
      await publish(saved.versions[0].number + 1)
    } else {
      await press('저장하고 검사')
      await idle()
    }
    const d = await load()
    const v = d.versions[0]
    assert(
      v.web && v.preview && v.refs.length === 3 && v.platform === 'gemini' && v.raw === d.versions[1].raw,
      '해시가 있는 원본 세 개와 발행 당시 촬영본'
    )
    const params = {
      version: v.id,
      rev: d.doc.rev,
      media: 'video',
      role: 'character',
      approved: false,
      exceptions: [],
    }
    await refused(() => web('prepare', params), '전송 동의 누락 거절')
    await refused(
      () => web('prepare', { ...params, approved: true, version: d.versions[1].id }),
      '지난 발행판과 현재 전송 대상 불일치 거절'
    )
    await press('제작 도구', '.production-panel')
    await click('.extension-location summary')
    const location = await el('.extension-location input')
    assert(location.value.endsWith('/extension'), '앱의 확장 리소스 경로')
    await click('.extension-location summary')
    for (const media of ['video', 'image']) {
      if (v.results.some((t) => t.kind === media)) continue
      if (button('원문 검사로 이동')) {
        await press('원문 검사로 이동')
        await press('저장하고 검사')
        await idle()
        await press('제작 도구', '.production-panel')
        assert(!button('원문 검사로 이동'), '변경 감지 후 검사 갱신')
      }
      await input('받을 결과', media, 'select')
      if (media === 'image') await input('저장 분류', 'prop', 'select')
      assert(!button('원문 검사로 이동'), '검사 및 발행 유지')
      await press('v' + String(v.number).padStart(2, '0') + ' 연결 준비')
      await el('dialog .transfer-check')
      assert(
        $('.transfer-check pre').textContent === v.raw &&
          v.refs.every((r) => $('.transfer-check').textContent.includes(r.name)),
        '전달 범위 직접 확인 ' + media
      )
      if (media === 'video') await snap('bridge_consent')
      await press('전달 동의 및 연결', 'dialog')
      await idle()
      const code = await el(labeled('일회용 연결 코드'))
      await verify('pair', code.value)
      await until(
        () => $('.bridge-state[data-state=waiting]') || $('.bridge-state[data-state=failed]'),
        '브라우저 입력 대기',
        32000
      )
      assert(
        !!$('.bridge-state[data-state=waiting]') && !$(labeled('일회용 연결 코드')),
        '코드 폐기와 결제 전 직접 클릭 대기 ' + media,
        $('.bridge-state')?.querySelector('[role=alert]')?.textContent
      )
      if (media === 'video') await snap('bridge_waiting')
      await until(
        () => $('.bridge-state[data-state=done]') || $('.bridge-state[data-state=failed]'),
        '자동 이동 대기',
        35000
      )
      const status = await web('status')
      assert(
        status?.state === 'done' && status.result.info.kind === media,
        '다운로드 완료와 검증 후 이동 ' + media,
        status.error
      )
      await until(() => $('.bridge-state button') && !$('.bridge-state button').disabled, '검수 이동 가능')
      assert(
        (await load()).versions[0].results.some((t) => t.hash === status.result.info.hash),
        '버전에서 수령 해시 일치 ' + media
      )
      trace[media] = {
        hash: status.result.info.hash,
        code: status.result.code,
        file: status.result.file,
        media,
        width: status.result.info.width,
        height: status.result.info.height,
      }
      if (media === 'image') await snap('bridge_done')
    }
    const b = await budget()
    assert(b.spent === '0' && b.reserved === '0', '웹 작업 자동 차감 0')
    await click('.bridge-state button')
    await until(() => $('.proof-pair img')?.naturalWidth > 0, '시트 검수 화면', 15000)
    assert($('.proof-pair').dataset.paired === 'false' && !$('.proof-seek'), '이미지 한 장의 원본 대조')
    await snap('review_image')
  }
  const phrase = '등대파랑검수'
  const rejectText = '제외문장모래색'
  const holdText = '보류문장물비늘'
  const find = async (q) =>
    (await send({ type: 'search', q })).filter((r) => JSON.stringify(r).includes('raw/feedback/'))
  const getFrame = () => Number($('.proof-pair')?.dataset.frame ?? -1)
  const paired = () =>
    all('.compare-source').length === 2 &&
    all('.compare-source').every((im) => im.complete && im.naturalWidth > 0)
  const digest = async (src) => {
    const buf = Uint8Array.from(atob(src.split(',')[1]), (c) => c.charCodeAt(0))
    const hash = await crypto.subtle.digest('SHA-256', buf)
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
  }
  const chooseTake = async (id) => {
    await input('검수 테이크', id, 'select')
    await until(() => $(labeled('검수 테이크')).value === id && paired(), '선택한 테이크의 영상 두 개', 30000)
  }
  const selectVerdict = async (text) => {
    await press(text, '.review-verdict')
    await press('판정 저장')
    await idle()
    await dismiss()
  }
  const capture = () => {
    const images = all('.compare-source')
    return {
      time: Math.round(performance.now()),
      at: getFrame(),
      index: images.map((im) => Number(im.dataset.index)),
      urls: images.map((im) => im.currentSrc || im.src),
    }
  }
  const hashed = async (r) => ({
    time: r.time,
    at: r.at,
    index: r.index,
    sha: await Promise.all(r.urls.map(digest)),
  })
  async function enterVideo() {
    await go(5)
    const d = await load()
    const v = d.versions.find((v) => v.results.some((t) => t.code === 'T001'))
    const t = v.results.find((t) => t.code === 'T001')
    if ($(labeled('검수 테이크'))?.value !== t.id) await chooseTake(t.id)
    else await until(paired, '두 원본 복원', 22000)
    return { v, t }
  }

  async function playBoth({ v, t }) {
    const meta = await take('inspect', { id: t.id })
    assert(
      meta.left === 72 && meta.right === 72 && meta.count === 72 && meta.fps === 24,
      '24fps 공통 구간 72프레임'
    )
    assert(
      meta.scan.samples === 30 && !meta.scan.all_flat && $('.technical').textContent.includes('표본 30장'),
      '0.1초 기술 검사 30장'
    )
    assert(meta.hash === t.hash && meta.preview === v.preview.digest, '발행 당시 원본 쌍 고정')
    assert($('.proof-strip').dataset.count === '30', '0.1초 표본 30개')
    await until(
      () =>
        all('.proof-sample img').length === 30 &&
        all('.proof-sample img').every((im) => im.complete && im.naturalWidth > 0),
      '스트립 준비'
    )
    trace.strips = {}
    async function sample(mode, total) {
      const strip = $('.proof-strip')
      const entries = {}
      for (let offset = 0; offset < total; offset += 18) {
        strip.scrollLeft = offset * 104
        await wait(150)
        await until(
          () => all('.proof-sample').every((el) => el.querySelector('img')?.naturalWidth > 0),
          '아래쪽 표본 로드'
        )
        for (const e of all('.proof-sample')) {
          const n = Number(e.dataset.index)
          if (!entries[n]) entries[n] = await digest(e.querySelector('img').currentSrc)
        }
      }
      strip.scrollLeft = 0
      await wait(140)
      trace.strips[mode] = entries
      const indices = Object.keys(entries).map(Number)
      assert(
        indices.length === total &&
          indices.every((n, i) => n === (mode === 'full' ? i : Math.round((24 * i) / 10))),
        '표본 시각 대조 ' + mode,
        indices.length
      )
    }
    await sample('tenths', 30)
    await until(
      () =>
        all('.master-track img').length === 4 && all('.master-track img').every((im) => im.naturalWidth > 0),
      '고정 원본과 참조 세 개 대조'
    )
    await click('.proof-sample[data-index="24"]')
    await until(() => getFrame() === 24, '1초 이동')
    await press('삼분할')
    await press('위치도')
    await press('실루엣')
    await until(() => $('.review-silhouette canvas')?.width > 0, '배우 실루엣')
    assert(
      all('.thirds-lines').length === 2 &&
        all('.blocking-map').length === 2 &&
        all('.blocking-map span').length > 0 &&
        all('.blocking-map svg').length === 2,
      '위치도·삼분할·실루엣 중첩'
    )
    const geometryProof = () => {
      const pictures = all('.proof-picture')
      const boxes = pictures.map((e) => {
        const r = e.getBoundingClientRect()
        return [r.x, r.y, r.width, r.height]
      })
      assert(
        boxes.every(
          ([x, y, w, h]) =>
            w > 250 && h > 145 && Math.abs(w / h - 16 / 9) < 0.02 && x >= 0 && y > 0 && y + h < innerHeight
        ) && boxes[0][0] + boxes[0][2] < boxes[1][0],
        '두 화면 비율과 겹침 검사 ' + innerWidth,
        boxes
      )
      assert(
        all('.review,.review-detail,.proof-player,.review-top').every(
          (e) => e.scrollWidth <= e.clientWidth + 1
        ),
        '중앙과 오른쪽 패널 가로 넘침 0 ' + innerWidth
      )
      const m = rect('.master-track')
      assert(m[1] + m[3] <= innerHeight, '원본 시트 하단 가림 없음 ' + innerWidth, m)
    }
    geometry('검수 1440', 240, 880, 320)
    geometryProof()
    await snap('review_1440')
    await size(1280, 800)
    geometry('검수 1280', 48, 912, 320)
    geometryProof()
    await snap('review_guides_1280')
    for (const t of ['실루엣', '위치도', '삼분할']) await press(t)
    await press('24fps')
    await sample('full', 72)
    trace.seeks = []
    for (const n of [0, 48, 9, 71, 1, 57, 23, 24, 0]) {
      await write('.proof-seek', String(n))
      await until(() => getFrame() === n && paired(), '이동 ' + n)
      trace.seeks.push(await hashed(capture()))
    }
    $('.proof-seek').blur()
    await key('ArrowRight', 'ArrowRight', false)
    assert(getFrame() === 1, '방향키 한 프레임')
    const tenth = async (key) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: key, key, bubbles: true, shiftKey: true, cancelable: true })
      )
      await wait(90)
    }
    await tenth('ArrowRight')
    assert(getFrame() === 2, '오른쪽 0.1초')
    await tenth('ArrowLeft')
    assert(getFrame() === 0, '왼쪽 0.1초')
    await click(labeled('마지막으로'))
    await until(() => getFrame() === 71 && paired(), '마지막 프레임')
    await snap('review_end_1280')
  }

  async function inspectWithNotes({ v, t }) {
    const meta = await take('inspect', { id: t.id })
    const row = async () => (await load()).versions.flatMap((x) => x.results).find((x) => x.id === t.id)
    if (t.status === 'pending') {
      assert($('.take-lock').disabled, '검수 전 잠금 비활성')
      await refused(
        () => take('lock', { id: t.id, hash: t.hash, locked: true, approved: true }),
        '미채택 잠금 거절'
      )
      await refused(
        () =>
          take('record', {
            id: t.id,
            proof: meta.proof,
            status: 'needs_edit',
            scores: { consistency: 5, reality_coherence: 4, controllability: 3, notes: [], comment: '' },
          }),
        '메모 없는 수정 거절'
      )
      await refused(
        () =>
          take('record', {
            id: t.id,
            proof: '0'.repeat(64),
            status: 'passed',
            scores: { consistency: 5, reality_coherence: 4, controllability: 3, notes: [], comment: '' },
          }),
        '다른 증적의 채택 거절'
      )
      for (const [k, n] of [
        ['일관성', 4],
        ['현실 정합성', 5],
        ['통제성', 4],
      ])
        await click(labeled(k + ' ' + n + '점'))
      await input('검수 위치', 37)
      await until(() => getFrame() === 37, '검수 위치')
      const note = await el('input' + labeled('프레임 메모'))
      note.focus()
      note.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'ArrowRight', key: 'ArrowRight', bubbles: true })
      )
      await wait(100)
      assert(getFrame() === 37, '편집 중 재생 키 억제')
      await input('프레임 메모', rejectText + ' · 손의 축을 맞춘다.')
      await click(labeled('현재 프레임에 메모'))
      await input('판정 의견', holdText + ' · 시선 전환을 늦춘다.', 'textarea')
      await click(labeled('처음으로'))
      await click('.review-marker button')
      await until(() => getFrame() === 37, '시각 메모로 돌아가기')
      await click('.review-detail details summary')
      await input('실패 분류', 'duration', 'select')
      await input('환불 확인', '확인 대기', 'textarea')
      await click('.review-detail details summary')
      await selectVerdict('수정')
      const stored = await row()
      assert(
        stored.status === 'needs_edit' &&
          stored.scores.notes[0].frame === 37 &&
          stored.refund === '확인 대기' &&
          stored.failure === 'duration',
        '시각·판정과 실패 분류·환불 확인 저장'
      )
    }
    let q = await take('queue')
    if (q.length === 3 && !(await find(phrase)).length) {
      const keep = q.find((x) => x.kind === 'keep')
      assert(keep.targets.length === 2 && q.every((x) => x.take === t.id), '교정의 근거와 대상 두 문서')
      assert(!(await find(rejectText)).length && !(await find(holdText)).length, '승인 전 검색 노출 0')
      await refused(
        () => take('decide', { changes: [{ id: keep.id, text: '<금지>', approve: true }] }),
        '잘못된 서식 거절'
      )
      const selected = { id: keep.id, text: phrase + ' 동선과 시선을 유지한다.', approve: true }
      await refused(() => take('decide', { changes: [selected, selected] }), '같은 항목의 중복 승인 거절')
      await click('.feedback-open')
      await write('.correction[data-kind=keep] textarea', selected.text)
      await write('.correction[data-kind=keep] select', 'yes')
      await write('.correction[data-kind=ban] select', 'no')
      await snap('review_feedback')
      await press('승인 1건 · 제외 1건 반영')
      await until(() => all('.correction').length === 1 || $('.feedback-error'), '교정 승인 완료')
      assert(!$('.feedback-error'), '반영 완료', $('.feedback-error')?.textContent)
      await until(() => !$('dialog .dialog-head button')?.disabled, '교정 창 복귀')
      await click('dialog .dialog-head button')
      await refused(() => take('decide', { changes: [selected] }), '같은 교정의 재승인 거절')
      q = await take('queue')
    }
    assert(
      (await find(phrase)).length > 0 && !(await find(holdText)).length && !(await find(rejectText)).length,
      '승인만 FTS5 즉시 검색, 제외·보류 없음'
    )
    if ((await row()).status !== 'passed') {
      await input('판정 의견', '다음 판에서도 시선 방향을 유지한다.', 'textarea')
      await click('.review-detail details summary')
      await input('실패 분류', 'none', 'select')
      await input('환불 확인', '', 'textarea')
      await click('.review-detail details summary')
      for (const gate of all('.review-gates input')) if (!gate.checked) await click(gate)
      await selectVerdict('채택')
      assert((await row()).status === 'passed', '채택 판정')
    }
    if (!(await row()).locked) {
      await click('.take-lock')
      await confirm()
      const locked = await row()
      assert(locked.locked && $('.review-detail .score-row button').disabled, '확정 해시 잠금')
      await refused(
        () => take('lock', { id: t.id, locked: false, approved: false, hash: t.hash }),
        '확인 없는 잠금 해제 거절'
      )
      await refused(
        () => take('lock', { id: t.id, locked: false, approved: true, hash: 'f'.repeat(64) }),
        '다른 파일로 잠금 해제 거절'
      )
      await refused(
        () =>
          take('record', {
            id: t.id,
            status: 'rejected',
            proof: meta.proof,
            scores: {
              consistency: 2,
              reality_coherence: 1,
              controllability: 3,
              notes: [{ frame: 15, text: '수정' }],
              comment: '',
            },
          }),
        '잠긴 원본 판정 변경 차단'
      )
      await click('.take-lock')
      await press('취소', 'dialog')
      assert((await row()).locked, '잠금 해제 취소 보존')
      await click('.take-lock')
      await confirm()
      assert(!(await row()).locked, '직접 잠금 해제')
      await click('.take-lock')
      await confirm()
    }
    await dismiss()
    $('.review-detail').scrollTop = 0
    await snap('review_locked')
    const queue = await take('queue')
    const second = queue.find((x) => x.kind === 'keep')
    if (second) {
      await take('decide', {
        changes: [{ id: second.id, text: phrase + ' 동선과 시선을 유지한다.', approve: true }],
      })
      const suggestion = (await take('queue')).filter((x) => x.kind === 'rule_candidate')
      assert(
        suggestion.length === 1 &&
          suggestion[0].text.includes('규칙 초안') &&
          suggestion[0].targets[0].endsWith('승격_후보함.md'),
        '반복 교정의 독립 승격 후보'
      )
      await take('decide', { changes: [{ id: suggestion[0].id, text: suggestion[0].text, approve: true }] })
      assert(!(await take('queue')).some((x) => x.kind === 'rule_candidate'), '별도 승인 후 후보함으로 이동')
    }
    assert((await row()).locked, '잠금 유지')
  }

  async function review() {
    await size(1440, 900)
    const ref = await enterVideo()
    await playBoth(ref)
    await inspectWithNotes(ref)
  }
  async function reviewrestart() {
    await size(1440, 900)
    const { v, t } = await enterVideo()
    assert(t.locked && t.status === 'passed' && t.scores.notes[0].frame === 37, '재실행 후 잠금·채택·메모')
    assert(
      (await find(phrase)).length > 0 && !(await find(holdText)).length && !(await find(rejectText)).length,
      '재실행 후 승인 항목만 위키 검색'
    )
    assert(!(await web('status')), '재실행 시 연결 폐기')
    const results = async () => (await load()).versions.flatMap((r) => r.results)
    const shorter = '차이확인.mp4'
    const receiveFile = async (file, version) => {
      await press('파일 등록')
      await el('dialog select')
      await until(
        () => Array.from(all('dialog select')[1].options).some((o) => o.value === file),
        '수동 입력 후보'
      )
      const pick = all('dialog select')[1]
      pick.value = file
      pick.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(90)
      assert(all('dialog select')[0].value === version.id, '연결할 발행판 일치 ' + version.number)
      await press('이 판에 등록', 'dialog')
      await until(() => !$('dialog[open]') || $('dialog .error'), '등록 처리 완료', 22000)
      assert(!$('dialog .error'), '영상 등록', $('dialog .error')?.innerText)
      await until(
        () => $('.take-file .truncate')?.textContent === file && paired(),
        '직접 등록한 파일의 화면 준비',
        22000
      )
      const id = $(labeled('검수 테이크')).value
      const r = (await results()).find((t) => t.id === id)
      assert(r.file.endsWith(file) && r.kind === 'video', '등록 파일 선택 ' + r.code)
      assert(!(await take('files')).includes(file), '중복 후보 0')
      await refused(
        () => take('import', { version: version.id, file, approved: true }),
        '중복 등록 거절 ' + r.code
      )
      return r
    }
    await refused(
      () => take('import', { version: v.id, file: '../잘못된경로.mp4', approved: true }),
      '작품 밖 경로 거절'
    )
    await refused(
      () => take('import', { version: v.id, file: '잘못된영상.mp4', approved: true }),
      '위장 영상 거절'
    )
    let edit = (await load()).versions.find((v) => v.branch?.kind === 'incremental_edit')
    if (!edit) {
      await press('작은 수정', '.review-branches')
      await el('.phase-4')
      const raw = $(labeled('모델 원문')).value
      assert(
        raw.startsWith(v.raw) && raw.includes('00:01:13') && raw.includes('손의 축'),
        '작은 수정으로 원문·시각·의견 복원'
      )
      await publish((await load()).versions[0].number + 1)
      edit = (await load()).versions[0]
      assert(
        edit.branch.take === t.id && edit.branch.hash === t.hash && edit.branch.kind === 'incremental_edit',
        '작은 수정 부모 고정'
      )
      await go(5)
    }
    const child = edit.results[0] ?? (await receiveFile(shorter, edit))
    if (child.id !== $(labeled('검수 테이크')).value) await chooseTake(child.id)
    assert(
      child.parent === t.id && child.lineage === 'incremental_edit' && child.fps === 30,
      '작은 수정 30fps 결과의 부모 보존'
    )
    const meta = await take('inspect', { id: child.id })
    assert(
      meta.left === 72 && meta.right >= 40 && meta.right < 45 && meta.count === meta.right,
      '다른 시작점과 길이의 공통 구간',
      [meta.left, meta.right]
    )
    assert(
      meta.scan.samples === 18 && meta.scan.notes.some((x) => x.frame === 41 && x.text.includes('길이')),
      '0.1초 기술 검사 18장과 길이 차이 검출'
    )
    await click('.technical .scan-note:last-child')
    await until(
      () => getFrame() === 41 && $(labeled('프레임 메모')).value.includes('길이'),
      '길이 차이 문제 시각과 문구 복원'
    )
    await click(labeled('처음으로'))
    await until(() => getFrame() === 0, '메모 작성 중 첫 화면으로 이동')
    await click(labeled('현재 프레임에 메모'))
    assert($('.review-marker b').textContent === '00:01:17', '메모는 최초 시각에 고정')
    trace.noteLayout = []
    for (const [width, height] of [
      [1280, 800],
      [1440, 900],
    ]) {
      await size(width, height)
      const parts = all(
        '.review-detail,.technical,.technical .scan-note,.review-marker,.review-marker button:first-child'
      )
      const panel = $('.review-detail').getBoundingClientRect()
      const boxes = parts.map((e) => {
        const box = e.getBoundingClientRect()
        return { x: box.x, width: box.width, overflow: e.scrollWidth - e.clientWidth }
      })
      assert(
        parts.length === 5 &&
          boxes.every((b) => b.overflow <= 1 && b.x >= panel.left && b.x + b.width <= panel.right + 1),
        '길이 경고와 프레임 메모의 가로 넘침 0 ' + width,
        boxes
      )
      for (const selector of ['.technical .scan-note', '.review-marker button:first-child']) {
        const element = $(selector)
        const range = document.createRange()
        range.selectNodeContents(element)
        const box = element.getBoundingClientRect()
        const lines = Array.from(range.getClientRects())
        assert(
          lines.length > 1 &&
            lines.every(
              (r) =>
                r.left >= box.left - 1 &&
                r.right <= box.right + 1 &&
                r.top >= box.top - 1 &&
                r.bottom <= box.bottom + 1
            ),
          '시각과 본문이 버튼 안에 표시 ' + selector + ' ' + width
        )
      }
      trace.noteLayout.push({ width, boxes })
      if (width === 1280) await snap('review_note_1280')
    }
    await chooseTake(t.id)
    await chooseTake(child.id)
    assert($('.review-marker b')?.textContent === '00:01:17', '테이크 전환 후 입력 중인 메모 보존')
    await click(labeled('메모 삭제'))
    await click(labeled('마지막으로'))
    await until(() => getFrame() === meta.right - 1 && paired(), '짧은 영상 공통 마지막 프레임')
    trace.short = await hashed(capture())
    await snap('review_short')
    await chooseTake(t.id)
    let root = (await load()).versions.find((v) => v.branch?.kind === 'fresh_root')
    if (!root) {
      await press('큰 변경', '.review-branches')
      await el('.phase-4')
      const draft = $(labeled('모델 원문')).value
      assert(
        draft.startsWith(v.raw) && draft.includes('마스터 시트') && !draft.includes('직전 결과'),
        '큰 변경은 최초 원재료로 재시작'
      )
      await publish((await load()).versions[0].number + 1)
      root = (await load()).versions[0]
      assert(
        root.branch.kind === 'fresh_root' && root.refs.every((r, i) => r.hash === v.refs[i].hash),
        '큰 변경 원본 세 개 보존'
      )
      await go(5)
    }
    const independent = root.results[0] ?? (await receiveFile('다른새판.mp4', root))
    const final = await load()
    assert(!independent.parent && independent.lineage === 'fresh_root', '큰 변경의 부모 연결 없음')
    const origin = final.versions.find((x) => x.id === v.id)
    assert(
      origin.raw === v.raw && origin.results[0].locked && origin.results[0].hash === t.hash,
      '분기 이후 발행본 원문과 잠금 유지'
    )
    await go(4)
    await press('캔버스', '.production-bar')
    await wait(200)
    await snap('review_board')
    await click(labeled('테이크와 분기'))
    await input('분기할 테이크', t.id, 'select')
    assert(
      button('작은 수정', 'dialog') &&
        !button('작은 수정', 'dialog').disabled &&
        button('큰 변경', 'dialog') &&
        button('1080p 승격', 'dialog') &&
        button('확정본 검수', 'dialog'),
      '캔버스에서 확정 판과 분기 메뉴'
    )
    await snap('review_menu')
    await press('닫기', 'dialog')
    await click('.bn-5')
    await el('.phase-5')
    assert(!!$('.review'), '캔버스에서 05 진입')
  }
  async function orders() {
    const fixture = (name) => verify('order_fixture', name)
    const initial = await load()
    const rev = await query({ op: 'save', rev: initial.doc?.rev ?? 0, ...(await fixture('scene')) })
    const check = () => query({ op: 'check', rev, action: 'inspect', exceptions: [] })
    const report = await check()
    assert(
      !report.report.hard && !report.report.rubrics.length,
      '격리 시트의 실제 규칙 검사',
      report.report.issues.map((i) => i.id)
    )
    await query({ op: 'publish', rev, summary: '격리 원장 검수', exceptions: [] })
    const version = (await load()).versions[0].id
    const call = (kind, body) => query({ op: 'connect', request: { kind, ...body } })
    const enter = async (mode = 'auto', limit = '6') => {
      const b = await query({ op: 'mode', confirmed: true, mode, limit })
      await check()
      return b.epoch
    }
    const run = (epoch, node, alternate = null) =>
      call('produce', {
        rev,
        epoch,
        node,
        version,
        remote: '35d51577-3aae-4058-8b29-39f5a8b644d9',
        alternate,
      })
    const next = (epoch, submit) => call('follow', { epoch, submit })
    const count = () => fixture('count')
    let key = await enter('auto', '1')
    await refused(() => run(key, 'over'), '견적이 잔여 한도를 초과해 제출 전 차단')
    assert(!!(await budget()).stopped && (await count()) === 0, '초과 견적의 원장·전송 변경 없음')
    key = await enter()
    await fixture('empty')
    await refused(() => run(key, 'low'), '계정 잔액 1.9에서 견적 2 거절')
    assert((await budget()).reserved === '0' && (await count()) === 0, '잔액 부족 시 미예약')
    await fixture('normal')
    key = await enter('unattended')
    await fixture('signed_out')
    await refused(() => run(key, 'invalid'), '로그인 범위 변경 차단')
    assert((await budget()).mode === 'manual' && (await count()) === 0, '로그인 범위 변경 시 수동 복귀')
    await fixture('normal')
    key = await enter()
    const first = await run(key, 'blank', 'corrected')
    assert(first.state === 'submitted' && (await budget()).reserved === '2', '첫 견적 예약')
    const second = await next(key, first.submit)
    const mid = await budget()
    assert(
      second.previous && second.submit !== first.submit && (await count()) === 2,
      '실제 단색 검출 후 지정한 노드 한 건만 제출'
    )
    assert(mid.spent === '2' && mid.reserved === '2' && mid.remaining === '2', '첫 수령 정산과 후속 예약')
    const receipt = await next(key, second.submit)
    const v = (await load()).versions[0]
    assert(v.results.length === 2 && v.results[1].id === receipt.take, '첫 결과와 수정 결과를 한 판에 보존')
    const firstProof = await take('inspect', { id: second.previous })
    assert(firstProof.scan.all_flat && firstProof.scan.notes[0].frame === 0, '실제 단색 PNG 판정')
    assert(
      receipt.scan.samples === 1 && !receipt.scan.all_flat && receipt.scan.notes.length === 0,
      '수정 결과의 실제 픽셀 확인'
    )
    const b = await budget()
    assert(b.spent === '4' && b.reserved === '0' && b.remaining === '2', '두 건 정산과 중복 비용 0')
    const copy = await call('collect', { submit: second.submit, approved: true })
    assert(
      copy.id === receipt.take && (await load()).versions[0].results.length === 2,
      '같은 접수 번호 중복 수령 방지'
    )
    await refused(() => next(key, second.submit), '종료한 자동 지시 재사용 차단')
    await refused(() => run(key, 'corrected'), '같은 지시의 재실행 거절')
    assert((await count()) === 2, '중복 제출 0건')
    key = await enter()
    await fixture('unknown')
    let unknown
    try {
      await run(key, 'unclear')
    } catch (e) {
      unknown = String(e).match(/[0-9a-f-]{36}$/)?.[0]
    }
    const held = await budget()
    assert(
      unknown && held.reserved === '2' && held.remaining === '0' && held.stopped,
      '접수 응답 불명확 시 예약 유지 및 실행 중지'
    )
    await fixture('normal')
    await refused(() => run(key, 'unclear'), '불분명한 전송 재제출 거절')
    const recovered = await call('status_of', { submit: unknown })
    const end = await budget()
    assert(
      recovered.settled === 2 &&
        end.spent === '6' &&
        end.remaining === '0' &&
        end.reserved === '0' &&
        (await count()) === 3,
      '조회로만 정산 복구'
    )
    await send({ type: 'stop' })
    const scores = {
      consistency: 4,
      reality_coherence: 4,
      controllability: 4,
      notes: [],
      comment: '검수 시험',
    }
    const last = v.results[1]
    const proof = await take('inspect', { id: last.id })
    await take('record', { id: last.id, scores, proof: proof.proof, status: 'passed' })
    assert((await load()).versions[0].results[1].status === 'passed', '수령한 결과 판정 저장')
    const verified = await verify('integrity', last.id)
    assert(
      verified.refused.length === 6 && verified.locked,
      '6종 변조 거절, 복원 후 확정과 DB 직접 변경 차단',
      verified.refused
    )
    trace.local = {
      count: await count(),
      spent: end.spent,
      remaining: end.remaining,
      reserved: end.reserved,
      flat: firstProof.scan,
      corrected: receipt.scan,
    }
  }

  async function recheck() {
    await size(1440, 900)
    const { t } = await enterVideo()
    assert(t.locked, '최초 검수 재열기')
    await wait(650)
    const seen = [capture()],
      painted = []
    let token = 0
    trace.steps = []
    const ob = new MutationObserver(() => {
      if (seen.at(-1).at !== getFrame()) {
        seen.push(capture())
        trace.steps.push([getFrame(), Math.round(performance.now() - then)])
      }
    })
    ob.observe($('.proof-pair'), { attributes: true, attributeFilter: ['data-frame'] })
    const tick = () => {
      if (paired() && getFrame() !== painted.at(-1)?.at) painted.push(capture())
      token = window.setTimeout(tick, 6)
    }
    tick()
    const then = performance.now()
    await key('Space', ' ', false)
    await until(
      () => getFrame() === 71 && $('.proof-player').dataset.playing === 'false',
      '두 화면 동시 재생 종료',
      130000
    )
    trace.timing.playback = Math.round(performance.now() - then)
    await wait(100)
    clearTimeout(token)
    ob.disconnect()
    assert(
      seen.length === 72 && seen.every((r, i) => r.at === i && r.index.every((x) => x === i)),
      '재생 순서와 화면 인덱스 72쌍',
      seen.length
    )
    trace.playback = []
    for (const r of seen) trace.playback.push(await hashed(r))
    trace.visible = []
    for (const r of painted) trace.visible.push(await hashed(r))
    assert(
      trace.visible.length >= 65 && trace.visible.at(-1).at === 71,
      '디코딩 완료 표시 시각 수',
      trace.visible.length
    )
    await snap('review_reopen')
  }

  async function modes() {
    await size(1280, 800)
    assert((await budget()).mode === 'manual', '처음은 수동')
    for (const limit of [null, '0', '-2', '1.0000002']) {
      await refused(
        () => query({ op: 'mode', mode: 'auto', limit, confirmed: true }),
        '무효 한도 거절 ' + String(limit)
      )
    }
    await refused(
      () => query({ op: 'mode', mode: 'unattended', limit: null, confirmed: false }),
      '명시 동의 누락 거절'
    )
    const open = async () => {
      if (!$('.spending')) await click('.topbar .mode')
      await until(() => $('.amounts'), '예산 표시')
    }
    const choose = async (k) => click('.mode-options button[data-mode=' + k + ']')
    const enter = async (k, limit) => {
      await open()
      await choose(k)
      await input('작품 크레딧 한도', limit)
      if (k === 'unattended') {
        assert($('dialog .dialog-footer button:last-child').disabled, '경고 확인 전 비활성')
        await click('.mode-consent input')
      }
      await click('dialog .dialog-footer button:last-child')
      await until(() => !$('.spending') || $('.spending .error'), '모드 변경')
      assert(!$('.spending .error'), '모드 적용 ' + k, $('.spending .error')?.textContent)
      await until(() => $('.topbar .mode')?.dataset.mode === k, '상단 모드 갱신')
      await dismiss()
      return budget()
    }
    const b = await enter('auto', '6')
    assert(b.mode === 'auto' && b.remaining === '6' && b.epoch, '6 크레딧 설정')
    const reserved = await verify('local_ledger', 'reserve')
    assert(reserved.reserved === '6' && reserved.remaining === '0', '원장 6 예약')
    await refused(() => verify('local_ledger', 'excess'), '잔여 초과 예약 차단')
    const actual = await verify('local_ledger', 'settle')
    assert(actual.reserved === '0' && actual.spent === '6', '원장 정산 6')
    const stopped = await budget()
    assert(stopped.stopped && stopped.remaining === '0', '정확한 한도 도달 정지')
    await open()
    await until(() => button('한도 상향 후 계속') && button('현재 최선본으로 중단'), '한도 두 분기')
    await until(() => $('.topbar .mode')?.textContent.includes('중단'), '창을 연 상태에서 중단 알림 수신')
    await snap('budget_exhausted')
    await press('한도 상향 후 계속')
    await until(() => $('.spending .error'), '한도 유지 거절')
    const up = await enter('auto', '9')
    await until(() => $('.topbar .mode span')?.textContent === '3', '한도 상향 후 잔여 3 표시')
    assert(
      !$('.spending') && !$('.topbar .mode').textContent.includes('중단'),
      '처리한 중단 창이 다시 열리지 않음'
    )
    assert(
      up.mode === 'auto' && up.remaining === '3' && !up.stopped && up.epoch !== b.epoch,
      '한도 상향과 기존 권한 무효'
    )
    await open()
    await press('중단하고 수동 전환')
    await until(() => !$('.spending'), '수동 복귀')
    assert((await budget()).mode === 'manual', '수동 전환 즉시 이전 권한 해제')
    await enter('unattended', '9')
    await send({ type: 'stop' })
    assert((await budget()).mode === 'manual', '중지시 해제')
    await enter('unattended', '9')
    const chat = await send({ type: 'chat_read', project })
    await send({ type: 'chat_save', project, rev: chat.rev, body: [] })
    assert((await budget()).mode === 'manual', '대화 전환 해제')
    const final = await enter('unattended', '9')
    assert(final.mode === 'unattended' && final.spent === '6', '종료 직전 무승인 활성')
    await snap('mode_before_quit')
    trace.ledger = { configured: 6, reserved: 6, spent: 6, cap: 9, remaining: 3, mode: final.mode }
  }
  async function disarmed() {
    const b = await budget()
    assert(
      b.mode === 'manual' && !b.epoch && b.spent === '6' && b.limit === '9',
      '별도 프로세스 수동 시작, 원장 보존'
    )
    await until(() => $('.topbar .mode')?.dataset.mode === 'manual', '재시작 뱃지')
    assert((await web('status')) === null, '브리지 재시작 해제')
    await click('.topbar .mode')
    await until(() => $('.amounts'), '예산 복원')
    await snap('mode_after_restart')
    trace.ledger = { spent: b.spent, cap: b.limit, remaining: b.remaining, mode: b.mode }
  }

  if(scenario.startsWith('s6'))return window.generationTest({scenario,trace,$,all,button,click,el,key,snap,size,wait,readyDoc,write,geometry,assert,until,rect,esc,verify,send,snapshot,project,query,take,load,press,input,go,dismiss,idle,refused,confirm,publish,budget})
  await { bridge, review, reviewrestart, modes, disarmed, orders, recheck }[scenario]()
}
