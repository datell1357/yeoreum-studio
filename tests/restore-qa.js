// The app-qa window runs off screen on a private clone. No paid or remote work.
window.restoreTest = async function ({
  scenario, trace, assert, until, refuse, load, query, go, cut, take, panel, size, snap, click, write,
  $, all, fit, frame, matchingBoard, setEdit, output,
}) {
  const state = await load()
  const { rev, value: { timeline } } = state.doc
  const kind = scenario.slice('editrestore'.length)
  const t = () => performance.now()
  const find = k => '[data-restore="' + k + '"]'
  const get = k => $(find(k))
  const act = async k => {
    await until(() => get(k) && !get(k).disabled, '조작 가능 · ' + k, 30000)
    await click(get(k))
  }
  const parts = ['picture', 'sound', 'captions']
  const scope = parts.includes(kind) ? kind : 'all'
  const options = (r = rev) => cut('restore_options', { rev: r })
  const start = t()
  const { items, current: stats, undo } = await options()
  Object.assign(trace, { rev, stats, items, undo, listMs: Math.round(t() - start) })
  const ref = ({id,hash}) => ({id,hash})
  const ids = ({id,hash,stamp}) => ({id,hash,stamp})
  const blank = async () => assert(!Object.keys(await cut('latest')).length, '이전 납품·승인 상태 해제')
  const unchanged = async () => {
    const saved = await load()
    assert(JSON.stringify(saved.doc) === JSON.stringify(state.doc), '저장된 편집 유지')
    assert(JSON.stringify(saved.delivery) === JSON.stringify(state.delivery), '기존 발행 표시 유지')
  }
  async function enter(w=1280,h=800) {
    await size(w,h)
    await go(6)
    await panel('출력')
    await until(() => get('open') && !get('open').disabled, '이전 편집 복원')
    get('open').scrollIntoView({block:'center'})
  }
  const shown = (s,i) => {
    const img = get('preview')
    return img?.complete && img.naturalWidth > 0 && img.dataset.scope === s && +img.dataset.index === i &&
      get('apply') && !get('apply').disabled
  }
  function timedClick(key, ready) {
    const button = get(key)
    assert(button && !button.disabled, '버튼 활성 · ' + key)
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        if (!ready() && !get('error')) return
        observer.disconnect()
        clearTimeout(limit)
        if (!ready()) reject(Error(get('error').textContent))
        else resolve(Math.round(t() - begin))
      })
      const limit = setTimeout(() => {
        observer.disconnect()
        reject(Error('대기 초과 · ' + key))
      }, 60000)
      observer.observe(document.body, { childList: true, attributes: true, subtree: true })
      const begin = t()
      button.click()
    })
  }
  function checkDialog() {
    const main = $('.restore-main')
    const limits = main.getBoundingClientRect()
    const measurements = all('.restore-monitor,.restore-transport,.restore-stats,.restore-settings,.restore-screen')
      .map(node => {
        const b = node.getBoundingClientRect()
        return [node.className, Math.round(b.top - limits.top), Math.round(limits.bottom - b.bottom), node.scrollWidth - node.clientWidth]
      })
    trace.visibleArea = {width:innerWidth, height:innerHeight, overflow:main.scrollHeight - main.clientHeight, measurements}
    assert(measurements.length === 5 && measurements.every(([,top,bottom,excess]) => top >= 0 && bottom >= 0 && excess <= 1) &&
      trace.visibleArea.overflow <= 1 && main.scrollWidth <= main.clientWidth + 1,'탐색·비교표 전체 표시',trace.visibleArea)
  }
  async function confirm(which, label) {
    await act(which)
    await until(() => get('confirm') && document.activeElement === get('cancel'), '취소 버튼 기본 초점')
    assert(!!get('confirm').closest('dialog[open]'), '최종 확인창 표시')
    if (label) await snap(label)
  }
  async function save() {
    const ms = await timedClick('confirm', () => !get('close'))
    await until(() => document.activeElement === get('open'), '원래 버튼에 초점 복귀')
    const saved = await load()
    assert(saved.doc.rev === rev + 1 && !saved.backupFailed, '새 편집판 한 건 저장')
    assert(frame() === 0 && $('.save-production')?.disabled, '타임라인 처음과 저장 상태 복귀', frame())
    await blank()
    return ms
  }
  if (kind === 'switch') {
    const backups = async name => (await query({op:'schedule',request:{kind:name}})).backups
    assert(rev === 34 && undo?.rev === 33 && items.length === 2 && items[0].rev === 33 &&
      items[1].rev === 32, '부분 복원한 편집에서 두 발행판 확인')
    const initial = await backups('folder')
    assert(initial.length === 1, '격리 백업의 첫 자동 저장')
    await enter()
    await act('open')
    await until(() => shown('all',0),'첫 번째 발행본')
    await act('picture')
    await until(() => shown('picture',0),'첫 번째 발행본의 화면만 선택')
    const element = get('select')
    const select = id => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(element,String(id))
      element.dispatchEvent(new Event('change',{bubbles:true}))
    }
    for (const candidate of [items[1],items[0],items[1]]) {
      select(candidate.id)
      await Promise.resolve()
      assert(get('apply').disabled && !get('preview'),'발행판 변경 즉시 이전 확인 해제')
    }
    await until(() => shown('all',0) && +get('select').value === items[1].id, '마지막으로 선택한 판과 전체 범위')
    assert(get('preview').alt.includes('32판') && get('picture').disabled && !get('sound').disabled,
      '기준판과 이미 같은 화면만 비활성')
    get('all').focus()
    get('all').dispatchEvent(new KeyboardEvent('keydown',{key:'End',code:'End',bubbles:true}))
    await until(() => shown('all',163), '끝으로 이동')
    get('all').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',code:'ArrowLeft',bubbles:true}))
    await until(() => shown('all',162), '왼쪽으로 한 프레임 이동')
    checkDialog()
    await snap('selected')
    await confirm('apply')
    trace.saveMs = await save()
    const after=await options(rev+1)
    assert(after.undo.rev===rev && (await cut('editions',{rev:rev+1})).some(r=>r.id===items[1].id),
      '복원 대상은 마지막으로 선택한 32판')
    assert((await backups('list')).length===2,'복원한 판의 자동 백업')
    await refuse(()=>cut('undo_restore',{rev:rev+1,id:undo.id,stamp:undo.stamp,approved:true}),'연속 복원 뒤 첫 복원의 취소권 거부')
    await act('open')
    await act('undo')
    await until(()=>get('confirm') && document.activeElement===get('cancel'),'직전 판 복귀 확인')
    trace.undoMs=await timedClick('confirm',()=>!get('close'))
    await until(()=>document.activeElement===get('open'),'복귀 후 초점 회복')
    const final=await load()
    assert(final.doc.rev===rev+2 && JSON.stringify(final.doc.value.timeline)===JSON.stringify(timeline),
      '연속 복원에서 가장 최근 편집으로 복귀')
    trace.backups=(await backups('list')).length
    assert(trace.backups===3 && !final.backupFailed,'복귀까지 세 번 자동 저장')
    return
  }
  if (kind === 'verify') {
    assert(rev === 34 && undo?.rev === 33 && stats.frames === 164, '부분 복원 후 재시작')
    const {current, choices} = await cut('change_candidates',{rev})
    const prior = choices.find(r => r.rev === 32)
    const request = { rev, aligned:true, current:ref(current), prior:ref(prior) }
    const quick = await cut('compare_edits',request)
    const begin = t()
    const report = await cut('compare_outputs',request)
    Object.assign(trace, request, { quick, currentFrames:current.frames, priorFrames:prior.frames,
      scanMs:Math.round(t()-begin) }, report)
    assert(report.frames === 164 && report.reasons.length === 164 && report.masks.length === 164, '164프레임 전체 판독')
    assert(JSON.stringify(quick.reasons) === JSON.stringify(report.reasons), '두 편집 판독 경로 일치')
    const missing = parts.filter((p,i) => !report.reasons.some(r => r & [7,240,8][i]))
    assert(missing.length === 1, '한 영역만 복원', missing)
    if (missing[0] === 'captions') assert(!report.masks.some(m => m & 28), '세 언어 자막 일치')
    trace.scope = missing[0]
    return
  }
  if (kind === 'empty') {
    assert(!items.length && !undo && (await cut('editions',{rev})).length > 0, '기록 없는 과거 판과 같은 편집 제외')
    await enter()
    await act('open')
    await until(() => get('empty'), '대상 없음 안내')
    assert(get('apply').disabled && !get('preview'), '빈 목록 승인 차단')
    await snap('empty')
    await act('close')
    return unchanged()
  }
  if (kind === 'dirty') {
    await enter()
    const burn = all('.assembly-dock input[type=checkbox]').find(e => e.closest('label')?.textContent.includes('입히기'))
    await click(burn)
    await until(() => get('open')?.disabled && get('error'), '저장 전 열기 차단')
    assert(!$('.save-production').disabled && !get('close'), '미저장 편집 그대로 유지')
    await snap('dirty')
    return unchanged()
  }
  if (kind === 'back') {
    const long = rev === 29
    const restored = long ? 43200 : 164
    assert(undo?.rev === rev - 1 && stats.frames === restored && undo.stats.frames === (long?43212:168),
      '재시작 후 두 편집 길이 확인')
    await blank()
    const original = (await cut('editions',{rev})).find(e => e.rev === rev - 2)
    assert(original && original.frames === restored, '과거 발행 편집 지문과 정확히 일치')
    if (!long) {
      const begin = t()
      const {final} = await cut('redeliver', {rev,...ref(original),approved:true})
      trace.deliverMs = Math.round(t()-begin)
      assert(final.origin.id === original.id && final.hash === original.hash && final.file !== original.file,
        '별도 승인으로 과거 발행본을 새 위치에 납품')
      trace.receipt = final
    }
    const request = { rev, id:undo.id, stamp:undo.stamp, approved:true }
    for (const change of [{approved:false},{id:0},{stamp:'0'.repeat(64)}])
      await refuse(() => cut('undo_restore',{...request,...change}), '잘못된 복귀 승인·대상 거부')
    await enter(1440,900)
    await act('open')
    await until(() => shown('all',0),'복귀 전 현재 선택판',60000)
    checkDialog()
    await snap('back')
    await confirm('undo','undo')
    trace.undoMs = await save()
    const again = await options(rev + 1)
    assert(!again.undo && JSON.stringify(again.current) === JSON.stringify(undo.stats), '복귀 직후 취소권 소멸')
    await refuse(() => cut('undo_restore',request), '동일 복귀 재사용 차단')
    return
  }
  const row = items[0]
  assert(row?.rev === rev - 1 && !undo && row.stamp !== state.delivery.final?.stamp, '최신 다른 편집판 선택')
  const request = {rev,...ids(row),scope}
  const preview = (changes = {}) => cut('restore_preview',{...request,index:0,...changes})
  const commit = (result, changes = {}) => cut('restore_edit',{...request,result,approved:true,...changes})
  if (kind === 'bad') {
    await refuse(() => preview(), '훼손된 기준판 미리보기 차단')
    await refuse(() => commit(row.stamp), '원본 손상 후 복원 거부')
    await enter()
    await act('open')
    await until(() => get('error'), '발행본 확인 안내')
    assert(get('apply').disabled && !get('preview'), '기준판 화면·승인 차단')
    await snap('damaged')
    return unchanged()
  }
  if (['guard','unlock','race','equal','different'].includes(kind)) {
    const plan = await preview()
    assert(plan.result === row.stamp && plan.image.startsWith('data:image/'), '복원될 편집과 실제 화면 지문')
    if (kind === 'unlock') {
      const id = timeline.clips[0].take
      const {hash} = await take('inspect',{id})
      await take('lock',{id,hash,approved:true,locked:false})
      await refuse(() => commit(plan.result), '확인 후 잠금 해제 시 저장 차단')
      await refuse(() => preview(), '잠금이 풀린 기준판 재조회 차단')
      assert((await load()).doc.rev === rev, '잠금 해제 후 편집 보존')
      return
    }
    if (kind === 'race') {
      const board = await matchingBoard()
      const newer = await setEdit(board,{...timeline,burn:!timeline.burn})
      await refuse(() => commit(plan.result),'미리보기 뒤 다른 저장 감지')
      await blank()
      const fresh = await preview({rev:newer})
      const saved = await commit(fresh.result,{rev:newer})
      const {undo} = await options(saved.rev)
      assert(saved.rev === newer+1 && undo.rev === newer,'현재 발행 없이 복원')
      const latest = await setEdit(board,{...saved.timeline,burn:!saved.timeline.burn})
      await refuse(() => cut('undo_restore',{rev:latest,id:undo.id,stamp:undo.stamp,approved:true}), '다른 저장 뒤 예전 취소권 거부')
      assert(!(await options(latest)).undo && (await load()).doc.rev===latest,'경합 후 최신판 보존')
      return
    }
    if (kind === 'different') {
      const { result } = await preview({scope:'sound'})
      await refuse(() => commit(result,{scope:'picture'}),'범위 변경 후 과거 결과 승인 차단')
      await enter()
      await act('open')
      await until(() => shown('all',0),'처음 표시')
      await act('sound')
      await write(find('index'),row.frames)
      assert(get('apply').disabled && !get('preview'), '범위 밖 이동 시 과거 정지 화면과 승인 해제')
      await write(find('index'),8)
      await until(() => shown('sound',8), '새 요청만 표시')
      await act('reload')
      await until(() => shown('all',0),'목록 재조회 초기화')
      await act('close')
      await until(() => document.activeElement === get('open'),'닫기 초점 복귀')
      return unchanged()
    }
    assert(!plan.compatible && plan.available.join() === 'all', '컷이 다르면 전체만 사용')
    if (kind === 'equal') assert(stats.frames === row.frames,'총길이만 같은 편집판')
    for (const s of parts) {
      await refuse(() => preview({scope:s}), '맞지 않는 컷의 부분 미리보기 차단 · '+s)
      await refuse(() => commit(plan.result,{scope:s}), '맞지 않는 컷의 부분 복원 차단 · '+s)
    }
    if (kind === 'guard') {
      const zero = '0'.repeat(64)
      for (const invalid of [{rev:rev-1},{id:-1},{hash:zero},{stamp:zero},{approved:false},
        {approved:undefined},{result:zero},{scope:'invalid'},{timeline},{path:'test'},{exceptions:[]}])
        await refuse(() => commit(plan.result,invalid),'복원 요청 차단 · '+Object.keys(invalid)[0])
      await refuse(() => preview({index:row.frames}),'원본 끝 다음 프레임 차단')
      const current = (await cut('editions',{rev}))[0]
      await refuse(() => preview({...ref(current),stamp:state.delivery.final.stamp}),'같은 편집 복원 차단')
    }
    return unchanged()
  }

  await enter()
  trace.openMs = await timedClick('open', () => shown('all',0))
  assert(+get('select').value === row.id && get('select').options.length === items.length, '목록의 발행 번호와 건수')
  assert(parts.every(k => get(k).disabled === (scope === 'all')), '복원할 수 있는 범위만 활성')
  if (scope !== 'all') {
    trace.scopeMs = await timedClick(scope, () => shown(scope,0))
    assert(get(scope).getAttribute('aria-pressed') === 'true','범위 선택 표시')
  }
  const position = Math.min(48, row.frames - 1)
  const seek = t()
  await write(find('index'),position)
  await until(() => shown(scope,position),'선택판 48번 프레임',60000)
  trace.seekMs = Math.round(t()-seek)
  assert(get('preview').src.startsWith('data:image/'), '기준판 실제 프레임')
  fit('복원 대화창 바깥 가로 넘침 없음')
  checkDialog()
  await snap(scope)
  await confirm('apply','prompt')
  await act('cancel')
  await until(() => !get('confirm') && document.activeElement === get('apply'), '취소 후 초점 복귀')
  await unchanged()
  await confirm('apply')
  trace.saveMs = await save()
  const after = await options(rev + 1)
  trace.after = after.current
  assert(after.undo?.rev === rev && after.undo.stamp === state.delivery.final.stamp,'직전 저장 편집과 취소 연결')
  if (scope === 'all') {
    assert(after.current.frames === row.frames && (await cut('editions',{rev:rev+1})).some(e => e.id === row.id),
      '편집과 원판 지문 일치')
    await refuse(() => commit(row.stamp),'같은 복원 재사용 차단')
  } else {
    assert(!(await cut('editions',{rev:rev+1})).length,'부분 복원은 다른 편집으로 구분')
    trace.receipt = await output(rev+1)
    assert(trace.receipt.frames === 164 && trace.receipt.hash !== row.hash,'부분 복원 결과 실제 재출력')
  }
}
