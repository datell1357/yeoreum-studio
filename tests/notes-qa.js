// Only compiled into the non-activating app-qa binary. Each run has a private workspace.
window.reviewNotesTest = async function ({
  scenario, trace, assert, until, refuse, load, query, go, cut, take, panel, size, snap, click, write,
  $, all, fit, frame, matchingBoard, setEdit, output,
}) {
  const state = await load()
  const { rev, value: { timeline } } = state.doc
  const kind = scenario.slice('editnote'.length)
  const t = () => performance.now()
  const find = k => '[data-note="' + k + '"]'
  const get = k => $(find(k))
  const can = k => !!get(k) && !get(k).matches(':disabled')
  const act = async k => {
    await until(() => can(k), '조작 가능 · ' + k, 30000)
    await click(get(k))
  }
  const read = (r = rev) => cut('review_board', { rev: r })
  const first = await read()
  const { current, editions, notes, cursor } = first
  if (kind==='inactive') {
    assert(!current && !editions.length && notes[0].status==='recheck','다른 편집 저장 뒤 메모 재확인')
    await enter()
    await act('open')
    await until(()=>get('item') && $('.rn-body')?.textContent===notes[0].text,'미발행 상태에서 메모 열람')
    assert(!can('new') && !can('save') && !can('resolve') && !can('jump') && !get('ready'),'읽기 전용 상태')
    await snap('readonly')
    await act('close')
    return
  }
  const prior = editions.find(e => e.id !== current.id)
  const ref = ({id, hash}) => ({id, hash})
  assert(current && prior && current.id > prior.id, '현재와 이전 최종 발행본 확인')
  Object.assign(trace, {rev, current, prior, cursor, probes: []})
  const pair = { rev, current:ref(current), source:ref(prior) }
  const scope = { ...pair, start:0, end:prior.frames-1 }
  const text = '두 번째 대사가 끝나는 지점에서 소리가 끊기는지 확인해 주세요.'
  const edited = '두 번째 대사가 끝난 뒤 자막을 한 박자 더 남겨 주세요.'
  const draft = { ...pair, cursor, start:84, end:100, category:'sound', text }
  const add = (params={}) => cut('review_add', {...draft,...params})
  const update = (board, action, params={}) => cut('review_update', {
    rev, id:board.notes[0].id, current:ref(board.current), cursor:board.cursor, change:{action}, ...params,
  })
  const unchanged = async () => {
    const saved = await load()
    assert(JSON.stringify(saved.doc) === JSON.stringify(state.doc), '저장된 편집 유지')
    assert(JSON.stringify(saved.delivery) === JSON.stringify(state.delivery), '기존 발행 표시 유지')
  }
  async function probe(index, params={}) {
    const req = {...scope,index,...params}
    const {sourceImage,currentImage,...result} = await cut('review_frame',req)
    assert(result.index === index && sourceImage.startsWith('data:image/') &&
      (result.currentIndex === null ? currentImage === null : currentImage?.startsWith('data:image/')),
      '원본과 대응 위치의 정지 화면 · ' + index)
    assert(Object.values(result.counts).reduce((a,b)=>a+b,0) === req.end-req.start+1,'구간 수 합계 검산')
    trace.probes.push({...req,...result})
    return result
  }
  async function enter(w=1280,h=800) {
    await size(w,h)
    await go(6)
    await panel('출력')
    await until(() => can('open'), '검토 메모 사용 가능')
    get('open').scrollIntoView({block:'center'})
    get('open').focus()
  }
  if (kind === 'dirty') {
    await enter()
    const burn = all('.assembly-dock input[type=checkbox]').find(e => e.closest('label')?.textContent.includes('입히기'))
    await click(burn)
    assert(!can('open') && !get('close') && !$('.save-production').disabled,'저장 전 메모 진입 방지')
    return unchanged()
  }
  if (kind === 'guard') {
    const wrong={id:prior.id,hash:'0'.repeat(64)}
    for (const fields of [
      {start:-1},{start:2.5},{start:101},{end:prior.frames},{cursor:1},{rev:rev-1},
      {category:'file'},{text:' '},{text:'가'.repeat(501)},{text:'암호=예시'},{text:'가\t나'},
      {source:wrong},{current:ref(prior)},{source:{...ref(prior),file:'x'}},{path:'x'},{approved:true},
    ]) await refuse(()=>add(fields),'비정상 등록 거부 · '+Object.keys(fields)[0])
    for (const fields of [{index:prior.frames},{index:84,start:85},{index:84,end:83},{index:84,choice:88},
      {index:146,choice:149},{index:70,choice:0},{index:70,source:wrong},{index:0,file:'x'}])
      await refuse(()=>cut('review_frame',{...scope,...fields}),'위조한 위치·경로 거부')
    assert((await read()).cursor === cursor,'잘못된 요청 기록 없음')
    const {board,id} = await add({start:0,end:0,text:'가'.repeat(500)})
    assert(board.notes[0].id === id && board.notes[0].text.length===500,'500자 한 프레임 등록')
    for (const fields of [{id:0},{cursor},{start:1},{source:wrong},{change:{action:'resolve',text:'x'}},
      {change:{action:'edit',category:'sound',text:' '}},{change:{action:'reopen'}}])
      await refuse(()=>update(board,'resolve',fields),'잘못된 변경 거부')
    const done=(await update(board,'resolve')).board
    await refuse(()=>update(done,'resolve'),'중복 해결 차단')
    const fixed=(await update(done,'edit',{change:{action:'edit',category:'captions',text:edited}})).board
    assert(fixed.notes[0].status==='open' && fixed.notes[0].resolved===null,'수정 후 미해결')
    const next=(await add({cursor:fixed.cursor,source:pair.current,start:0,end:0})).board
    assert(next.notes.length===2 && next.notes[1].id===id && next.notes[1].text===edited &&
      next.notes[0].source.id===current.id,'새 메모와 수정된 이전 메모 구분')
    return unchanged()
  }
  if (kind === 'race') {
    const events=await Promise.allSettled([add(),add({text:edited})])
    assert(events.filter(x=>x.status==='fulfilled').length===1,'동시 등록 2건 중 1건만 기록')
    const board=await read()
    assert(board.notes.length===1,'경합 후 단일 메모')
    await refuse(()=>add(),'등록 재전송 거부')
    const done=(await update(board,'resolve')).board
    await refuse(()=>update(board,'edit',{change:{action:'edit',category:'picture',text:'이전 입력'}}),'다른 창의 수정 거부')
    const newer=await setEdit(await matchingBoard(),{...timeline,burn:!timeline.burn})
    await refuse(()=>read(),'저장 전 목록 거부')
    await refuse(()=>update(done,'reopen'),'저장 전 변경 거부')
    const inactive=await read(newer)
    assert(inactive.current===null && inactive.notes[0].status==='recheck' && inactive.cursor===done.cursor,
      '미발행 편집으로 전환 후 목록 유지')
    return
  }
  if (kind === 'unlock') {
    const {board}=await add()
    const id=timeline.clips[0].take
    const {hash}=await take('inspect',{id})
    await take('lock',{id,hash,approved:true,locked:false})
    await refuse(()=>cut('review_frame',{...scope,index:84}),'잠금 해제 후 재조회 차단')
    await refuse(()=>update(board,'resolve'),'잠금 해제 후 해결 차단')
    assert((await load()).doc.rev===rev,'잠금 해제 뒤 편집 보존')
    return
  }
  if (kind === 'seed') {
    assert((await add()).board.notes.length===1,'손상 전 기준판 메모 작성')
    return unchanged()
  }
  if (kind === 'bad') {
    await refuse(()=>cut('review_frame',{...scope,index:84}),'손상된 판 화면 거부')
    await refuse(()=>add(),'손상된 판 등록 거부')
    await refuse(()=>update(first,'resolve'),'손상된 판 해결 거부')
    await enter()
    await act('open')
    await act('item')
    await until(()=>get('error'),'기준판 오류 안내')
    assert(!get('ready') && !can('jump') && !can('resolve') && !can('save'),'이전 화면·기록·이동 사용 불가')
    await snap('damaged')
    return unchanged()
  }
  if (kind === 'release') {
    const {board}=await add()
    const done=(await update(board,'resolve')).board
    assert(done.notes[0].resolved===current.id,'해결 시 발행 번호 기록')
    await output(rev)
    const next=await read()
    assert(next.current.id>current.id && next.notes[0].status==='recheck','같은 편집 재발행 후 재확인')
    await refuse(()=>update(done,'reopen'),'같은 편집 번호의 오래된 요청 거부')
    const row=(await cut('restore_options',{rev})).items.find(e=>e.id===prior.id)
    const saved=await cut('restore_edit',{rev,...ref(row),stamp:row.stamp,scope:'all',result:row.stamp,approved:true})
    const inactive=await read(saved.rev)
    assert(inactive.current===null && inactive.notes.length===1 && inactive.notes[0].status==='recheck','복원 뒤 메모만 유지')
    await refuse(()=>update(next,'resolve',{rev:saved.rev}),'미발행 판 해결 거부')
    await refuse(()=>add({rev:saved.rev,cursor:inactive.cursor}),'미발행 판 등록 거부')
    await cut('redeliver',{rev:saved.rev,...ref(row),approved:true})
    const last=await read(saved.rev)
    assert(last.current.id>next.current.id && last.notes[0].status==='recheck' && last.cursor===done.cursor,
      '기존 발행본 재납품 뒤 자동 해결 없음')
    trace.sequence=[current.id,next.current.id,null,last.current.id]
    return
  }
  if (kind === 'persist') {
    assert(notes.length===1 && notes[0].status==='recheck' && notes[0].text===text,'재실행 후 재확인 메모 조회')
    const source=notes[0].source
    const again=await probe(84,{source,start:84,end:100})
    assert(again.currentIndex===84 && again.counts.same===17,'같은 편집판 재납품 위치')
    await enter()
    await act('open')
    await until(()=>can('item'),'재확인 목록')
    await write(find('filter'),'recheck')
    await act('item')
    await until(()=>can('resolve') && get('ready')?.dataset.current==='84','재확인 위치')
    await snap('recheck')
    await act('resolve')
    await until(()=>get('item')?.dataset.status==='done','재확인 수동 해결')
    await act('close')
    const done=await read()
    assert(done.notes[0].status==='done' && done.notes[0].resolved===current.id,'재확인 완료')
    await query({op:'schedule',request:{kind:'folder'}})
    await output(rev,'evidence')
    return
  }
  if (kind === 'legacy') {
    const old=await probe(84)
    assert(old.counts.same===prior.frames && old.currentIndex===84,'동일 지문의 구형 발행본 일치')
    const {board}=await add()
    assert(board.notes[0].source.id===prior.id,'구형 기록에서 원래 번호 유지')
    return unchanged()
  }
  if (kind === 'map') {
    const result=await probe(0)
    const report=await cut('compare_edits',{rev,current:pair.current,prior:pair.source,aligned:true})
    assert(report.edits.length===report.frames && report.reasons.length===report.frames,'이전 편집 기록 비교 정상')
    const {same,moved,missing,repeated}=result.counts
    if (current.frames!==prior.frames) {
      assert(missing===prior.frames && result.currentIndex===null,'공통 원본 없음')
      await enter()
      await act('open')
      await until(()=>can('select'),'발행판 고르기')
      await write(find('select'),String(prior.id))
      await until(()=>get('ready')?.dataset.current==='','대응하는 프레임 없음')
      assert(!can('jump') && !get('present'),'대응 없을 때 이동과 영상 없음')
      await snap('missing')
    } else if (timeline.overlays?.length) {
      assert(same===prior.frames && report.edits.some(Boolean),'효과가 달라진 동일 원본')
      await probe(85)
    } else {
      assert(same===118 && moved===22 && missing===12 && repeated===12,'같은 길이의 교체와 반복')
      await probe(70)
      await probe(146)
    }
    return unchanged()
  }
  const long = kind==='long'
  const fresh = kind!=='back'
  const ready = (index, dest) => {
    const at=get('ready')?.dataset
    return !!at && at.index===String(index) && at.current===String(dest??'') &&
      get('original')?.naturalWidth>0 && (dest==null ? !get('present') : get('present')?.naturalWidth>0)
  }
  const shown = (i,j)=>until(()=>ready(i,j),'영상 '+i+' → '+j,45000)
  const type = (k,value)=>write(find(k),String(value))
  const mark = status => get('item')?.dataset.status===status
  function timed(k, test, input) {
    const node=get(k)
    assert(can(k),'활성 · '+k)
    return new Promise((resolve,reject)=>{
      const watcher=new MutationObserver(()=>{
        if (!test() && !get('error')) return
        watcher.disconnect()
        clearTimeout(limit)
        if (test()) resolve(Math.round(t()-start))
        else reject(Error(get('error')?.textContent))
      })
      const limit=setTimeout(()=>{
        watcher.disconnect()
        reject(Error('응답 대기 · '+k+' · '+JSON.stringify(get('ready')?.dataset)))
      },60000)
      watcher.observe(document.body,{subtree:true,childList:true,attributes:true})
      const start=t()
      if (input===undefined) node.click()
      else void type(k,input)
    })
  }
  async function capture(label) {
    await snap(label)
    const areas=all('.review-notes, .rn-pair, .rn-transport, .rn-detail, [data-note="original"], [data-note="present"], [data-note="jump"], [data-note="save"], [data-note="resolve"]')
    const boxes=areas.map(el=>{
      const {top,left,right,bottom}=el.getBoundingClientRect()
      return [el.dataset.note||el.className, Math.round(left),Math.round(top),Math.round(innerWidth-right),
        Math.round(innerHeight-bottom),el.scrollWidth-el.clientWidth]
    })
    ;(trace.areas??=[]).push({label,boxes,w:innerWidth,h:innerHeight})
    assert(areas.length>=6 && boxes.every(([,l,a,r,b,x])=>Math.min(l,a,r,b)>=0 && x<=1),'비교 영상과 조작부 화면 안 표시',boxes)
  }
  await enter(...(fresh&&!long?[1280,800]:[1440,900]))
  const initial=frame()
  trace.openMs=await timed('open',()=>ready(initial,initial))
  assert(!can('save') && Number(get('select').value)===current.id,'현재 최종본과 빈 입력에서 시작')
  if (kind==='langs') {
    await type('select',prior.id)
    await type('end',prior.frames-1)
    for(const [i,lang] of [[24,'ja'],[25,'ja'],[26,'ja'],[48,'ko'],[90,'en']]) {
      await type('index',i)
      await shown(i,i)
      const {sourceCaptions:a,currentCaptions:b}=await probe(i)
      assert(!!a[lang]===(i!==26) && !!b[lang]===(i!==25 && i!==26),'두 발행본 자막 시각 경계 · '+lang+' '+i)
      const panels=all('.rn-pair .rn-captions')
      assert(panels.length===2 && [a,b].every((values,n)=>['ko','en','ja'].every(
        key=>panels[n].querySelector('dd[lang="'+key+'"]').textContent===(values[key] || '자막 없음')
      )),'두 판의 세 언어 자막과 실제 표시 일치 · '+i)
      if (i===25) await capture('boundary')
    }
    await act('close')
    return unchanged()
  }
  if (fresh) {
    assert(!notes.length,'검증 시작 전 메모 없음')
    await type('select',prior.id)
    await type('end',prior.frames-1)
    await shown(0,long?null:0)
    if (long) {
      trace.seekMs=await timed('index',()=>ready(37,null),37)
      assert(get('choice').options.length===302 && !can('jump'),'301개 후보 중 자동 선택 없음')
      await capture('multiple')
      const multiple=await probe(37)
      assert(multiple.matches.length===301 && multiple.counts.repeated===43200,'장편 전체 구간 반복')
      const self=await probe(37,{source:pair.current,end:current.frames-1})
      assert(self.counts.same===43212,'같은 지문의 반복 장면 제자리 유지')
      await type('text','중간에 추가한 장면의 시작 위치를 확인해 주세요.')
    } else {
      trace.seekMs=await timed('index',()=>ready(70,null),70)
      assert(!get('choice') && !can('jump'),'삭제 위치의 대체 장면 없음')
      await type('index',146)
      await shown(146,null)
      assert(!can('jump') && [...get('choice').options].map(o=>o.value).join()===",44,150",'두 후보 자동 선택 방지')
      await type('choice',150)
      await shown(146,150)
      assert(can('jump'),'수동 선택 뒤 이동 가능')
      await type('start',84)
      await type('end',100)
      await shown(84,88)
      await type('category','sound')
      await type('text',text)
      await act('close')
      assert(get('text')?.value===text && get('error') && document.activeElement===get('text'),'미저장 메모 보호')
      await type('text',text+' ')
      await capture('writing')
    }
    trace.saveMs=await timed('save',()=>mark('open') && !get('save'))
    const saved=await read()
    const item=saved.notes[0]
    assert(saved.notes.length===1 && item.source.id===prior.id && item.status==='open' &&
      item.start===(long?0:84) && item.end===(long?43199:100),'원래 구간 저장')
    if (long) {
      await shown(0,null)
      await type('index',37)
      await shown(37,null)
      await type('choice',21600)
      await shown(37,21600)
      await capture('selected')
      const choice=await probe(37,{choice:21600})
      assert(choice.currentIndex===21600,'장편의 삽입 위치 선택')
      await act('jump')
      await until(()=>frame()===21600 && !get('close'),'장편 타임라인 21600번으로 이동')
    } else {
      await shown(84,88)
      assert(item.category==='sound' && item.text===text,'분류 및 내용 보존')
      await act('close')
      await until(()=>document.activeElement===get('open'),'원래 버튼으로 초점 복귀')
      const moved=await probe(84)
      const {same,missing,repeated}=moved.counts
      assert(moved.currentIndex===88 && same===44 && moved.counts.moved===100 && missing===8 && repeated===12,
        '삽입·삭제·반복 분류와 이동 일치')
      await probe(70)
      await probe(146)
      await probe(146,{choice:150})
    }
  } else {
    assert(notes.length===1 && notes[0].text===text && mark('open'),'재실행 후 메모 복구')
    await type('search','존재하지 않는 요청')
    assert(!get('item') && get('empty'),'검색 결과 없음')
    await type('search','대사')
    await type('filter','done')
    assert(!get('item'),'해결 전 필터 제외')
    await type('filter','open')
    trace.seekMs=await timed('item',()=>ready(84,88))
    assert(!can('select') && !can('start') && !can('end'),'기준판과 구간 고정')
    const arrow=new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',bubbles:true,cancelable:true})
    get('item').dispatchEvent(arrow)
    await shown(85,89)
    assert(arrow.defaultPrevented && frame()===initial,'방향키 검토 이동과 타임라인 분리')
    await act('edit')
    await type('category','captions')
    await type('text',edited)
    await act('new')
    assert(get('text').value===edited && get('error'),'미저장 상태에서 전환 보호')
    await type('text',edited+' ')
    trace.saveMs=await timed('save',()=>mark('open') && !get('save') && get('item').textContent.includes('자막'))
    await shown(85,89)
    assert(ready(85,89),'수정 후 검토 중이던 프레임 유지')
    await act('resolve')
    await until(()=>mark('done') && can('reopen'),'직접 해결 처리')
    const done=await read()
    assert(done.notes[0].resolved===current.id && done.notes[0].text===edited && done.notes[0].category==='captions','현재 발행 번호·수정 반영')
    await capture('resolved')
    await act('reopen')
    await until(()=>mark('open') && can('resolve'),'다시 열기')
    assert((await read()).notes[0].resolved===null,'해결 표시 해제')
    await act('reload')
    await until(()=>mark('open') && can('item'),'다시 읽기')
    await act('item')
    await shown(84,88)
    await capture('review')
    await act('jump')
    await until(()=>frame()===88 && !get('close'),'현재 편집의 88번으로 복귀')
    fit('타임라인 배치')
    await probe(84,{start:84,end:100})
  }
  trace.landing=frame()
  return unchanged()
}
