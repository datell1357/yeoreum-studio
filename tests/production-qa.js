// Loaded only by the opt-in app-qa native window.
window.productionTest = async function ({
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
  await until(readyDoc, '격리 작업실 재실행')
  const profile = $('.studio').dataset.workspace
  const call = (action) => window.__TAURI_INTERNALS__.invoke('studio', { request: { profile, action } })
  const project = (await call({ type: 'snapshot' })).profile.prefs.project
  const query = (task) => call({ type: 'production', project, task })
  const load = () => query({ op: 'load' })
  const go = async (phase) => {
    await click(all('.steps button')[phase - 1])
    await el('.phase-' + phase)
    if (phase === 3) await until(() => $('.gl-host canvas') && $('.camera-readout'), '3D 준비')
  }
  async function press(text, scope = '') {
    await until(() => button(text, scope), text + ' 버튼')
    await click(button(text, scope))
  }
  const labeled = (label) => '[aria-label="' + label + '"]'
  const input = async (label, v, selector = 'input') => {
    await write(selector + labeled(label), String(v))
    $(selector + labeled(label)).blur()
    await wait(40)
  }
  const idle = async () => {
    await until(() => !$('.production-bar .busy'), '처리 대기', 48000)
    await wait(180)
  }
  const save = async () => {
    if (!$('.save-production')?.disabled) await click('.save-production')
    await idle()
    assert(!!$('.save-production')?.disabled, '제작 초안 저장')
  }
  const confirm = async () => {
    await el('#proceed')
    await click('#proceed')
    await idle()
  }
  const dismiss = async () => {
    if ($('.toast button')) await click('.toast button')
  }
  async function adjustment(group, label, n) {
    const fields = all('.p-vector')
    const target = fields.find((v) => v.querySelector('p').textContent.startsWith(group))
    if (!target) throw Error(group + ' 위치 항목이 없습니다.')
    const element = target.querySelector(labeled(label))
    element.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, String(n))
    element.dispatchEvent(new Event('input', { bubbles: true }))
    await wait(55)
    element.blur()
  }
  async function stage() {
    await size(1280, 800)
    await go(3)
    geometry('촬영실 1280', 48, 912, 320)
    await snap('stage_1280')
    assert(
      all('.t-labels button').length === 6 && $('.camera-readout') && $('.technique').children.length === 3,
      '메타 트랙 여섯 개와 기법 칩'
    )
    await press('자유 시점')
    await snap('stage_free')
    await press('탑뷰')
    await snap('stage_top')
    await press('촬영', '.direct-toolbar')
    await click(labeled('35mm 렌즈'))
    await press('전진', '.production-panel')
    await press('배우', '.panel-select')
    await input('왼 팔꿈치', 48)
    await input('고개', 21)
    await adjustment('도착', 'X', 0.76)
    const changes = []
    const tracker = new MutationObserver(() =>
      changes.push([Math.round(performance.now()), +$('.viewport').dataset.frame])
    )
    tracker.observe($('.viewport'), { attributes: true, attributeFilter: ['data-frame'] })
    await click(labeled('재생'))
    await until(() => Number($('.viewport').dataset.frame) > 17, '24fps 재생 시작', 6500)
    await click(labeled('일시 정지'))
    const head = +$('.viewport').dataset.frame
    tracker.disconnect()
    trace.playback = changes
    assert(head > 0 && head < 48 && changes.length > 1, '실시간 재생과 멈춤', {
      head,
      changed: changes.length,
    })
    await input('프레임 이동', 24)
    await snap('stage_actor')
    await press('소품', '.panel-select')
    for (const [file, label] of [
      ['GLB', '의자'],
      ['glTF', '받침대'],
    ]) {
      await press('GLB · glTF 가져오기')
      await idle()
      await until(
        () => $('.camera-readout') && $('.p-name input[aria-label="소품 이름"]')?.value === label,
        file + ' 로드'
      )
      await adjustment('위치', 'X', file === 'GLB' ? -1.9 : 1.84)
      await adjustment('위치', 'Z', file === 'GLB' ? -0.22 : -1.28)
      await adjustment('크기', 'Y', file === 'GLB' ? 0.7 : 0.92)
      assert(
        !$('.stage-message') && $('.p-group .mono')?.textContent.includes('SHA-256'),
        file + ' 실물 배치 및 크기 변경'
      )
    }
    await press('GLB · glTF 가져오기')
    await idle()
    assert(
      !!$('.toast-error') && all('select[aria-label="배치한 소품"] option').length === 6,
      '범위 밖 glTF 리소스 거절'
    )
    await dismiss()
    await press('조명', '.panel-select')
    await input('강도', 2.75)
    await press('컷 추가', '.cut-tools')
    await input('컷 이름', '시선이 머무는 자리')
    await input('프레임 수', 24)
    await input('행동과 감정', '발을 멈추고 왼쪽을 본다.', 'textarea')
    await input('현장음', '창문이 살짝 흔들린다.', 'textarea')
    await input('대사', '거기 있어?', 'textarea')
    await press('카메라', '.panel-select')
    await click(labeled('50mm 렌즈'))
    await press('횡이동', '.p-presets')
    await adjustment('시작 주시점', 'Y', 1.23)
    await adjustment('끝 주시점', 'Y', 1.23)
    await click(labeled('컷 복제'))
    await click(labeled('컷 앞으로'))
    await click(labeled('컷 뒤로'))
    await click(labeled('컷 삭제'))
    await confirm()
    assert(all('.t-cut').length === 2, '컷 복제·앞뒤 이동·삭제')
    await input('프레임 이동', 47)
    await key('ArrowRight', 'ArrowRight', false)
    assert(
      $('.counter').textContent === '00:02:00' && $('.camera-readout').textContent.includes('C02'),
      '47→48 경계와 한 프레임 이동'
    )
    await size(1440, 900)
    geometry('촬영실 1440', 240, 880, 320)
    await input('프레임 이동', 26)
    await snap('stage_1440')
    await save()
    await dismiss()
    const draft = await load()
    const s = draft.doc.value.blocks[0].scenes[0]
    assert(
      s.cuts.length === 2 &&
        s.cuts[0].props.length === 6 &&
        s.cuts[0].actors[0].leftElbow === 48 &&
        s.cuts[0].actors[0].to[0] === 0.76 &&
        s.cuts[1].frames === 24,
      'DB에서 컷과 소품·관절·배우 동선 확인'
    )
    assert(
      s.fields.scene.includes('35mm') &&
        s.fields.scene.includes('50mm') &&
        s.fields.audio_dialogue.includes('거기 있어?'),
      '자동 컴파일'
    )
    const begin = performance.now()
    await press('프리비즈 출력')
    await idle()
    timing('export', begin)
    const r = (await load()).output[0]
    trace.render = r
    assert(
      r?.frames === 72 &&
        r.fps === 24 &&
        r.width === 768 &&
        r.height === 432 &&
        r.keys.join(',') === '0,24,47,48,60,71',
      '72프레임 영상과 6개 스틸·깊이 쌍',
      r
    )
    await until(() => all('.p-render img').length === 2, '화면에서 출력물 확인')
    await dismiss()
    await snap('stage_output')
    const [a, b] = all('.p-render img').map((e) => e.src)
    await input('출력 키프레임', 60, 'select')
    await until(
      () => all('.p-render img').length === 2 && all('.p-render img').every((e) => e.naturalWidth > 0),
      '스틸 쌍 불러오기'
    )
    const [c, d] = all('.p-render img').map((e) => e.src)
    assert(
      a !== c && b !== d && $('.viewport').dataset.frame === '60' && $('.counter').textContent === '00:02:12',
      '키프레임과 뎁스, 편집 시점 동기화'
    )
    await snap('output_frame_60')
  }
  function timing(label, start) {
    trace.timing[label] = Math.round(performance.now() - start)
  }
  const note = () => $('.toast')?.textContent
  const first = (d) => d.doc.value.blocks[0].scenes[0]
  async function inspectAndPublish(n) {
    await press('저장하고 검사')
    await idle()
    const accept = 'v0' + n + ' 발행'
    const issues = () => [$('.inspector')?.innerText.slice(-600), note()]
    assert(button(accept) && !button(accept).disabled && $('.audit-read'), '발행 진입 ' + n, issues())
    if (n === 1) {
      await click('.audit-read summary')
      await snap('prompt_gate')
    }
    await input('달라진 점 한 줄', n === 1 ? '두 컷과 원본 세 장 연결' : '렌즈와 호흡 조정')
    await press(accept)
    if ($('#proceed')) await confirm()
    await idle()
    assert(all('.version-pane nav button').length === n, '발행 성공 ' + n, issues())
    await dismiss()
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
  async function sheets() {
    await size(1280, 800)
    await go(2)
    geometry('시트 1280', 48, 912, 320)
    const names = ['동선 확인', '색상 기준', '세트 정면']
    const d0 = await load()
    for (const [i, name] of names.entries()) {
      if (first(d0).refs.some((r) => r.name === name && r.approved)) continue
      if (i === 1) {
        await key('Digit2', '@', false)
        await write('.sheet-filter input', '@색상')
        await until(() => all('.source-choice').length === 1, '@ 검색')
      } else if (i) await press('참조 추가')
      await until(
        () => all('.source-choice').some((e) => e.title.endsWith(name + '.png')),
        '시트 탐색 ' + name
      )
      if (!i) await snap('sheets_library')
      await click(all('.source-choice').find((e) => e.title.endsWith(name + '.png')))
      await idle()
      await press('원본 승인')
      await idle()
      assert(!!button('승인 취소'), '원본 승인 ' + name, note())
      await dismiss()
    }
    if (!first(d0).refs.length) {
      await click(labeled('참조 앞으로'))
      await press('얼굴 비교')
      await input('동선 확인 확대', 3.4)
      await input('동선 확인 가로', 44)
      await input('동선 확인 세로', 15)
      assert(
        all('.sheet-face').length === 2 && all('.sheet-face img').every((e) => e.naturalWidth > 0),
        '원본 2장 동시 비교'
      )
      await save()
      await dismiss()
      await snap('sheets_compare')
    }
    const s = first(await load())
    assert(
      s.refs.map((r) => r.role).join(',') === 'character,space,costume' &&
        s.refs.every((r) => r.approved && /^[0-9a-f]{64}$/.test(r.hash)) &&
        s.refs[0].crop.zoom === 3.4,
      '순서·승인·해시·확대 저장',
      s.refs
    )
    const original = labeled('모델 원문')
    if (!d0.versions.length) {
      await press('빌더', '.production-panel')
      await input('유지할 부분', '문과 책상 사이 거리', 'textarea')
      await press('배경 멀티컷')
      const request = () => $(labeled('시트 지시문')).value
      assert(request().includes('네 칸') && request().includes('@image2 세트 정면'), '공간 멀티컷')
      await press('3.5m 광각')
      const wide = request()
      assert(wide.includes('3.5m') && wide.includes('18mm') && wide.includes('문과 책상'), '광각 지시문')
      await size(1440, 900)
      await snap('sheets_builder')
      await press('캔버스 원문에 넣기')
      if ($('#proceed')) await confirm()
      await el(original)
      assert($(original).value === wide, '모델 원문에 정확한 전달')
      await press('구조 편집')
      await press('촬영값 불러오기')
      await confirm()
      const pre = $('.block-compiled pre').textContent
      assert(
        all('.p-fields nav button').length === 9 &&
          ['35mm', '50mm', '거기 있어?', '세트 정면'].every((t) => pre.includes(t)),
        '아홉 필드와 렌즈·소리·참조',
        pre.slice(0, 480)
      )
      await dismiss()
      await snap('prompt_blocks')
      await inspectAndPublish(1)
    } else await go(4)
    if ((await load()).versions.length === 1) {
      await press('블록', '.production-bar')
      await press('원문', '.p-prompt-top')
      await press('블록에서 갱신')
      await confirm()
      const src = $(original).value
      await input('모델 원문', src.replace('35mm', '40mm') + '\n\n반 박자 쉬고, 시선을 돌린다.', 'textarea')
      await inspectAndPublish(2)
    }
    const d = await load(),
      [v, u] = d.versions
    const from = (t) =>
      v.delta
        .filter((a) => a[0] !== t)
        .map((a) => a[1])
        .join('')
    assert(
      u.number === 1 &&
        v.number === 2 &&
        v.scene === u.scene &&
        u.raw === from('+') &&
        v.raw === from('-') &&
        v.raw.includes('40mm') &&
        u.raw.includes('35mm') &&
        v.refs.length === 3,
      '두 판의 한글·공백·추가·삭제 원문 복원'
    )
    if (!$('.version-doc')) await click(all('.production-bar .p-tabs button').at(-1))
    const visibleChange = () => {
      const pane = $('.delta').getBoundingClientRect()
      return all('.delta [data-change]').some((node) => {
        const r = node.getBoundingClientRect()
        return r.bottom >= pane.top && r.top <= pane.bottom
      })
    }
    assert(visibleChange(), '첫 변경으로 자동 스크롤')
    await snap('prompt_versions')
    await click(labeled('다음 변경점'))
    assert(visibleChange() && $('.change-jump').innerText.includes('2 /'), '다음 변경점 탐색')
    await click(labeled('이전 변경점'))
    await press('캔버스', '.production-bar')
    await wait(300)
    const count = d.doc.value.blocks[0].scenes.length
    measureBoard('캔버스 1440', count)
    assert(
      $('.bn-6').textContent.includes('완성본 대기') && !$('.bn-6 img'),
      '프리비즈가 최종 영상으로 표시되지 않음'
    )
    await snap('board_single')
    await click(labeled('캔버스 확대'))
    await click(labeled('캔버스 축소'))
    await click(labeled('캔버스 맞춤'))
    if (count === 1) {
      await click(labeled('블록과 씬'))
      await press('씬 추가', '.scene-list')
      await click(labeled('블록과 씬'))
      await click('.scene-list > div > button')
      await save()
    }
    await dismiss()
    await size(1280, 800)
    measureBoard('두 씬의 자동 배치 1280', 2)
    geometry('캔버스 1280', 48, 912, 320)
    await snap('board_double')
    await size(1440, 900)
    measureBoard('두 씬의 자동 배치 1440', 2)
    await snap('board_double_1440')
  }
  async function restore() {
    const d = await load(),
      s = first(d)
    assert(
      s.refs.length >= 3 &&
        s.refs.slice(0, 3).every((r) => r.approved) &&
        s.refs[0].crop.y === 15 &&
        d.versions.length === 2 &&
        d.doc.value.current === s.id,
      '재실행 후 원본과 판본 복원'
    )
    await size(1440, 900)
    await go(2)
    assert(all('.tray-items button[title]').length === s.refs.length, '시트 연결 복원')
    await go(3)
    await press('소품', '.panel-select')
    await until(
      () => all('select[aria-label="배치한 소품"] option').length === 6 && $('.camera-readout'),
      '모델 소품 복원'
    )
    await input('프레임 이동', 24)
    assert(!$('.stage-message') && $('.technique').textContent.includes('35mm'), '외부 모델과 카메라 복원')
    await snap('restored_models')
    await go(4)
    await press('캔버스', '.production-bar')
    await wait(150)
    measureBoard('재실행 후 자동 배치', 2)
    await until(() => $('.bn-6 img')?.naturalWidth > 0, '06 최종 영상 썸네일')
    assert(
      all('.bn-6').every((node) => node.innerText.includes('회차 영상 1개')),
      '실제 06 폴더의 회차 영상과 원문 버전 구분'
    )
    await snap('board_final_slot')
    await click('.bn-3')
    assert($(labeled('모델 원문'))?.value === d.versions[0].raw, '보드에서 편집기 전환 및 원문 복원')
    await go(2)
    await click('.tray-items button[title]')
    await click(labeled('참조 분리'))
    await press('에셋', '.sidebar-tabs')
    await until(() => all('.asset-tile').some((n) => n.title.endsWith('/동선 확인.png')), '에셋 패널 원본')
    await go(4)
    await press('캔버스', '.production-bar')
    const before = all('.board-node').length
    const tile = all('.asset-tile').find((n) => n.title.endsWith('/동선 확인.png'))
    const drag = new DataTransfer()
    tile.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: drag }))
    for (const type of ['dragover', 'drop'])
      $('.board-scroll').dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: drag })
      )
    await idle()
    assert(
      all('.board-node').length === before &&
        $('.bn-1 .node-info')?.textContent.includes('동선 확인') &&
        !$('.bn-1 .node-info')?.querySelector('svg') &&
        document.body.innerText.includes('참조 승인 대기 1개'),
      '사이드바에서 캔버스에 원본 드래그, 승인 대기',
      note()
    )
    await click(labeled('실행 취소 ⌘Z'))
    await click(labeled('실행 취소 ⌘Z'))
    assert($('.save-production').disabled, '드래그와 분리 되돌리기')
    await press('현재 씬', '.board-header')
    await wait(100)
    const zoom = measureBoard('현재 씬 확대', 2)
    assert(zoom.nodes.length === before && +$('.zoom-label').innerText.replace('%', '') > 65, '선택 씬 맞춤')
    await dismiss()
    await snap('board_focused')
    await press('위키', '.sidebar-tabs')
  }
  async function services() {
    await size(1440, 900)
    await go(4)
    await press('제작 도구', '.inspector')
    await press('ComfyUI 연결 확인')
    await idle()
    const info = $('.connect-info')?.innerText
    assert(info?.includes('연결됨') && info.includes('보정 가능'), '로컬 ComfyUI 상태', info || note())
    await press('PNG 한 장 연결 시험')
    await confirm()
    const element = $('.connect-result')
    const sha = element?.querySelector('small')?.title
    assert(element?.innerText.includes('64 × 64') && sha?.length === 64, '실제 PNG 수령', [
      element?.innerText,
      sha,
      note(),
    ])
    await snap('comfy_test')
    await go(2)
    const d = await load(),
      original = first(d).refs[0]
    await click('.tray-items button[title]')
    await press('보정', '.inspector')
    await press('보정본 만들기')
    await confirm()
    assert(!!$('.retouch-done'), '로컬 보정본 수령', $('.retouch-done')?.innerText || note())
    await save()
    const next = first(await load()).refs
    const created = next.at(-1)
    assert(
      next.length === first(d).refs.length + 1 &&
        !created.approved &&
        created.hash !== original.hash &&
        next[0].hash === original.hash,
      '원본 보존과 새 시트 미승인 상태',
      created
    )
    await press('얼굴 비교')
    await dismiss()
    await snap('comfy_retouch')
    trace.connections = {}
    for (const target of ['dreamina', 'newtake']) {
      const start = performance.now()
      const r = await query({ op: 'connect', request: { kind: 'status', target } })
      timing(target, start)
      trace.connections[target] = {
        ready: r.ready,
        reason: r.reason,
        version: r.version,
        models: r.models?.length,
        images: r.images?.length,
        videos: r.videos?.length,
        tools: r.tools,
      }
      assert(
        typeof r.ready === 'boolean' && (r.ready || !!r.reason),
        target + ' 공개 상태 확인',
        trace.connections[target]
      )
    }
  }
  async function chat() {
    await size(1280, 800)
    await key('Digit3', '3')
    await el('.camera-readout')
    await key('KeyJ', 'j')
    await el('.chat')
    assert(
      $('.chat').ariaLabel === '제작 채팅' && $(labeled('한국어 음성 입력 ⌥Space')),
      '촬영실에서 제작 채팅과 음성 진입'
    )
    const speech = await window.__TAURI_INTERNALS__.invoke('verify', { op: 'quick', value: 'speech' })
    trace.voice = {
      korean: !!(speech & 1),
      onDevice: !!(speech & 2),
      testAppAuthorized: !!(speech & 4),
      input: '검증용 녹취 텍스트',
      microphone: false,
    }
    const altSpace = () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          code: 'Space',
          altKey: true,
          bubbles: true,
          cancelable: true,
        })
      )
    await write('.chat textarea', '/렌즈 35')
    $('.chat textarea').setSelectionRange(4, 6)
    altSpace()
    await until(
      () => $('.chat textarea').readOnly && $('.chat .note.warning')?.textContent.includes('오십'),
      '플로팅 음성 중간 결과'
    )
    assert(
      $('.chat textarea').value === '/렌즈 35' && $(labeled('전송 확인')).disabled,
      '음성 중간 결과는 편집 내용과 분리',
      trace.voice
    )
    altSpace()
    await until(() => $('.chat textarea').value === '/렌즈 50밀리', '음성 전사 교체')
    assert(
      !$('#proceed') && !$('.chat textarea').readOnly && $('.chat textarea').value === '/렌즈 50밀리',
      '⌥Space 확정은 선택 영역만 바꾸고 자동 전송하지 않음'
    )
    const lens = () => $('.technique span:last-child').textContent
    const writeChat = async (cmd) => {
      await write('.chat textarea', cmd)
      await click(labeled('전송 확인'))
    }
    await write('.chat textarea', '보존할 입력')
    await press('현재 컷', '.chat')
    assert(
      $('.chat textarea').value === '보존할 입력' && $('.local-result')?.innerText.includes('35mm'),
      '기존 입력을 남기고 현재 씬 관찰'
    )
    await writeChat('/렌즈 44')
    await el('#proceed')
    assert(lens() === '35mm' && $('dialog[open]').innerText.includes('44mm'), '연출 변경 전 확인')
    await press('취소', 'dialog[open]')
    assert(lens() === '35mm' && $('.chat textarea').value === '/렌즈 44', '취소 시 원래 값과 입력 유지')
    await click(labeled('전송 확인'))
    await confirm()
    assert(lens() === '44mm' && $('.chat textarea').value === '', '단건 적용')
    await writeChat('/현재')
    assert($('.local-result').innerText.includes('44mm'), '적용 후 재관찰')
    await snap('chat_direct')
    await writeChat('/렌즈 900')
    assert(!$('#proceed') && lens() === '44mm' && !!$('.toast-error'), '허용 범위 밖 렌즈 거절')
    await dismiss()
    await writeChat('/배우 1 달리기')
    await confirm()
    assert($(labeled('자세')).value === 'run', '배우 자세 변경')
    await key('KeyJ', 'j')
    await key('KeyZ', 'z')
    assert($(labeled('자세')).value === 'walk' && lens() === '44mm', '다른 속성 유지한 채 자세 취소')
    await click(labeled('다시 실행 ⇧⌘Z'))
    assert($(labeled('자세')).value === 'run', '다시 실행')
    await click(labeled('실행 취소 ⌘Z'))
    await click(labeled('실행 취소 ⌘Z'))
    assert(lens() === '35mm' && $('.save-production').disabled, '초기 상태 복원')
    const quick = (value) => window.__TAURI_INTERNALS__.invoke('verify', { op: 'quick', value })
    await quick('open')
    let ready = 0
    for (let i = 0; i < 50 && !ready; i++) {
      await wait(80)
      ready = await quick('ready')
    }
    assert(ready === 1, '메뉴바 빠른 채팅의 실제 AppKit 창과 작업실 연결', ready)
    assert(
      (await quick('insert')) === 1,
      '빠른 채팅 ⌥Space와 한국어 인식 결과 삽입 시험 · 인식 결과 주입, 마이크 미사용'
    )
    const dispatch = await quick('transfer')
    await until(() => $('.chat textarea')?.value === '/렌즈 50밀리', '제작 채팅에서 한국어 지시 수신')
    assert(
      dispatch === 1 && $('.chat textarea').value === '/렌즈 50밀리',
      '빠른 채팅에서 제작 채팅으로 전달',
      dispatch
    )
    assert(lens() === '35mm' && !$('#proceed'), '메뉴바 전송만으로 적용하지 않음')
    await snap('chat_quick')
    await click(labeled('전송 확인'))
    await confirm()
    assert(lens() === '50mm', '한국어 단위 처리와 확인 후 반영')
    await click(labeled('실행 취소 ⌘Z'))
    await key('KeyJ', 'j')
    await click(labeled('제작 채팅 ⌘J'))
    await writeChat('/광각')
    await confirm()
    assert($('.phase-2') && $(labeled('시트 지시문')).value.includes('3.5m'), '시트 빌더 연결')
    await writeChat('/블록 04 조용한 작업실')
    await confirm()
    assert($('.phase-4') && $(labeled('장소 블록')).value === '조용한 작업실', '블록 편집 연결')
    await writeChat('/조립')
    await confirm()
    assert($(labeled('모델 원문')).value.includes('조용한 작업실'), '사용자 확인 후 조립')
    await writeChat('/배치')
    assert($('.local-result').innerText.includes('겹침 0'), '보드 확인')
    await snap('chat_prompt')
    await key('KeyJ', 'j')
    for (let i = 0; i < 3; i++) await click(labeled('실행 취소 ⌘Z'))
    assert(
      $('.save-production').disabled && first(await load()).fields.place !== '조용한 작업실',
      '검증용 변경을 저장하지 않고 복원'
    )
  }
  async function ratios() {
    await size(1280, 800)
    await go(3)
    await click(labeled('블록과 씬'))
    await click(all('.scene-list > div > button')[1])
    await el('.camera-readout')
    await press('컷', '.panel-select')
    await input('프레임 수', 12)
    const read = async () => {
      const d = await load()
      return d.output.find((a) => a.scene === d.doc.value.current)
    }
    trace.outputs = []
    for (const [aspect, w, h, name] of [
      ['9:16', 432, 768, 'vertical'],
      ['1:1', 512, 512, 'square'],
    ]) {
      await input('화면 비율', aspect, 'select')
      await wait(200)
      await snap('aspect_' + name)
      const begin = performance.now()
      await press('프리비즈 출력')
      await idle()
      timing(name, begin)
      const output = await read()
      trace.outputs.push(output)
      assert(
        output?.width === w &&
          output.height === h &&
          output.frames === 12 &&
          output.keys.join(',') === '0,6,11',
        aspect + ' 프리비즈 실출력',
        output || note()
      )
      await dismiss()
    }
    await press('컷', '.panel-select')
    await input('프레임 수', 96)
    await press('프리비즈 출력')
    await el('.render-progress')
    await press('취소', '.render-progress')
    await idle()
    assert(
      (await read()).digest === trace.outputs[1].digest && note()?.includes('취소'),
      '취소해도 기존 출력은 유지',
      note()
    )
    await dismiss()
    await input('프레임 수', 12)
    await click(labeled('블록과 씬'))
    await click('.scene-list > div > button')
    await save()
    assert((await read()).frames === 72, '첫 씬 결과 유지')
  }
  async function faults() {
    await size(1440, 900)
    await go(4)
    await press('캔버스', '.production-bar')
    await wait(200)
    const board = measureBoard('오류 주입 전 배치', 2)
    const {
      doc: { rev, value: body },
      output,
      versions,
    } = await load()
    async function reject(label, run, re) {
      let msg = ''
      try {
        await run()
      } catch (e) {
        msg = String(e)
      }
      assert(msg && (!re || re.test(msg)), label, msg.slice(0, 200))
    }
    async function bad(label, change, re) {
      const t = structuredClone({ op: 'save', rev, body, board })
      change(t, t.body.blocks[0].scenes[0])
      await reject(label, () => query(t), re)
    }
    await reject('다른 프로젝트 작업 거절', () =>
      call({ type: 'production', project: crypto.randomUUID(), task: { op: 'load' } })
    )
    await reject('참조 범위 밖 거절', () => query({ op: 'reference', rel: '../external.png' }))
    await reject('등록하지 않은 결과 파일 차단', () => query({ op: 'still', file: '01_기획/검증.png' }))
    await reject('출력 목록 외 키프레임 거절', () => query({ op: 'still', file: output[0].still, frame: 14 }))
    await reject(
      '승인 없는 로컬 작업 차단',
      () => query({ op: 'connect', request: { kind: 'local_test', approved: false } }),
      /직접 확인/
    )
    await reject('검사 기록 없는 발행 차단', () => query({ op: 'publish', rev, summary: '' }))
    await bad('오래된 초안 저장 차단', (t) => t.rev--)
    await bad(
      '보드 겹침 차단',
      (t) => {
        t.board.nodes[1].y = t.board.nodes[0].y
      },
      /배치/
    )
    await bad('역방향 연결 차단', (t) => t.board.edges[0].reverse(), /배치/)
    await bad('고립 노드 차단', (t) => t.board.edges.pop(), /배치/)
    await bad(
      '노드 간격 위반 차단',
      (t) => {
        t.board.nodes.find((n) => n.step === 4).x--
      },
      /배치/
    )
    await bad('중복 컷 ID 차단', (_, s) => {
      s.cuts[1].id = s.cuts[0].id
    })
    await bad(
      '0프레임 컷 차단',
      (_, s) => {
        s.cuts[0].frames = 0
      },
      /프레임/
    )
    await bad('잘못된 화각 차단', (_, s) => {
      s.cuts[0].camera.lens = 0
    })
    await bad('잘못된 자세 차단', (_, s) => {
      s.cuts[0].actors[0].pose = 'unknown'
    })
    await bad(
      '승인 해시 위조 거절',
      (_, s) => {
        s.refs[0].hash = '0'.repeat(64)
      },
      /시트/
    )
    const start = await query({ op: 'begin', rev })
    await reject('동시 출력 차단', () => query({ op: 'begin', rev }))
    await reject('프레임 순서 변경 차단', () =>
      query({ op: 'frame', job: start.job, index: 2, color: '', depth: null })
    )
    await reject('잘못된 PNG 입력 거절', () =>
      query({ op: 'frame', job: start.job, index: 0, color: 'invalid', depth: 'invalid' })
    )
    await reject('불완전한 출력 확정 거절', () => query({ op: 'finish', job: start.job }))
    await query({ op: 'cancel', job: start.job })
    const after = await load()
    assert(
      after.doc.rev === rev &&
        versions.length === after.versions.length &&
        JSON.stringify(after.output) === JSON.stringify(output),
      '오류 주입 후 저장본과 발행본·영상 유지'
    )
    const rev2 = await query({ op: 'save', rev, body, board })
    assert(rev2 === rev + 1, '원본 배치는 저장 가능')
    const pending = structuredClone(body)
    pending.blocks[0].scenes[0].refs[0].approved = false
    const rev3 = await query({ op: 'save', rev: rev2, body: pending, board })
    await query({ op: 'check', rev: rev3, action: 'inspect' })
    await reject('미승인 원본의 발행 차단', () => query({ op: 'publish', rev: rev3, summary: '' }), /승인/)
    const rev4 = await query({ op: 'save', rev: rev3, body, board })
    await reject('직전 검사 결과 재사용 거절', () => query({ op: 'publish', rev: rev4, summary: '' }), /검사/)
    const reloaded = await load()
    assert(
      reloaded.versions.length === versions.length && reloaded.doc.rev === rev4,
      '검사 실패가 판본 수에 영향 없음'
    )
  }
  await { stage, sheets, restore, services, chat, ratios, faults }[scenario]()
}
