// Executed only by the opt-in, non-activating native app. No active user workspace.
window.timelineTest = async function ({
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
}) {
  await until(readyDoc, '검증용 대본 복원')
  const profile = $('.studio').dataset.workspace
  const send = (action) => window.__TAURI_INTERNALS__.invoke('studio', { request: { profile, action } })
  const snapshot = () => send({ type: 'snapshot' })
  const project = (await snapshot()).profile.prefs.project
  const query = (task) => send({ type: 'production', project, task })
  const load = () => query({ op: 'load' })
  const task = (op, kind, params = {}) => query({ op, request: { kind, ...params } })
  const cut = (kind, p) => task('timeline', kind, p)
  const schedule = (kind, p) => task('schedule', kind, p)
  const take = (kind, p) => task('take', kind, p)
  const row = (d) => d.doc?.value.blocks.flatMap((b) => b.scenes).find((s) => s.id === d.doc.value.current)
  const label = (text) => '[aria-label="' + text + '"]'
  const input = async (text, v, tag = 'input') => {
    const selector = tag + label(text)
    await write(selector, String(v))
    $(selector)?.blur()
    await wait(60)
  }
  const press = async (text, scope = '') => {
    await until(() => button(text, scope), text + ' 버튼')
    await click(button(text, scope))
  }
  const go = async (n) => {
    await click(all('.steps button')[n - 1])
    await el('.phase-' + n)
    if (n === 3) await until(() => $('.gl-host canvas') && $('.camera-readout'), '촬영실')
    if (n === 6) await el('.assembly .source-row')
    await wait(120)
  }
  const err = () =>
    [$('.toast-error'), $('.assembly-alert'), $('dialog .error'), $('.play-error')]
      .map((n) => n?.innerText)
      .filter(Boolean)
      .join(' ')
  const idle = async (limit = 100000) => {
    await until(() => !$('.production-bar .busy') && !$('.schedule fieldset:disabled'), '작업 종료', limit)
    await wait(140)
  }
  const dismiss = async () => {
    if ($('.toast button')) await click('.toast button')
  }
  const close = async () => {
    await click('dialog [aria-label="닫기"]')
    await until(() => !$('dialog[open]'), '창 닫기')
  }
  const save = async () => {
    if (!$('.save-production')?.disabled) await click('.save-production')
    await idle()
    assert(!!$('.save-production')?.disabled, '작품 저장', err())
    await dismiss()
  }
  const refuse = async (fn, what, pattern) => {
    let error = ''
    try {
      await fn()
    } catch (e) {
      error = String(e)
    }
    assert(error && (!pattern || pattern.test(error)), what, error.slice(0, 200))
  }
  const confirm = async () => {
    await click('#proceed')
    await idle()
  }
  const select = async (index) => {
    await click(label('블록과 씬'))
    await click(all('.scene-list > div > button')[index])
    await wait(100)
  }
  const panel = async (name) => {
    await press(name, '.assembly-dock > .p-tabs')
    await wait(100)
  }
  const frame = () => Number($(label('타임라인 프레임'))?.value)
  const seek = (n) => input('타임라인 프레임', n)
  const render = async (name) => {
    const start = performance.now()
    const btn = await el('[data-produce="' + name + '"]')
    btn.scrollIntoView({ block: 'center' })
    await click(btn)
    await idle()
    const result = await cut('latest')
    trace.timings ??= []
    trace.timings.push({ name, ms: Math.round(performance.now() - start), frames: result[name]?.frames })
    assert(result[name] && !err(), '출력 파일 ' + name, err() || result[name]?.file)
    await dismiss()
    return result[name]
  }
  const readyVideo = async () => {
    await until(() => $('.program video')?.readyState >= 2 || $('.play-error'), '로컬 MP4 준비', 18000)
    const v = $('.program video')
    assert(
      v && v.videoWidth > 0 && v.muted,
      '무음 재생 준비',
      err() || [v?.videoWidth, v?.videoHeight, v?.duration]
    )
    return v
  }
  const lines = ['안녕하세요.', '오늘은 날씨가 좋습니다.', '내일 다시 만나요.']
  const names = ['인사 & 손짓.mp4', '오늘 날씨.mp4', '다음 약속.mp4']
  const lengths = [60, 72, 60]
  const sceneNames = ['아침 인사', '오늘의 날씨', '다음 약속']
  const tabName = () => $('[aria-current="step"]')?.textContent
  const chat = async (text) => {
    await write('.chat textarea', text)
    await click(label('전송 확인'))
    await wait(150)
  }
  async function editprep() {
    await size(1440, 900)
    await go(2)
    const start = await load()
    for (const name of ['동선 확인', '색상 기준', '세트 정면']) {
      if (row(start)?.refs.some((r) => r.name === name && r.approved)) continue
      if (!$('.source-choice')) await press('참조 추가')
      const find = () => all('.source-choice').find((e) => e.title.endsWith(name + '.png'))
      await until(find, '시험 시트 ' + name)
      await click(find())
      await idle()
      await press('원본 승인')
      await idle()
      assert(!!button('승인 취소'), '시트 승인 ' + name, err())
      await dismiss()
    }
    if (!start.doc || !start.versions.length) {
      if ($('.tray-items button[title]')?.title.startsWith('동선 확인')) {
        await click(all('.tray-items button[title]')[2])
        await click(label('참조 앞으로'))
      }
      await save()
    }
    await go(3)
    trace.sources = []
    for (let i = 0; i < 3; i++) {
      let d = await load()
      if (d.doc.value.blocks[0].scenes.length <= i) {
        await click(label('블록과 씬'))
        await press('씬 추가', '.scene-list')
      } else await select(i)
      const desired = i === 0 ? 2 : 1
      d = await load()
      const id = d.doc.value.blocks[0].scenes[i]?.id
      if (!id || d.versions.filter((v) => v.scene === id).length < desired) {
        await click(label('블록과 씬'))
        await write('.scene-list label:nth-child(2) input', sceneNames[i])
        await close()
        await input('화면 비율', '9:16', 'select')
        await press('컷', '.panel-select')
        await input('프레임 수', lengths[i])
        await input('대사', lines[i], 'textarea')
        await press('배우', '.panel-select')
        await input('배우 색상', ['#d8964c', '#50b695', '#9381db'][i])
        await press('카메라', '.panel-select')
        await click(label([35, 24, 50][i] + 'mm 렌즈'))
        await press(['전진', '횡이동', '전진'][i], '.p-presets')
        await wait(240)
        await press('프리비즈 출력')
        await idle()
        const draft = await load()
        const rendered = draft.output.find((s) => s.scene === draft.doc.value.current)
        assert(
          rendered?.frames === lengths[i] && rendered.width === 432 && rendered.height === 768,
          '세로 촬영 ' + (i + 1),
          err() || rendered
        )
        await dismiss()
        await go(4)
        if (!$('.p-prompt-top')) await press('블록', '.production-bar')
        await input('모델 이름', i === 0 ? 'Kling 4.5' : '로컬 촬영 ' + (i + 1))
        await click(all('.p-fields nav button').at(-1))
        await click(all('.p-prompt-top button').find((b) => b.textContent.includes('대사와 발음')))
        assert($(label('화면 대사')).value === lines[i], '연출에서 대사만 분리 ' + (i + 1))
        if (i === 1) {
          await input('읽는 법', '오늘은 날씨가 좋습니다.')
          await press('발음 제안 적용')
          assert($(label('읽는 법')).value.includes('조씀니다'), '발음 제안')
          await input('읽는 법', '오늘은 날씨가 좋습니다.')
          await click('.speech-form input[type=checkbox]')
          await snap('speech_editor')
        }
        await press('대사 적용')
        const count = draft.versions.filter((v) => v.scene === draft.doc.value.current).length
        for (let n = count + 1; n <= desired; n++) {
          if (n === 2) {
            await press('블록', '.production-bar')
            await click(all('.p-fields nav button').at(-1))
            await input('소리와 대사 블록', '문 앞에서 인사한다. “안녕하세요.”', 'textarea')
          }
          await press('저장하고 검사')
          await idle()
          const name = 'v0' + n + ' 발행'
          assert(
            button(name) && !button(name).disabled,
            '발행 전 검사 ' + i + '/' + n,
            err() || ($('.inspector')?.innerText ?? '').slice(-280)
          )
          await input('달라진 점 한 줄', n === 1 ? '대사와 참조 연결' : '설명을 보충하고 대사는 그대로 유지')
          await press(name)
          if ($('#proceed')) await confirm()
          await idle()
          assert(all('.version-pane nav button').length === n, '원문 발행 ' + i + '/' + n, err())
          await dismiss()
        }
        await go(3)
      }
      d = await load()
      const scene = d.doc.value.blocks[0].scenes[i]
      const v = d.versions.find((v) => v.scene === scene.id)
      assert(
        v.preview?.frames === lengths[i] &&
          v.speech.script === lines[i] &&
          v.refs.length === 3 &&
          v.refs.every((r) => r.approved),
        '판본과 촬영본 대사 연결 ' + (i + 1)
      )
      trace.sources.push(v.preview)
    }
    assert(new Set(trace.sources.map((r) => r.digest)).size === 3, '서로 다른 영상 3개')
    await select(0)
    await save()
    await go(6)
    assert(
      !$('.clip-column') && $('.assembly .empty') && !(await cut('catalog')).list.length,
      '잠금 전 영상 제외'
    )
    await snap('empty_timeline')
  }
  async function editlock() {
    await size(1440, 900)
    await go(5)
    for (let i = 0; i < 3; i++) {
      await select(i)
      const d = await load()
      const v = d.versions.find((v) => v.scene === d.doc.value.blocks[0].scenes[i].id)
      if (!v.results.length) {
        await press('파일 등록')
        await el('dialog select')
        await until(
          () => Array.from(all('dialog select')[1].options).some((o) => o.value === names[i]),
          '등록 후보'
        )
        const item = all('dialog select')[1]
        assert(
          all('dialog select')[0].value === v.id &&
            Array.from(item.options).some((o) => o.value === names[i]),
          '발행판 및 파일 지정 ' + (i + 1)
        )
        item.value = names[i]
        item.dispatchEvent(new Event('change', { bubbles: true }))
        await wait(90)
        await press('이 판에 등록', 'dialog')
        await until(() => !$('dialog[open]') || $('dialog .error'), '영상 등록', 35000)
        assert(!$('dialog .error'), '영상 등록 성공 ' + (i + 1), err())
      }
      await until(
        () =>
          all('.compare-source').length === 2 &&
          all('.compare-source').every((im) => im.complete && im.naturalWidth > 0),
        '검수 프리비즈와 원본',
        35000
      )
      const t = (await load()).versions.find((p) => p.id === v.id).results[0]
      const meta = await take('inspect', { id: t.id })
      assert(meta.left === lengths[i] && meta.right === lengths[i], '두 영상의 실제 길이 일치 ' + (i + 1), [
        meta.left,
        meta.right,
      ])
      if (!t.locked) {
        assert(!(await cut('catalog')).list.some((x) => x.id === t.id), '잠그지 않은 테이크 제외 ' + (i + 1))
        if (t.status !== 'passed') {
          for (const r of all('.score-row')) await click(r.querySelectorAll('button')[3])
          await input('판정 의견', '편집 실측용 시험 판정 ' + (i + 1), 'textarea')
          await press('채택', '.review-verdict')
          await press('판정 저장')
          await idle()
          await dismiss()
        }
        await click('.take-lock')
        await confirm()
        await dismiss()
      }
      assert(
        (await cut('catalog')).list.some((s) => s.id === t.id && s.speech.script === lines[i]),
        '잠금과 편집 후보 연결 ' + (i + 1),
        err()
      )
    }
    const c = await cut('catalog')
    assert(
      c.list.length === 3 &&
        c.list.map((s) => s.first).join(',') === '12,0,0' &&
        new Set(c.list.map((s) => s.scene)).size === 3,
      '3개 씬 중 Kling 4.5만 앞 12프레임 제외'
    )
    trace.list = c.list
    await key('Comma', ',')
    await press('런타임 및 애드온', '.settings')
    await el('[data-addon="whisper"]')
    const pick = button('인식 모델 선택')
    pick.scrollIntoView({ block: 'center' })
    await click(pick)
    await until(
      () => $('.settings').innerText.includes('ggml-small.bin') || $('.settings .error'),
      '로컬 모델 연결'
    )
    const voice = (await cut('catalog')).voice
    assert(voice.installed && voice.model === 'ggml-small.bin', '로컬 인식 도구와 모델', voice)
    await snap('recognizer')
    await close()
    await save()
  }
  const count = () => Number($('.assembly').dataset.frames)
  const clip = async (i) => {
    await click(all('.video-track')[i])
    await wait(80)
  }
  const shifted = async (code, key, metaKey = false) => {
    const e = new KeyboardEvent('keydown', {
      code,
      key,
      shiftKey: true,
      metaKey,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(e)
    await wait(80)
    return e.defaultPrevented
  }
  const current = () => $(label('선택한 테이크 교체')).value
  const words = [
    ['Hello.', 'こんにちは。'],
    ['The weather is nice today.', '今日はいい天気です。'],
    ['See you tomorrow.', 'また明日。'],
  ]
  async function editmovie() {
    await size(1440, 900)
    await key('Digit6', '6')
    await el('.assembly .source-row')
    await until(() => button('씬 순서로 조립') && !button('씬 순서로 조립').disabled, '조립 준비')
    await press('씬 순서로 조립')
    if ($('#proceed')) await confirm()
    await el('.clip-column')
    const c = (await cut('catalog')).list
    assert(
      count() === 180 && all('.video-track').length === 3 && current() === c[0].id,
      '세 씬 60+72+60-12프레임',
      count()
    )
    assert($(label('시작')).value === '12' && $('.cut-reference'), '첫 구간 중복 차감 없음')
    await input('시작', 0)
    assert($(label('시작')).value === '12', '앞 12프레임 저장 전 하한')
    await click(label('컷 뒤로'))
    assert(frame() === 72 && current() === c[0].id, '자리 바꾸기와 선택 유지', frame())
    await click(label('컷 앞으로'))
    await click(label('컷 복제'))
    assert(frame() === 48 && count() === 228 && current() === c[0].id, '복제 후 위치 검증')
    await click(label('타임라인에서 제거'))
    assert(current() === c[1].id && count() === 180, '복제한 컷 제거')
    await key('KeyZ', 'z')
    assert(count() === 228, '실행 취소')
    await shifted('KeyZ', 'z', true)
    assert(count() === 180, '다시 실행')
    await click(label('처음으로'))
    for (let i = 0; i < 10; i++) await shifted('ArrowRight', 'ArrowRight')
    assert(frame() === 24, '0.1초 이동 10회', frame())
    await key('ArrowLeft', 'ArrowLeft', false)
    assert(frame() === 23, '한 프레임 이동')
    await seek(47)
    assert(current() === c[0].id, '첫 컷 마지막 프레임')
    await key('ArrowRight', 'ArrowRight', false)
    assert(current() === c[1].id && frame() === 48, '씬 전환 경계')
    await click(label('트랙 확대'))
    await click(label('트랙 축소'))
    await clip(0)
    await save()
    await key('KeyJ', 'j')
    await chat('/트림 1 12 56')
    await el('#proceed')
    assert(count() === 180, '지시 확인 전 편집 보존')
    await confirm()
    await until(() => count() === 176, '지시 반영')
    await key('KeyJ', 'j')
    await wait(250)
    await dismiss()
    await clip(2)
    await input('끝', 48)
    assert(count() === 164, '시작 포함 끝 제외 트림', count())
    const sound = () =>
      all('select[aria-label="추가 음향"] option').find(
        (o) => o.value && !o.disabled && o.textContent.includes('다음 인사')
      )
    await until(sound, '에셋 인덱스에서 추가 음성 확인', 20000)
    await input('추가 음향', sound().value, 'select')
    for (let i = 0; i < 3; i++) {
      await clip(i)
      await panel('자막')
      assert($(label('한국어 자막')).value === lines[i], '한국어 자막 원문 매칭 ' + (i + 1))
      await input('영어 자막', words[i][0], 'textarea')
      await input('일본어 자막', words[i][1], 'textarea')
    }
    await clip(1)
    await save()
    const saved = (await load()).doc.value.timeline
    assert(
      saved.aspect === '9:16' &&
        saved.burn &&
        saved.clips[2].sound?.hash.length >= 40 &&
        saved.clips.every((v, i) => v.captions.join() === [lines[i], ...words[i]].join()),
      '세 언어 자막과 음성 단일원본 참조',
      saved.clips[2].sound
    )
    geometry('자막 편집 1440', 240, 880, 320)
    await until(() => $('.big-picture img')?.naturalWidth > 0, '원본 프레임')
    await snap('subtitles_1440')
    await size(1280, 800)
    geometry('편집 1280', 48, 912, 320)
    await panel('편집')
    await snap('edit_1280')
    await size(1440, 900)
    const bounds = $('.output-frame').getBoundingClientRect()
    const guide = $('.safe-guide').getBoundingClientRect()
    const ratio = (guide.y - bounds.y) / bounds.height
    assert(
      Math.abs(bounds.width / bounds.height - 9 / 16) < 0.005 && Math.abs(ratio - 1500 / 1920) < 0.01,
      '모니터 화면비와 안전선',
      [bounds.width, bounds.height, ratio]
    )
    await panel('출력')
    trace.unpatched = await render('exchange')
    trace.original = await render('final')
    await readyVideo()
    trace.wrong = await render('verify')
    assert(
      !trace.wrong.matched &&
        trace.wrong.transcript &&
        trace.wrong.expected &&
        trace.wrong.heard &&
        !(await cut('latest')).listen,
      '잘못 읽은 최종본 거부',
      trace.wrong
    )
    const compare = all('.assembly-dock p').find((p) => p.textContent.includes('실제 전사'))
    compare?.scrollIntoView({ block: 'center' })
    await snap('mismatch')
  }
  function measureBoard(label, expected) {
    const plane = $('.board-plane')
    const R = plane.getBoundingClientRect(),
      k = R.width / parseFloat(plane.style.width)
    const rows = []
    const nodes = all('.board-node').map((el) => {
      const id = el.dataset.node,
        [scene, s, ref] = id.split(':')
      const step = +s
      if (!rows.includes(scene)) rows.push(scene)
      const r = el.getBoundingClientRect()
      return {
        id,
        scene,
        step,
        ref: ref || null,
        row: rows.indexOf(scene),
        column: Math.max(1, step - 1),
        x: Math.round((r.x - R.x) / k),
        y: Math.round((r.y - R.y) / k),
        width: Math.round(r.width / k),
        height: Math.round(r.height / k),
      }
    })
    const edges = all('.board-link').map((e) => [e.dataset.from, e.dataset.to])
    const board = {
      width: parseFloat(plane.style.width),
      height: parseFloat(plane.style.height),
      nodes,
      edges,
    }
    let overlap = 0,
      reverse = 0,
      orphan = 0,
      align = 0,
      minX = Infinity,
      minY = Infinity
    nodes.forEach((a, i) => {
      for (const b of nodes.slice(0, i)) {
        const x = Math.max(a.x - b.x - b.width, b.x - a.x - a.width)
        const y = Math.max(a.y - b.y - b.height, b.y - a.y - a.height)
        if (x < 0 && y < 0) overlap++
        if (a.column !== b.column) minX = Math.min(minX, x)
        else {
          if (a.x !== b.x) align++
          minY = Math.min(minY, y)
        }
      }
      if (!edges.some((e) => e.includes(a.id))) orphan++
    })
    for (const [from, to] of edges) {
      const a = nodes.find((n) => n.id === from),
        b = nodes.find((n) => n.id === to)
      if (!a || !b || a.x >= b.x || a.scene !== b.scene || b.step !== Math.max(3, a.step + 1)) reverse++
    }
    for (const scene of rows) {
      const row = nodes.filter((n) => n.scene === scene)
      if (new Set(row.map((n) => n.step)).size !== 6 || new Set(row.map((n) => n.column)).size !== 5) align++
      const stack = row.filter((n) => n.step < 3).sort((a, b) => a.y - b.y)
      if (stack[0].step !== 1 || stack.at(-1).step !== 2) align++
      const middle = (stack[0].y + stack.at(-1).y + stack.at(-1).height) / 2
      if (row.some((n) => n.step >= 3 && n.y + n.height / 2 !== middle)) align++
    }
    const measures = {
      nodes: nodes.length,
      edges: edges.length,
      rows: rows.length,
      overlap,
      reverse,
      orphan,
      align,
      minX,
      minY,
      scale: k,
    }
    ;(trace.layout ??= []).push({ label, measures, board })
    assert(
      rows.length === expected && overlap + reverse + orphan + align === 0 && minX >= 48 && minY >= 24,
      label,
      measures
    )
    return board
  }

  const movieCheck = async (mode) => {
    const v = await readyVideo()
    assert(
      v.currentSrc.includes('/' + mode + '/') && Math.abs(v.duration - 164 / 24) < 0.05,
      mode + ' 스트림과 길이',
      [v.videoWidth, v.videoHeight, v.duration]
    )
    await click(label('처음으로'))
    const seen = []
    ;(trace.native ??= {})[mode] = seen
    for (const name of ['playing', 'timeupdate', 'pause', 'ended', 'error'])
      v.addEventListener(name, () => seen.push([name, v.currentTime, frame()]))
    await click(label('영상 재생'))
    await until(
      () => v.currentTime > 0.45 && $(label('일시정지')) && frame() > 5,
      mode + ' 타임코드 재생',
      8500
    )
    await click(label('일시정지'))
    await wait(110)
    assert(v.paused && v.muted && Math.abs(v.currentTime - frame() / 24) < 0.16, mode + ' 정지와 무음', [
      v.currentTime,
      frame(),
    ])
    const times = []
    for (const n of [0, 43, 44, 115, 116, 163]) {
      await seek(n)
      await until(
        () => !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - n / 24) < 0.04,
        mode + ' 프레임 탐색 ' + n
      )
      await until(() => $('.paused-frame')?.naturalWidth > 0, mode + ' 정지 프레임 ' + n, 8000)
      times.push([n, v.currentTime])
    }
    assert(v.muted && frame() === 163, mode + ' 두 경계와 양끝 탐색', times)
  }
  async function editcheck() {
    await size(1440, 900)
    await go(6)
    await el('.video-track')
    const before = await cut('latest')
    assert(count() === 164, '편집 저장 후 재실행')
    if (!(await load()).doc.value.timeline.clips[1].patches.length) {
      assert(before.final && before.verify && !before.verify.matched && !before.listen, '틀린 전사 복원')
      await clip(1)
      await panel('대사')
      await press('교체 구간 추가')
      await input('바꿀 말', '날씨가 좋습니다.')
      await input('읽을 말', '날씨가 좋습니다.')
      await input('교체 시작', 20)
      await input('교체 끝', 68)
      button('구간 적용').scrollIntoView({ block: 'center' })
      await snap('patch')
      await press('구간 적용')
      await until(() => !$(label('바꿀 말')), '교체안 적용')
      await save()
      const prev = await cut('latest')
      assert(!prev.verify && !prev.final && !prev.listen, '편집 뒤 이전 결과 배제')
    }
    trace.timeline = (await load()).doc.value.timeline
    const p = trace.timeline.clips[1].patches
    assert(p.length === 1 && p[0].start === 20 && p[0].end === 68, '48프레임 발음 교체 기록')
    await panel('편집')
    await render('preview')
    await movieCheck('preview')
    await seek(57)
    await until(() => $('.paused-frame')?.naturalWidth > 0, '가편집 정지 화면')
    await snap('preview_1440')
    await panel('출력')
    await render('final')
    await movieCheck('final')
    await seek(34)
    await size(1280, 800)
    await snap('final_1280')
    await size(1440, 900)
    await render('exchange')
    trace.compared = await render('verify')
    const compare = all('.assembly-dock p').find((p) => p.textContent.includes('실제 전사'))
    compare?.scrollIntoView({ block: 'center' })
    await snap('comparison')
    await render('evidence')
    trace.delivery = await cut('latest')
    assert(!trace.delivery.listen, '자동 대조와 사람의 청취 분리')
    await snap('evidence')
    await go(4)
    if (!$('.board-plane')) await press('캔버스', '.production-bar')
    await el('.board-plane')
    measureBoard('편집 완료 5열 6단계', 3)
    await until(
      () =>
        all('.bn-5 img,.bn-6 img').length === 6 &&
        all('.bn-5 img,.bn-6 img').every((im) => im.naturalWidth > 0),
      '완성 영상 정지 프레임',
      25000
    )
    await snap('board_with_movies')
    const images = all('.bn-5 img[alt="가편집 영상"],.bn-6 img[alt="회차 최종 영상"]')
    assert(
      new Set(all('.bn-5 img').map((i) => i.src)).size === 3 &&
        new Set(all('.bn-6 img').map((i) => i.src)).size === 3 &&
        images.length === 6 &&
        images.every((img) => img.naturalWidth > 0),
      '캔버스에서 실제 가편집과 완성 영상 연결',
      images.length
    )
    assert(
      trace.compared.matched && trace.compared.characters > 0,
      '교체 후 최종 MP4 전사 일치',
      trace.compared
    )
  }
  const agenda = () => schedule('list')
  const openAgenda = async () => {
    await click('.phase-6 .scene-picker')
    await el('.schedule form')
  }
  const chooseTab = async (name) => {
    await press(name, '.schedule')
    await el(name === '백업' ? '.backups' : '.schedule form')
  }
  const agendaAction = async (name) => {
    await press(name, '.schedule')
    await idle()
    assert(
      !$('.schedule .error') && !$('.schedule .p-warn'),
      name + ' 완료',
      $('.schedule .error')?.innerText || $('.schedule .p-warn')?.innerText
    )
    return await agenda()
  }
  const updateTime = async (value) => {
    await write('.schedule input[type="datetime-local"]', value)
    $('.schedule input[type="datetime-local"]').blur()
  }
  const rest = async (id) => {
    const btn = await el('[data-backup="' + id + '"]')
    btn.scrollIntoView({ block: 'center' })
    await click(btn)
    await el('.restore-ask')
    await click('.restore-ask .primary')
    await idle()
    await until(() => !$('.restore-ask') || $('.schedule .error'), '복원 종료')
    assert(!$('.schedule .error'), '복원 성공', $('.schedule .error')?.textContent)
    return await agenda()
  }
  async function editschedule() {
    await size(1440, 900)
    await go(6)
    const clean = await agenda()
    const movie = (await cut('latest')).final
    assert(!clean.folder && !clean.backups.length && !clean.events.length, '기본 자동 백업 꺼짐')
    await openAgenda()
    await click(label('이전 달'))
    await click(label('다음 달'))
    await write('.schedule form label:nth-of-type(1) input', '파도 우체국 첫 공개')
    await write('.schedule form label:nth-of-type(2) input', '작품 채널')
    await updateTime('2031-02-02T10:30')
    await write('.schedule form textarea', '연출본과 자막 확인')
    const first = await agendaAction('일정 저장')
    const item = first.events[0]
    assert(
      first.events.length === 1 &&
        item.title === '파도 우체국 첫 공개' &&
        item.channel === '작품 채널' &&
        item.date === new Date(2031, 1, 2, 10, 30).getTime() &&
        item.status === 'scheduled' &&
        !first.backups.length,
      '현지 예약과 백업 미생성'
    )
    await refuse(() => schedule('upsert', { stamp: clean.stamp, event: item }), '이전 일정 덮어쓰기 거부')
    await refuse(
      () =>
        schedule('upsert', {
          stamp: first.stamp,
          event: { ...item, id: '29f9cab1-f94a-4438-bf88-8b955136d55f' },
        }),
      '다른 일정 ID 거부'
    )
    await snap('calendar')
    await close()
    await click('.sidebar-tabs ' + label('캘린더'))
    await until(() => $('.panel-scroll .hit strong')?.innerText === item.title, '다가오는 일정')
    await click('.panel-scroll .hit')
    await until(() => $('.schedule form textarea')?.value === item.notes, '기존 일정 선택')
    await updateTime('2031-02-02T19:20')
    const changed = await agendaAction('일정 저장')
    assert(
      changed.events.length === 1 &&
        changed.events[0].id === item.id &&
        changed.events[0].date === new Date(2031, 1, 2, 19, 20).getTime(),
      '예약 시간 수정'
    )
    await chooseTab('백업')
    const on = await agendaAction('백업 폴더 선택')
    assert(on.backups.length === 1 && on.folder && on.backups[0].bytes > 0, '사용자가 지정한 폴더에 첫 백업')
    const orig = on.backups[0]
    await chooseTab('캘린더')
    await write('.schedule form select', 'published')
    const published = await agendaAction('일정 저장')
    assert(
      published.events[0].status === 'published' &&
        published.backups.length === 2 &&
        !(await snapshot()).calendar.some((c) => c.id === item.id),
      '게시 완료 기록과 예정 목록 분리'
    )
    await write('.schedule form select', 'cancelled')
    const cancel = await agendaAction('일정 저장')
    assert(
      cancel.events[0].status === 'cancelled' &&
        cancel.backups.length === 3 &&
        !(await snapshot()).calendar.some((c) => c.id === item.id),
      '예약 취소와 변경 시 백업'
    )
    await close()
    await clip(0)
    await panel('편집')
    await input('끝', 50)
    await save()
    const edits = await agenda()
    assert(
      edits.backups.length === 4 && count() === 158 && !(await cut('latest')).final,
      '편집 저장 자동 백업과 이전 최종판 분리'
    )
    await openAgenda()
    await chooseTab('백업')
    const manual = await agendaAction('지금 백업')
    assert(manual.backups.length === 5 && manual.backups[0].id.includes('_manual_'), '수동 백업')
    const request = { id: orig.id, rev: manual.rev, stamp: manual.stamp, approved: true }
    for (const [params, name] of [
      [{ approved: false }, '확인 전'],
      [{ rev: manual.rev - 1 }, '오래된 편집판'],
      [{ stamp: on.stamp }, '오래된 일정'],
      [{ id: '../' + orig.id }, '프로필 밖 파일'],
    ]) {
      await refuse(() => schedule('restore', { ...request, ...params }), name + ' 복원 거부')
    }
    await click('[data-backup="' + orig.id + '"]')
    await snap('before_restore')
    await press('취소', '.restore-ask')
    assert((await agenda()).backups.length === 5, '복원 취소 보존')
    const recovered = await rest(orig.id)
    const before = recovered.backups.find((b) => b.before)
    assert(
      before &&
        recovered.stamp === on.stamp &&
        recovered.rev > manual.rev &&
        recovered.events[0].status === 'scheduled' &&
        (await cut('latest')).final?.hash === movie.hash,
      '일정과 이전 164프레임 편집판 복구'
    )
    await snap('restore')
    await until(
      () => !$('.save-production:not(:disabled)') && $('.assembly') && count() === 164,
      '복원 화면 갱신'
    )
    const returned = await rest(before.id)
    assert(
      returned.stamp === manual.stamp &&
        returned.events[0].status === 'cancelled' &&
        !(await cut('latest')).final,
      '직전 158프레임 편집판으로 되돌리기'
    )
    await until(() => $('.assembly') && count() === 158, '되돌린 화면 갱신')
    const resolved = await rest(orig.id)
    await until(() => $('.assembly') && count() === 164, '완성본 복구')
    assert(
      resolved.backups.filter((b) => b.before).length === 3 && resolved.stamp === on.stamp,
      '세 번 모두 직전 상태를 저장'
    )
    await close()
    assert(
      (await cut('catalog')).list.length === 3 && (await load()).versions.length === 4,
      '복원 후 잠금과 판본 보존'
    )
    trace.agenda = { id: item.id, backups: resolved.backups, stamp: resolved.stamp, rev: resolved.rev }
  }
  const matchingBoard = async () => {
    await go(4)
    if (!$('.board-plane')) await press('캔버스', '.production-bar')
    await el('.board-plane')
    await wait(300)
    const board = measureBoard('저장된 그래프와 완성본', 3)
    await go(6)
    return board
  }
  async function editrestart() {
    await size(1280, 800)
    await go(6)
    const { doc: d, versions } = await load()
    const latest = await cut('latest')
    const t = d.value.timeline
    assert(
      count() === 164 &&
        t.clips[0].start === 12 &&
        t.clips[1].patches[0].end === 68 &&
        t.clips[2].sound.rel.endsWith('인사.wav'),
      '앱 재실행 후 3컷 편집 복원'
    )
    assert(
      versions.length === 4 &&
        versions.flatMap((x) => x.results).every((v) => v.locked && v.status === 'passed'),
      '모든 발행과 잠금 유지'
    )
    assert(
      latest.final &&
        latest.preview &&
        latest.verify?.matched &&
        latest.verify.movie === latest.final.hash &&
        latest.exchange &&
        latest.evidence &&
        !latest.listen,
      '편집판과 일치한 출력 5종 복원'
    )
    const v = await readyVideo()
    await seek(154)
    await until(() => $('.paused-frame')?.naturalWidth > 0, '최종 정지 프레임')
    assert(v.muted && frame() === 154, '재실행 후 소리 꺼짐')
    await panel('출력')
    await press('직접 청취 확인')
    await press('취소', 'dialog')
    assert(!(await cut('latest')).listen, '청취 확인 취소 시 기록 없음')
    await openAgenda()
    await chooseTab('백업')
    const a = await agenda()
    assert(
      a.folder &&
        a.events.length === 1 &&
        a.events[0].status === 'scheduled' &&
        a.backups.length >= 11 &&
        !a.error,
      '일정과 백업 이력 복원'
    )
    await snap('backup_1280')
    await close()
    trace.records = a.backups.length
    const board = await matchingBoard()
    const bad = async (label, alter, pattern) => {
      const body = structuredClone(d.value)
      alter(body.timeline.clips, body.timeline)
      await refuse(() => query({ op: 'save', rev: d.rev, body, board }), label, pattern)
    }
    await refuse(
      () => query({ op: 'save', rev: d.rev - 1, body: d.value, board }),
      '이전 판에서 저장 거부',
      /변경|바뀌|새로|다시|충돌/
    )
    await bad('첫 12프레임 복구 방지', (a) => (a[0].start = 11), /12프레임/)
    await bad('원본 끝 초과 거부', (a) => (a[1].end = 73))
    await bad('음성 구간 중복 거부', (a) => a[1].patches.push(a[1].patches[0]))
    await bad('영역 밖 교체 거부', (a) => (a[1].end = 65))
    await bad('비어 있는 교체 발음 거부', (a) => (a[1].patches[0].reading = ''))
    await bad('대본에 없는 문구 거부', (a) => (a[1].patches[0].word = '없는 말'))
    await bad('음성 지시문 거부', (a) => (a[1].patches[0].reading = '[[slnc 1]]'))
    await bad('음향의 상대 경로 이탈 거부', (a) => (a[2].sound.rel = '../다른.wav'))
    await bad('음향에 다른 파일 연결 거부', (a) => (a[2].sound.hash = '0'.repeat(64)))
    await bad('과도한 음량 거부', (a) => (a[2].level = 151))
    await bad('알 수 없는 테이크 거부', (a) => (a[1].take = crypto.randomUUID()))
    await bad('자막에 타임코드 삽입 방지', (a) => (a[0].captions[0] += ' --> '))
    await bad('출력 인자 추가 거부', (a, b) => (b.flags = 'unsafe'))
    const options = { rev: d.rev, action: 'preview', approved: true }
    await refuse(() => cut('produce', { ...options, rev: d.rev - 1 }), '다른 버전 덮어쓰기 차단')
    await refuse(() => cut('produce', { ...options, approved: false }), '승인 없이 내보내기 거부')
    await refuse(
      () => cut('produce', { ...options, action: 'verify', hash: '0'.repeat(64) }),
      '다른 출력의 전사 거부'
    )
    await refuse(
      () => cut('listen', { rev: d.rev, hash: latest.final.hash, approved: false }),
      '승인 없이 직접 청취 기록 거부'
    )
    await refuse(
      () => cut('still', { key: 'final', hash: '0'.repeat(64), index: 22, small: true }),
      '다른 출력 프레임 거부'
    )
    await refuse(
      () => cut('still', { key: 'final', hash: latest.final.hash, index: 164, small: false }),
      '끝 프레임 초과 거부'
    )
    assert(
      (await load()).doc.rev === d.rev && JSON.stringify(latest) === JSON.stringify(await cut('latest')),
      '거절된 시도에서 변경 0건'
    )
    await openAgenda()
    await chooseTab('백업')
    await agendaAction('자동 백업 끄기')
    assert(!(await agenda()).folder, '자동 백업 끄기')
    await agendaAction('백업 폴더 선택')
    const restored = await agenda()
    assert(
      restored.backups.length === a.backups.length &&
        restored.backups.every((r, i) => r.hash === a.backups[i].hash),
      '기존 파일 보존, 같은 데이터 중복 저장 없음'
    )
    await close()
    trace.delivery = latest
    await panel('편집')
    await seek(43)
    await input('끝', 45)
    assert(
      count() === 153 && frame() === 32 && current() === t.clips[0].take,
      '끝 트림 후 원래 컷 마지막 프레임 유지'
    )
    await input('시작', 15)
    assert(
      count() === 150 && frame() === 29 && current() === t.clips[0].take,
      '앞 트림 후 같은 원본 프레임 유지'
    )
    await key('KeyZ', 'z')
    await key('KeyZ', 'z')
    assert(count() === 164 && (await load()).doc.rev === d.rev, '두 차례 실행 취소 후 저장판 보존')
  }
  async function editguards() {
    await go(6)
    const a = await agenda()
    const manual = a.backups.find((s) => s.id.includes('_manual_'))
    assert(!!manual, '검증 전용 사본 찾기')
    await refuse(
      () => schedule('restore', { id: manual.id, rev: a.rev, stamp: a.stamp, approved: true }),
      '변조된 백업 복원 차단',
      /손상/
    )
    const args = { action: 'preview', rev: a.rev, approved: true }
    await refuse(
      () => cut('produce', args),
      '변조된 테이크에서 재출력 차단',
      /변경|검수|잠금|다릅니다|바뀌|확인/
    )
    const delivery = await cut('latest')
    assert(
      !delivery.final && !delivery.verify && !delivery.listen && !delivery.evidence,
      '손상된 최종본과 판정 표시 제외'
    )
    const c = await cut('catalog')
    assert(c.invalid === 1 && c.list.length === 2, '원본이 변한 테이크 조립 후보 제외')
    assert((await agenda()).rev === a.rev && (await agenda()).stamp === a.stamp, '복원 거절 뒤 상태 보존')
  }
  async function editextra() {
    await size(1440, 900)
    const board = await matchingBoard()
    const initial = await load()
    const original = initial.doc.value
    const catalog = (await cut('catalog')).list
    const input = (await cut('sounds', { query: '다음 인사' }))[0]
    const recording = { rel: input.rel, hash: input.hash }
    const fragment = (i, start, end) => ({
      start,
      end,
      take: catalog[i].id,
      volume: 0,
      level: 100,
      sound: null,
      script: lines[i],
      captions: ['', '', ''],
      patches: [],
    })
    let rev = initial.doc.rev
    const writeDoc = async (body) => {
      rev = await query({ op: 'save', rev, body, board })
    }
    const produce = (action, hash) => cut('produce', { rev, action, approved: true, hash })
    const first = fragment(0, 12, 13)
    const last = fragment(1, 71, 72)
    const middle = fragment(2, 0, 48)
    try {
      await writeDoc({
        ...original,
        timeline: { clips: [fragment(2, 0, 24)], aspect: '1:1', burn: false, size: 480 },
      })
      trace.quiet = (await produce('final')).final
      assert(
        trace.quiet.frames === 24 &&
          trace.quiet.captions.length === 0 &&
          trace.quiet.width === 480 &&
          trace.quiet.height === 480 &&
          trace.quiet.maxSilence === 1,
        '무음과 빈 자막, 정방형 24프레임'
      )
      await refuse(() => produce('verify', trace.quiet.hash), '무음 영상 대조 거부', /무음/)
      assert(!(await cut('latest')).verify, '무음의 일치 기록 없음')
      const patch = { start: 0, end: 6, word: lines[2], reading: '', sound: recording }
      middle.patches.push(patch)
      const variant = { clips: [first, middle, last], aspect: '16:9', burn: false, size: 480 }
      await writeDoc({ ...original, timeline: variant })
      await refuse(() => produce('preview'), '교체 구간보다 긴 녹음 거부', /구간보다/)
      assert(!(await cut('latest')).preview, '실패 후 출력 없음')
      patch.end = 48
      middle.captions[2] = 'また明日。'
      await writeDoc({ ...original, timeline: variant })
      const job = produce('final').then(
        () => '',
        (e) => String(e)
      )
      await wait(100)
      await refuse(() => produce('preview'), '동시 출력 거부', /이미 출력/)
      await cut('stop')
      const reason = await job
      assert(/중지|중단/.test(reason) && !(await cut('latest')).final, '중단 후 최종본 미발행', reason)
      trace.wide = (await produce('final')).final
      trace.mix = (await produce('exchange')).exchange
      assert(
        trace.wide.frames === 50 &&
          trace.wide.width === 854 &&
          trace.wide.height === 480 &&
          !trace.wide.burn &&
          trace.wide.captions.join() === '자막.ja.srt',
        '녹음 교체와 1프레임 양끝 컷, 일본어 분리'
      )
      const all = await cut('latest')
      assert(!all.listen && !all.verify, '다른 편집의 전사나 사용자 확인 없음')
    } finally {
      await writeDoc(original)
    }
    assert(JSON.stringify((await load()).doc.value) === JSON.stringify(original), '부가 실측 이전 초안 보존')
  }
  async function editupgrade() {
    await size(1280, 800)
    await go(6)
    const prior = await load()
    const catalog = await cut('catalog')
    const which = catalog.list[0]
    assert(
      !prior.doc.value.timeline && !count() && prior.versions.length === 5,
      '0.3.0 편집판과 발행 다섯 건 열기'
    )
    assert(
      !catalog.invalid && catalog.list.length === 1 && which.code === 'T001' && which.proof,
      '확정한 영상 한 건만 후보에 표시'
    )
    const allTakes = prior.versions.flatMap((v) => v.results)
    assert(
      allTakes.length === 4 && allTakes.find((t) => t.id === which.id)?.locked,
      '기존 네 테이크와 잠금 상태 확인'
    )
    await press('씬 순서로 조립')
    await el('.clip-column')
    assert(
      current() === which.id && count() === which.frames - which.first,
      '이전 판 영상을 손실 없이 새 타임라인에 추가'
    )
    await save()
    await panel('출력')
    trace.movie = await render('final')
    const v = await readyVideo()
    assert(v.muted && trace.movie.frames === count(), '이전 확정 테이크에서 새 영상 출력')
    await seek(Math.min(17, count() - 1))
    await until(() => $('.paused-frame')?.naturalWidth > 0, '이전 판 정지 화면')
    await snap('upgrade_1280')
    assert((await load()).doc.rev === prior.doc.rev + 1, '편집판 한 번만 저장')
  }
  await {
    editupgrade,
    editprep,
    editlock,
    editmovie,
    editcheck,
    editschedule,
    editrestart,
    editguards,
    editextra,
  }[scenario]()
}
