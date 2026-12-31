// Loaded only in the non-activating test app with isolated 0.16.0 documents.
window.retainTest = async function ({
  scenario, trace, assert, until, refuse, load, go, cut, panel, size, snap, click,
  $, all, wait, fit, idle, frame, seek, press, write, key, save, dismiss, err,
}) {
  const kind = scenario.slice('editkeep'.length)
  const reopen = kind === 'back' || kind === 'send'
  await size(...(reopen ? [1440, 900] : [1280, 800]))
  const original = await load()
  const { rev, value: { timeline } } = original.doc
  const before = await cut('latest')
  const same = (x,y) => JSON.stringify(x) === JSON.stringify(y)
  const produce = (fields = {}) => cut('produce', { rev, action:'final', approved:true, ...fields })
  const unchanged = async () => {
    assert(same(before, await cut('latest')), '기존 출력 유지')
    assert(same(original.doc, (await load()).doc), '기존 편집판 유지')
  }
  const summary = (doc) => {
    const t = doc.value.timeline
    Object.assign(trace, { rev:doc.rev, clips:t.clips.length, cues:t.cues.length,
      frames:t.clips.reduce((n,c) => n + c.end-c.start, 0) })
  }
  summary(original.doc)
  assert(!before.final === !reopen, '시험 전 출력 확인')
  if (kind === 'guards') {
    for (const field of [{approved:false},{rev:rev-1},{rev:rev+1},{approved:undefined},
      {mode:'master'},{retained:{mode:'master'}},{path:'x.mp4'},{timeline:{}}]) {
      await refuse(() => produce(field), '승인·저장판·호출 필드 검사 · '+Object.keys(field)[0])
    }
    await unchanged()
    return
  }
  if (kind === 'bad') {
    await refuse(() => produce(), '지문이 바뀐 원본의 직접 출력 차단')
    await unchanged()
    return
  }
  const source = (await cut('catalog')).list.find(s => s.id === timeline.clips[0].take)
  assert(source?.camera && source?.received, '인계 영상 등록 확인')
  if (kind === 'race') {
    const pair = await Promise.allSettled([produce(),produce()])
    assert(pair.filter(p=>p.status==='fulfilled').length === 1, '동시 요청에서 하나만 발행')
    trace.output = (await cut('latest')).final
    assert(trace.output?.retained?.mode==='master','경합 후 수신 영상 유지')
    trace.mode = 'master'
    return
  }
  const at = performance.now()
  await go(6)
  await until(() => $('.monitor-head')?.innerText.includes('인계 영상'), '인계 영상 조회', 40000)
  trace.enterMs = Math.round(performance.now() - at)
  const plan = () => $('[data-retain-plan]')
  const result = () => $('[data-retain-result]')
  const verifyPanel = async (expected, done) => {
    await until(() => plan() && (!done || result()), '처리 안내 확인')
    assert(plan().dataset.retainPlan === expected, '예상 처리 방식 · '+expected, plan().textContent)
    if (done) assert(result().dataset.retainResult === expected, '발행 기록의 처리 방식 · '+expected, result().textContent)
    if (expected === 'master') assert(plan().textContent.includes('전체 구간을 순서대로'), '전체 구간 유지 이유')
    if (expected === 'video') assert(plan().textContent.includes('원음 크기'), '소리 변경 이유')
    const el = done ? result() : plan()
    el.scrollIntoView({ block:'center' })
    await wait(120)
    const box = el.getBoundingClientRect()
    assert(box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight+1 &&
      box.left >= 0 && box.right <= innerWidth+1 && el.scrollWidth <= el.clientWidth+1,
      '안내 표시와 폭 정상', [box.width,box.height,box.top,box.bottom])
    fit('편집 배치')
  }
  const mode = (final) => final?.retained?.mode ?? 'render'
  const screen = async () => {
    await until(() => $('.program video')?.readyState >= 1 || $('.play-error'),'최종 영상 메타데이터',45000)
    const v = $('.program video')
    assert(v?.muted && v.videoWidth && Math.abs(v.duration-trace.frames/24)<0.05, '무음 모니터와 실제 영상 길이',err()||v?.duration)
    return v
  }
  if (reopen) {
    trace.output = before.final
    trace.mode = mode(before.final)
    assert(trace.frames === before.final.frames && trace.clips === before.final.count &&
      before.final.rev === rev && !before.final.origin, '다시 연 최종본과 저장판 일치')
    await panel('출력')
    await verifyPanel(trace.mode,true)
    if (kind === 'send') {
      const button = $('[data-produce="portable"]')
      button.scrollIntoView({ block:'center' })
      await click(button)
      await until(() => $('[data-pack="ready"]'), '재인계 점검 완료')
      const boxes = all('[data-pack="language"]')
      assert(boxes.length===3 && boxes.every(box=>!box.checked), '현재 세 언어 선택 가능')
      for (const box of boxes) await click(box)
      await snap('sending')
      const t = performance.now()
      await click('[data-pack="submit"]')
      await until(() => !$('[data-pack="close"]') && !$('.production-bar .busy'), '인계 완료',60000)
      const delivery = await cut('latest')
      trace.sendMs = Math.round(performance.now()-t)
      trace.portable = delivery.portable
      assert(delivery.portable?.bundle.final.hash === before.final.hash &&
        delivery.portable.bundle.languages.length === 3 && same(delivery.final,before.final),
        '재인계에 새 발행본과 자막 세 언어 사용',err())
      return
    }
    await press('최종','.monitor-head')
    const v = await screen()
    const start = performance.now()
    await seek(trace.frames-1)
    await until(() => !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime*24-trace.frames+1)<1.1 &&
      frame()===trace.frames-1, '최종 영상의 마지막 프레임',60000)
    trace.seekMs = Math.round(performance.now()-start)
    trace.endTime = v.currentTime
    await verifyPanel(trace.mode,true)
    await snap('reopen')
    if (before.final.captions.length === 2) {
      const label = all('.assembly-dock label').find(n=>n.innerText.includes('입력한 자막을 영상에 입히기'))
      await click(label.querySelector('input'))
      await until(() => plan()?.dataset.retainPlan === 'render', '미저장 편집 예상 갱신')
      assert(result()?.dataset.retainResult === 'master', '직전 발행과 다음 예상 구분')
      await snap('changed')
      await click(label.querySelector('input'))
    }
    return unchanged()
  }

  const expected = ['audio','sound'].includes(kind) ? 'video' :
    ['trim','burn'].includes(kind) ? 'render' : 'master'
  if (kind === 'split') {
    await seek(12)
    await key('KeyS','s',false)
    await until(()=>all('.video-track').length===6,'첫 컷 분할')
    await panel('자막')
    await write('select[aria-label="자막 선택"]',String(timeline.cues.findIndex(c=>c.lang==='ko')))
    await write('textarea[aria-label="자막 문구"]','인계 후 수정')
    await press('자막 적용','.cue-editor')
  } else if (kind === 'long') {
    await seek(21600)
    await panel('자막')
    await press('자막 추가')
    await write('input[aria-label="자막 시작 프레임"]','21600')
    await write('input[aria-label="자막 끝 프레임"]','21648')
    await write('textarea[aria-label="자막 문구"]','중간 점검')
    await press('자막 적용','.cue-editor')
  } else if (expected === 'video') {
    await seek(kind==='sound' ? 21600 : 56)
    await panel('편집')
    await press('원음 끄기','.assembly-dock')
  } else if (kind === 'trim') {
    await panel('편집')
    await write('input[aria-label="시작"]','1')
    $('input[aria-label="시작"]').blur()
  }
  await panel('출력')
  if (kind === 'burn') {
    const check = all('.assembly-dock label').find(n=>n.innerText.includes('입력한 자막을 영상에 입히기'))
    await click(check.querySelector('input'))
  }
  await verifyPanel(expected,false)
  await snap('plan')
  await save()
  const doc = (await load()).doc
  const t = doc.value.timeline
  summary(doc)
  if (kind==='split') assert(t.clips.length===6 && t.clips[0].end===12 && t.clips[1].start===12 &&
    t.cues.some(c=>c.text==='인계 후 수정'), '12프레임 분할과 자막 한 구간 수정')
  if (kind==='long') assert(t.clips.length===301 && t.cues.length===1 && t.cues[0].start===21600 &&
    t.cues[0].end===21648 && t.cues[0].text==='중간 점검', '장편 중간 자막 추가')
  if (expected==='video') assert(t.clips[kind==='sound'?150:2].volume===0 &&
    t.clips.filter(c=>c.volume===0).length===1, '선택한 한 컷 음소거')
  if (kind==='burn') assert(t.burn,'자막 입히기 켜짐')
  if (kind==='trim') assert(trace.frames===167 && t.clips[0].start===1,'앞 1프레임 제거')
  const output = async () => {
    const button = $('[data-produce="final"]')
    button.scrollIntoView({block:'center'})
    const start = performance.now()
    await click(button)
    if (kind==='cancel') {
      await until(() => $('.production-bar .busy'),'장편 작업 시작')
      await wait(1250)
      await press('중단','.source-row')
    }
    await idle(275000)
    trace.renderMs = Math.round(performance.now()-start)
    if (kind==='cancel') {
      assert(/중지|중단/.test(err()), '중단 결과 안내',err())
      await snap('stopped')
      await unchanged()
      return
    }
    const current = await cut('latest')
    const f = current.final
    assert(f && !err(), '최종 저장 완료', err())
    assert(!current.listen && !current.verify && !current.evidence && !current.portable,
      '청취·전사·소명·인계 기록 승계 없음')
    assert(mode(f)===expected && f.rev===doc.rev && f.frames===trace.frames && f.count===trace.clips &&
      !f.origin && f.burn===t.burn, '예상과 실제 처리·구간 일치', mode(f))
    if (expected!=='render') assert(f.retained.source===source.id &&
      /^[a-f0-9]{64}$/.test(f.retained.archive) &&
      (f.hash===f.retained.sha256)===(expected==='master'), '영상 지문과 등록 출처')
    await dismiss()
    await screen()
    await verifyPanel(expected,true)
    trace.output = f
    trace.mode = mode(f)
  }
  await output()
  if (kind==='cancel') return
  if (kind==='repeat') {
    trace.first = trace.output
    const inspection = await cut('inspect_portable',{rev:doc.rev})
    const delivery = await cut('produce',{action:'portable',rev:doc.rev,approved:true,hash:inspection.options[0].token})
    assert(!!delivery.portable,'직전 발행본 인계')
    await output()
    assert(trace.first.hash===trace.output.hash && trace.first.file!==trace.output.file, '같은 지문도 다른 출력 폴더')
  }
  await snap('saved')
  const after = await load()
  assert(same(after.doc, doc) && same(after.versions,original.versions),'발행 전후 편집판과 검수 이력 보존')
}
