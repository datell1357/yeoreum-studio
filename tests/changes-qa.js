// Runs exclusively in the non-activating, isolated native QA build.
window.changesTest = async function ({
  scenario, trace, assert, until, refuse, load, go, cut, take, panel, size, snap, click, write,
  $, all, wait, fit, idle, frame, matchingBoard, setEdit, output,
}) {
  const state = await load()
  const { rev, value: { timeline } } = state.doc
  const before = state.delivery.final
  const ref = ({id, hash}) => ({id, hash})
  const cue = (lang, start, end, text) => ({lang, start, end, text})
  const stamp = () => performance.now()
  const ready = (img) => img?.complete && img.naturalWidth > 0
  const select = (p) => '[data-changes="' + p + '"]'
  const get = (p) => $(select(p))
  const act = async (p) => {
    await until(() => get(p) && !get(p).disabled, '조작 가능 · ' + p)
    await click(get(p))
  }
  const start = async () => {
    await size(1280, 800)
    await go(6)
    await until(() => ready($('.paused-frame')), '최종 영상 정지 화면')
    await panel('출력')
    await until(() => get('open') && !get('open').disabled, '검사 열기')
    get('open').scrollIntoView({block:'center'})
    get('open').focus()
    await act('open')
    await until(() => get('select')?.options.length, '대조 후보')
  }
  const candidates = () => cut('change_candidates', {rev})
  if (scenario === 'editchangeprep') {
    const board = await matchingBoard()
    assert(rev === 31 && before.frames === 164, '7단계 복원판')
    // Save two real exports of the reference edit so the selector can be changed.
    const a = structuredClone(timeline)
    a.burn = false
    a.cues = [cue('ko',60,80,'나쁩니다.'), cue('en',0,1,'Start'), cue('en',163,164,'End')]
    const r = await setEdit(board, a)
    trace.baseline = await output(r)
    const reference = await cut('editions',{rev:r})
    const copy = await cut('redeliver',{rev:r,...ref(reference[0]),approved:true})
    assert(copy.final.hash === trace.baseline.hash && copy.final.file !== trace.baseline.file, '원본과 동일한 별도 판')
    const b = structuredClone(a)
    b.burn = true
    b.clips[1].script = '오늘은 날씨가 좋습니다.'
    b.clips[1].patches = [{start:20,end:68,word:'날씨가 좋습니다.',reading:'날씨가 좋습니다.',sound:null}]
    b.cues = [cue('ko',60,80,'좋습니다.'), cue('ja',79,82,'晴れ')]
    const changed = await setEdit(board, b)
    assert(!(await cut('latest')).final, '변경한 편집에 기존 발행본을 표시하지 않음')
    trace.updated = await output(changed)
    const q = await cut('change_candidates', {rev:changed})
    assert(q.current.hash === trace.updated.hash && q.choices.length === 2 && q.choices.every((s) => s.rev === r), '다른 편집의 기준판 두 건')
    assert((await cut('editions', {rev:changed})).length === 1, '그대로 납품할 수 있는 판은 현재 편집으로 제한')
    return
  }
  if (scenario === 'editchangelong') {
    const list = await cut('editions', {rev})
    assert(list.length === 1 && before.frames === 43200, '300컷 원본과 납품 이력')
    const receipt = await cut('redeliver',{rev,...ref(list[0]),approved:true})
    assert(receipt.final.hash === before.hash && receipt.final.file !== before.file, '30분 비교본 별도 발행')
    return
  }
  if (scenario === 'editchangebad' && !before) {
    await refuse(candidates, '현재 발행본이 손상된 경우 목록 거부')
    return
  }
  const rows = await candidates()
  const { current, choices } = rows
  const original = choices.find((r) => r.rev === 29) || choices.at(-1)
  assert(current.file === before.file && current.hash === before.hash && original && current.id > original.id,
    '현재 발행본과 이전 기록 식별', [current.id,original?.id])
  const request = {rev, current:ref(current), prior:ref(original)}
  Object.assign(trace, request, {frames:current.frames})
  const compare = (options = {}) => cut('compare_outputs',{...request,...options})
  const still = (index) => cut('compare_frame',{...request,index})
  if (scenario === 'editchangebad') {
    await refuse(compare, '손상된 후보의 전체 대조 거부')
    await refuse(() => still(0), '손상된 후보 정지 화면 거부')
    assert((await cut('latest')).final.file === before.file, '현재 출력과 청취 상태 보존')
    return
  }
  if (scenario === 'editchangeunlock') {
    assert((await still(0)).prior.startsWith('data:image/'),'잠금 상태 비교')
    const id = timeline.clips[0].take
    const { hash } = await take('inspect',{id})
    await take('lock',{id,hash,approved:true,locked:false})
    await refuse(candidates,'잠금 해제 후 목록 차단')
    await refuse(compare,'잠금 해제 후 검사 차단')
    await refuse(() => still(0),'잠금 해제 직전의 같은 이미지 차단')
    return
  }
  if (scenario === 'editchangestop') {
    await start()
    const t = stamp()
    await act('scan')
    await until(() => get('stop') && !get('stop').disabled, '중단 가능')
    await wait(450)
    await act('stop')
    await until(() => get('scan') && !get('scan').disabled && !get('stop'),'중단 처리',30000)
    trace.stopMs = Math.round(stamp()-t)
    trace.stopped = get('error')?.innerText || $('dialog[open]')?.innerText?.slice(-145)
    assert(!get('result') && !get('pair') && (await candidates()).current.id===current.id, '검사 중단 후 결과와 새 발행 없음',trace.stopped)
    await snap('stopped')
    return
  }
  if (scenario === 'editchangerace') {
    const board = await matchingBoard()
    const t = stamp()
    const outcome = compare().then(()=>'성공',String)
    await wait(700)
    const changed = await setEdit(board, {...timeline,burn:!timeline.burn})
    trace.saveMs = Math.round(stamp()-t)
    trace.rejected = await outcome
    trace.rejectMs = Math.round(stamp()-t)
    assert(changed===rev+1 && /바뀌었/.test(trace.rejected) && trace.rejectMs>trace.saveMs,
      '저장판 변경 감지 후 결과 폐기',trace.rejected)
    await refuse(candidates,'비교창의 이전 판 번호 거부')
    return
  }
  if (scenario === 'editchanges' && current.frames === 43200) {
    assert(choices.length===1 && current.hash===original.hash && current.file!==original.file,
      '30분 별도 납품본과 원본 선택')
    await start()
    assert(+get('select').value===original.id, '30분 기준판 기록 번호')
    const t = stamp()
    await act('scan')
    await until(() => get('result') || get('error'),'30분 전체 판독',300000)
    trace.uiMs = Math.round(stamp()-t)
    const readout = get('result')?.dataset
    assert(readout?.count==='0' && readout.ranges==='0' && +get('end').value===43199,
      '43,200프레임 전체에 영상·소리·세 언어 차이 없음',get('error')?.innerText)
    trace.changed = +readout.count
    const last = 43199
    get('seek').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}))
    await until(() => +get('pair')?.dataset.index===last && all('dialog[open] img').every(ready),
      '30분의 마지막 프레임',50000)
    trace.lastMs = Math.round(stamp()-t)-trace.uiMs
    assert(get('current').src===get('prior').src && get('current').naturalWidth>0, '마지막 두 화면 일치')
    await snap('longlast')
    await act('close')
    assert(JSON.stringify(await cut('latest'))===JSON.stringify(state.delivery),'30분 최종 출력 상태 보존')
    return
  }
  const different = rev > 31
  assert(current.frames === 164 && current.rev === rev,'164프레임 편집 복원')
  if (different) {
    assert(choices.length===2 && choices.every((r)=>r.rev===32 && r.hash!==current.hash),'다른 편집 기준판을 재시작 후 조회')
    await refuse(() => cut('redeliver',{rev,...request.prior,approved:true}), '비교 전용 판의 납품 거부')
  } else {
    assert(original.id===82 && !choices.some((r)=>r.rev===30),'같은 편집만 허용하는 구버전 호환')
    await refuse(() => compare({prior:{...request.prior,id:85}}),'과거 다른 편집의 기록 거부')
  }
  await refuse(() => compare({rev:rev-1}), '과거 편집판 요청 거부')
  await refuse(() => compare({prior:request.current}),'한 기록을 양쪽으로 사용하지 않음')
  await refuse(() => compare({prior:{...request.prior,hash:'0'.repeat(64)}}),'기준판 지문 거부')
  await refuse(() => compare({current:{...request.current,hash:'f'.repeat(64)}}),'잘못된 현재 지문 거부')
  await refuse(() => compare({file:'override.mp4'}),'임의 경로 거부')
  await refuse(() => still(164),'마지막 프레임 초과 거부')
  const check = stamp()
  const {frames, masks} = await compare()
  trace.scanMs = Math.round(stamp()-check)
  trace.masks = masks
  const total = masks.filter(Boolean).length
  assert(frames===164 && masks.length===frames && masks.every((v)=>Number.isInteger(v)&&v>=0&&v<32),
    '전체 항목 판독', total)
  if (different) {
    assert(masks.every((v,i)=>!!(v&4)===(i>=60&&i<80) && !!(v&8)===(i===0||i===163) &&
      !!(v&16)===(i>=79&&i<82)),'한국어 20개·영어 첫끝 2개·일본어 3개')
    assert(masks.some((v)=>v&1) && masks.some((v)=>v&2), '디코딩한 실제 영상과 음성 차이')
  } else {
    assert(masks.every((v)=>v<2), '기존 대조본 음성·세 자막 일치')
  }
  const rangeCount = (mask, outside=false) => {
    const flags = masks.map((v,i)=>(v&mask) && (!outside || i<60 || i>=80))
    return [flags.filter(Boolean).length,flags.filter((v,i)=>v&&!flags[i-1]).length]
  }
  const expect = (mask, outside=false) => {
    const [n, k] = rangeCount(mask,outside)
    const r = get('result')?.dataset
    assert(n===+r?.count && k===+r?.ranges,'표시 수와 연속 구간 대조 · '+mask+(outside?' 범위 밖':' 전체'),[n,k,r?.count,r?.ranges])
  }
  const displayed = async (index) => {
    await until(() => +get('pair')?.dataset.index===index &&
      all('dialog[open] img').filter(ready).length===2, '시점 일치 · '+index)
    const pair = await still(index)
    const pics = all('dialog[open] img').map((i)=>i.src)
    assert(pics.includes(pair.current)&&pics.includes(pair.prior),'두 화면 이미지 대조 · '+index)
  }
  const layout = async (width, name) => {
    const dialog = get('select').closest('dialog')
    const rect = dialog.getBoundingClientRect()
    const bad = all('dialog[open] [data-changes]').filter((e) => {
      const r=e.getBoundingClientRect()
      return r.width && (r.left<rect.left-1 || r.right>rect.right+1 || r.top<rect.top-1 || r.bottom>rect.bottom+1)
    }).map((e)=>e.dataset.changes)
    assert(!bad.length && rect.top >= -1 && rect.bottom<=innerHeight+1 && dialog.scrollWidth<=dialog.clientWidth+1,
      '화면 안쪽 조작과 배치 '+width,bad)
    fit('편집 화면 '+width)
    await snap(name+'_'+width)
  }
  await start()
  assert(get('select').options.length===choices.length,'목록 수 일치')
  await write(select('select'),String(original.id))
  const t = stamp()
  await act('scan')
  await until(() => get('result') || get('error'),'전체 검사 결과',30000)
  trace.uiMs=Math.round(stamp()-t)
  assert(!!get('result'),'화면 검사 완료',get('error')?.innerText)
  expect(31)
  if (total) await displayed(masks.findIndex(Boolean))
  await layout(1280,total?'changes':'equal')
  if (different) {
    const editRange = async (part,n) => {
      await write(select(part),String(n))
      get(part).blur()
      await wait(90)
    }
    await editRange('end',79)
    await editRange('start',60)
    assert(+get('start').value===60 && +get('end').value===79, '수정 구간 양 끝 60~79')
    for(const [key,mask] of [['video',1],['audio',2],['ko',4],['ja',16],['en',8],['all',31]]) {
      await act(key)
      expect(mask)
    }
    await act('outside')
    expect(31,true)
    await act('ko')
    expect(4,true)
    await act('ja')
    expect(16,true)
    await act('en')
    expect(8,true)
    await displayed(0)
    await act('next')
    await displayed(163)
    assert(get('current-cue')?.textContent==='자막 없음' && get('prior-cue')?.textContent==='End','마지막 SRT 삭제 문구')
    await act('prev')
    await displayed(0)
    assert(get('current-cue')?.textContent==='자막 없음' && get('prior-cue')?.textContent==='Start','첫 SRT 삭제 문구')
    await size(1440,900)
    await layout(1440,'outside')
    const other = choices.find((c)=>c.id!==original.id)
    await write(select('select'),String(other.id))
    assert(!get('result') && !get('pair'), '후보 교체 직후 이전 검사값과 이미지 제거')
    await act('close')
    await until(()=>!get('select') && document.activeElement===get('open'), '닫기와 초점 복귀')
    await act('open')
    await until(()=>get('select')&&!get('scan')?.disabled,'비교창 다시 열기')
    assert(!get('result'),'다시 열 때 검사 전 상태')
    await write(select('select'),String(original.id))
    await act('scan')
    await until(()=>get('result'),'새 검사')
    await act('ko')
    await displayed(60)
    assert(get('current-cue')?.textContent==='좋습니다.' && get('prior-cue')?.textContent==='나쁩니다.','양쪽 SRT 본문 확인')
    const keyboard = (key) => get('seek').dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
    keyboard('ArrowRight')
    await displayed(61)
    keyboard('ArrowLeft')
    await displayed(60)
    await snap('korean')
    await act('jump')
    await until(()=>!get('select') && frame()===60,'편집기로 복귀')
    assert(frame()===60,'편집 위치 60프레임')
    await snap('resumed')
  } else {
    await act('close')
    await until(()=>!get('select') && document.activeElement===get('open'),'초점 복귀')
  }
  const after = await candidates()
  assert(after.current.id === current.id && after.choices.length===choices.length &&
    (await load()).doc.rev ===rev && JSON.stringify(await cut('latest'))===JSON.stringify(state.delivery),
    '발행·편집·검수 기록 유지')
}
