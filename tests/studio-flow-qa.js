// Non-activating, local test only. This file is absent from the release binary.
window.studioFlow = async function (ctx) {
  const {scenario,trace,$,all,button,click,el,snap,size,wait,write,assert,until} = ctx
  const press = async (name, scope = '.modal') => {
    await until(() => button(name, scope) && !button(name, scope).disabled, name)
    await click(button(name, scope))
  }
  const fit = (label) => {
    const elements = all('.modal[open], .dialog-footer button, .production-bar, #script-start, .script-beats li')
    const clipped = elements.filter((e) => {
      const box = e.getBoundingClientRect()
      return box.right > innerWidth + 1 || box.left < 0 || box.bottom > innerHeight + 1 || box.top < 0 ||
        e.scrollWidth > e.clientWidth + 2
    })
    assert(!clipped.length && elements.length, label, clipped.map((e) => e.className))
  }
  const play = async () => {
    await until(() => $('.script-start video')?.readyState >= 1 || $('.script-start [role=alert]'), 'MP4 재생 준비', 100000)
    const v = $('.script-start video')
    assert(v && v.videoWidth === 768 && v.videoHeight === 432 && Math.abs(v.duration - 8) < .005,
      'H.264 무음 시안 8초', v ? [v.videoWidth,v.videoHeight,v.duration] : $('.script-start')?.innerText)
    assert(all('.script-cues li').length === 3,'시안 자막 3개')
    await click(all('.script-cues button')[1])
    await until(() => Math.abs(v.currentTime - 3) < .05 && v.readyState >= 2, '두 번째 장면 탐색')
    await until(() => $('.rough-play img')?.naturalWidth > 0 && $('.rough-play img').alt === '72번 프레임', '정지 프레임 표시')
    assert(all('.script-cues button')[1].getAttribute('aria-current') === 'true', '재생 위치와 장면 동기화')
    fit('시안 화면 가림 없음')
    await snap(scenario + '_movie')
    v.muted = true
    await click('.rough-play')
    await until(() => v.currentTime > 3.15 && !v.paused, '무음 재생 시계', 4000)
    assert(!$('.rough-play'), '재생 중 정지 화면 해제')
    await click('.rough-seek button')
    await until(() => v.paused, '일시정지')
    await write('.rough-seek input', '150')
    await until(() => $('.rough-play img')?.alt === '150번 프레임', '프레임 이동')
    assert(Math.abs(v.currentTime - 6.25) < .01, '정지 영상 탐색')
    await press('닫기','.dialog-footer')
  }
  await size(1280,800)
  if (scenario === 'studiofirst') {
    await el('#connect')
    await write('#workspace-label','첫 영상 시험실')
    await click('#connect')
    await click('#new-project')
    await click('#series')
    await write('#project-title','오후의 작업실')
    await write('#project-summary','오후의 작업실에서 잊고 있던 것을 마주친다.')
    await click('#create')
    await el('#script-start')
    await wait(250)
    await snap('script_entry')
    await click('#script-start')
    await el('#script-text')
    assert($('#script-apply').disabled,'빈 대본 거절')
    await write('#script-text','[13초] 첫 장면')
    assert($('#script-apply').disabled && $('.script-start').innerText.includes('1~12초'),'길이 오류 안내')
    await write('#script-text','')
    await press('예시 넣기')
    assert(all('.script-beats li').length === 3,'예시 대본 세 장면')
    fit('1280 대본 화면 가림 없음')
    await snap('script_1280')
    await click('#script-apply')
    await press('다시 나누기')
    assert($('#script-text').value.includes('작업실') && !$('#script-apply').disabled,'저장 전 복귀 및 원문 유지')
    await size(1440,900)
    await click('#script-apply')
    await el('#script-render')
    fit('1440 장면 화면 가림 없음')
    await snap('script_1440')
    const start = performance.now()
    await click('#script-render')
    await play()
    trace.timing.renderAndSeek = Math.round(performance.now()-start)
    return
  }
  await el('#script-start')
  if (scenario === 'studiodamaged') {
    await click('#script-start')
    await press('최근 시안')
    await until(() => $('.script-start [role=alert]')?.innerText.includes('달라졌습니다'), '변조된 시안 거절')
    assert(!$('.script-start video'), '파일이 바뀐 시안 재생 거절')
    return
  }
  if (scenario === 'studioreopen') {
    await click('#script-start')
    await press('최근 시안')
    await play()
    await click('#script-start')
    await write('#script-text','첫 번째 말을 건넨다.\n둘째 줄이다.')
    assert($('#script-apply').innerText.includes('새 블록'),'저장판 덮어쓰기 방지')
    await click('#script-apply')
    await press('연출안에서 수정')
    await el('.production.phase-3')
    assert($('.production').dataset.scene === 'B02-S01','기존 블록 다음에 추가')
    await click('[aria-label="실행 취소 ⌘Z"]')
    assert($('.production').dataset.scene === 'B01-S01','추가 블록 실행 취소')
    await click('#block-movie')
    await click('#script-render')
    await until(() => $('.script-start progress')?.value > 1, '출력 시작')
    await press('출력 취소','.dialog-footer')
    await until(() => $('.script-start [role=alert]')?.innerText.includes('취소'), '시안 취소')
    assert(!$('#script-render').disabled, '출력 취소 후 재시도 가능')
    return
  }
  const profile = $('.studio').dataset.workspace
  const send = (action) => window.__TAURI_INTERNALS__.invoke('studio', { request: { profile, action } })
  const project = (await send({ type: 'snapshot' })).profile.prefs.project
  const query = (task) => send({ type: 'production', project, task })
  const load = () => query({ op: 'load' })
  const go = async (n) => {
    await click(all('.steps button')[n-1])
    await el('.phase-' + n)
    await wait(160)
  }
  if (scenario === 'studioorder' || scenario === 'studioordercheck') {
    const saved = await load()
    const t = saved.doc.value
    const shots = t.blocks.flatMap((b) => b.scenes)
    assert(shots.length === 3 && t.timeline.clips.length >= 3, '세 씬과 편집판 준비')
    await go(3)
    await el('.gl-host canvas')
    fit('연출안 작업바')
    const field = (key) => '[data-qa="orders-' + key + '"]'
    if (scenario === 'studioordercheck') {
      assert(shots.slice(0,2).every((s) => s.cuts.every((c) => c.camera.lens === 51)) &&
        t.timeline.clips[1].volume === 0, '재시작 후 촬영과 편집 반영', Object.keys(t.timeline.clips[1]))
      return
    }
    const open = () => click(field('open'))
    const propose = async () => {
      await write(field('input'), '1~2번 씬의 각 컷은 렌즈를 51mm로 바꾸고 타임라인 2번 컷은 원음을 꺼 줘')
      await click(field('preview'))
      await until(() => $(field('error')) || $(field('apply')), '복합 지시 결과')
      assert(!!$(field('apply')) && all(field('change')).length >= 3, '다중 씬과 편집판 차이', $(field('error'))?.innerText)
    }
    await open()
    await write(field('input'), '첫 장면은 60mm로 바꾸고 999번 씬은 지워 줘')
    await click(field('preview'))
    await el(field('error'))
    assert(!$(field('apply')), '잘못된 지시 부분 적용 방지')
    await write(field('input'), '1~2번 씬의 각 컷은 렌즈를 51mm로 바꾸고 타임라인 2번 컷은 음소거')
    await click(field('preview'))
    await until(() => $(field('error'))?.innerText.includes('원음'), '원음 구분 안내')
    assert(!$(field('apply')), '별도 음향이 있는 컷의 모호한 음소거 거절')
    await propose()
    fit('1280 지시 비교')
    await snap('orders_1280')
    await click(field('cancel'))
    assert($('.save-production').disabled,'비교 취소 뒤 원래 저장 상태')
    await open()
    await propose()
    await click(field('apply'))
    await el(field('undo'))
    await click(field('undo'))
    assert($('.save-production').disabled, '복합 변경을 한 번에 취소')
    await size(1440,900)
    await open()
    await propose()
    await click(field('apply'))
    await el(field('done'))
    await snap('applied_1440')
    await click(field('done'))
    assert(JSON.stringify((await load()).doc) === JSON.stringify(saved.doc),'확인과 영구 저장 분리')
    await click('.save-production')
    await until(() => $('.save-production')?.disabled, '변경 저장')
    const after = await load()
    const rows = after.doc.value.blocks.flatMap((b) => b.scenes)
    const edited = after.doc.value.timeline.clips
    trace.diff = Object.keys(edited[1]).filter((k) => JSON.stringify(edited[1][k]) !== JSON.stringify(t.timeline.clips[1][k]))
    assert(after.doc.rev === saved.doc.rev + 1 && rows.slice(0,2).every((s) => s.cuts.every((c) => c.camera.lens === 51)), '한 번 저장과 두 씬 변경')
    assert(trace.diff.join() === 'volume' && edited[1].volume === 0, '지정한 컷의 원음만 변경', trace.diff)
    assert(JSON.stringify(rows[2]) === JSON.stringify(shots[2]) &&
      edited.every((c,i) => i===1 || JSON.stringify(c) === JSON.stringify(t.timeline.clips[i])), '나머지 씬과 컷 보존')
    assert(JSON.stringify(saved.versions) === JSON.stringify(after.versions), '발행판·검수 이력 유지')
    return
  }
  if (scenario === 'studiocontinuity' || scenario === 'studiocontinuitycheck') {
    const saved = await load()
    await go(5)
    await until(() => $('[data-continuity=open]')?.disabled === false, '현재 테이크 준비 후 비교 가능', 45000)
    await click('[data-continuity=open]')
    const scan = async () => {
      await click('[data-continuity=compare]')
      await until(() => $('.continuity[data-run]') && !$('.continuity-body').disabled || $('.continuity [role=alert]'), '씬 대조', 45000)
      assert(!!$('.continuity[data-run]'), '비교 조건에 귀속된 결과', $('.continuity [role=alert]')?.innerText)
    }
    await scan()
    await until(() => all('.continuity-picture img').filter((img) => img.naturalWidth).length >= 2, '실제 검수 프레임 둘')
    assert(all('[data-cue]').filter((e) => e.closest('.continuity')).length === 4, '인물 의상 공간 동선 네 항목')
    const cue = (key) => click('.continuity [data-cue=' + key + ']')
    await cue('costume')
    const marked = () => $('.continuity [data-decision=recheck]')?.getAttribute('aria-pressed') === 'true'
    if (scenario === 'studiocontinuitycheck') {
      assert(marked(), '재시작 뒤 의상 판단 유지')
      assert($('[aria-label="기준 폭"]').value === '12' && $('[aria-label="비교 폭"]').value === '8', '화면별 좌표 복구')
      await click('[aria-label="기준과 비교 바꾸기"]')
      await scan()
      await cue('costume')
      assert(!marked(),'두 씬 순서가 달라지면 판단 재사용 없음')
      return
    }
    assert(!marked(),'초기 의상 판단 없음')
    const key = $('.continuity').dataset.run
    const area = async (side, values, index) => {
      const toggle = all('.continuity-pair details summary')[index]
      await click(toggle)
      let j = 0
      for (const label of ['폭','높이','가로 위치','세로 위치']) {
        await write('[aria-label="' + side + ' ' + label + '"]', String(values[j++]))
      }
      await click(toggle)
    }
    await area('기준', [12,10,58,42], 0)
    await area('비교', [8,7,28,46], 1)
    assert(!$('.continuity[data-run]'), '좌표 변경 즉시 이전 결과 분리')
    await scan()
    assert(key !== $('.continuity').dataset.run && !marked(), '양쪽 의상 영역 새로 대조')
    trace.costume = $('.continuity [data-cue=costume]').innerText
    await click('.continuity [data-decision=recheck]')
    await until(marked,'의상 재확인 저장')
    fit('1280 연속성')
    await snap('continuity_1280')
    await cue('motion')
    await size(1440,900)
    await snap('motion_1440')
    await cue('person')
    assert(!marked(),'다른 항목에 판단 전파 없음')
    await write('[aria-label="차이 기준"]','0')
    assert($('[data-continuity=compare]').disabled, '잘못된 기준 거절')
    await press('변경 취소')
    await cue('space')
    assert(JSON.stringify((await load()).versions) === JSON.stringify(saved.versions),'출처와 잠금 불변')
    return
  }
  if (scenario === 'studioledger') {
    const ledger = () => query({op:'connect', request:{kind:'ledger'}})
    const rows = await ledger()
    assert(rows.length === 1 && rows[0].draft && !rows[0].blocked, '저장된 초안의 계정과 발행판 대조')
    await go(4)
    await press('제작 도구','.production-panel')
    await el('.generation-order')
    assert($('.generation-summary').innerText.includes('초안 1건') && $('.generation-order').innerText.includes('비용 예약 없음'),'초안과 미정산 구분')
    await press('초안 번호 불러오기','.generation-order')
    await press('Dreamina 연결 확인','.production-panel')
    await until(() => $('.connect-info .p-ok') || $('.connect-info .p-warn'), '공식 연결',60000)
    assert(!!$('.connect-info .p-ok'), '실계정 로그인과 모델 목록')
    const restored = $('input[aria-label="노드 ID"]')
    assert(restored?.value === rows[0].node, '동일 노드 연결')
    $('.generation-summary').scrollIntoView({block:'center'})
    await snap('draft_1280')
    assert(JSON.stringify(await ledger()) === JSON.stringify(rows), '확인 중 원장 및 지출 불변')
    return
  }
  throw Error('등록하지 않은 검증 항목')
}
