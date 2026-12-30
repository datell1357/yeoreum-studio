// Native off-screen tests. The runner supplies isolated, writable copies only.
window.receiveTest = async function ({
  scenario, trace, assert, until, refuse, load, go, cut, panel, size, snap, click,
  $, all, wait, fit, frame, seek, press, write, key, save, render, err, dismiss,
}) {
  const kind = scenario.slice('editget'.length)
  if (!(await load()).doc && kind==='make') {
    await size(1280,800)
    await go(6)
    await until(()=>$('[data-receive="save"]:enabled'),'새 회차 작업판 저장')
    assert($('[data-receive="open"]').disabled,'저장 전 불러오기 차단')
    await click('[data-receive="save"]')
    await until(()=>$('[data-receive="open"]:enabled'),'빈 작업판 저장 완료')
    await dismiss()
    trace.fresh=true
  }
  const { doc, versions } = await load()
  const { rev, value:{ timeline } } = doc
  const name = '받은파일.otioz'
  const same = (a,b) => JSON.stringify(a)===JSON.stringify(b)
  const get = k => $('[data-receive="'+k+'"]')
  const inspect = (fields={}) => cut('inspect_received',{name,rev,...fields})
  const commit = (token, fields={}) => cut('receive_edit',{rev,token,name,approved:true,...fields})
  const original = await cut('catalog')
  const baseline = await cut('latest')
  const retained = async () => {
    const data=await load()
    assert(same(doc,data.doc) && same(versions,data.versions),'편집판과 기존 검수 보존')
    assert(same(original, await cut('catalog')) && same(baseline,await cut('latest')),'원본과 출력 이력 보존')
  }
  const frames = t => t.clips.reduce((sum,c)=>sum+c.end-c.start,0)
  const files = await cut('receive_list')
  const reopen = ['back','render','done'].includes(kind)
  trace.rev = rev
  trace.files = files.length
  const enter=async()=>{
    await size(...(reopen ? [1440,900] : [1280,800]))
    const t=performance.now()
    await go(6)
    if(reopen) await until(()=>$('.program .monitor-head')?.innerText.includes('인계 영상') || $('.assembly-alert'),'등록한 인계 영상 조회',30000)
    trace.enterMs=Math.round(performance.now()-t)
  }
  if(kind==='guards'){
    for (const fields of [{name:'../'+name},{name:'/'+name},{name:'임의.mp4'},{name:'누락.otioz'},{rev:rev-1},{rev:rev+1},{path:name},{timeline:{}}])
      await refuse(()=>inspect(fields),'잘못된 점검 차단 · '+Object.keys(fields)[0])
    const {token}=await inspect()
    for(const fields of [{token:''},{token:undefined},{token:'0'.repeat(64)},{approved:false},{approved:undefined},{rev:rev-1},{rev:rev+1},{name:'없음.otioz'},{name:'../'+name},{path:'x'},{timeline:{}}])
      await refuse(()=>commit(token,fields),'승인·저장판·경로·본문 대조 · '+Object.keys(fields)[0])
    assert(same(files,[name,'추가파일.otioz']),'두 파일 목록')
    await refuse(()=>commit(token,{name:files[1]}),'다른 파일에 승인 재사용 차단')
    await enter()
    await click(get('open'))
    await until(()=>get('ready'),'첫 파일 점검')
    await click(get('approve'))
    const select=get('dialog').querySelector('select')
    assert(!get('commit').disabled && select.value===name,'첫 파일 승인')
    select.value=files[1]
    select.dispatchEvent(new Event('change',{bubbles:true}))
    await until(()=>get('ready')?.querySelector('h3')?.textContent===files[1],'두 번째 파일 재점검')
    assert(!get('approve').checked && get('commit').disabled,'다른 파일 선택 시 승인 초기화')
    await snap('switched')
    await click(get('cancel'))
    return retained()
  }
  if(kind==='race'){
    const {token}=await inspect()
    const results=await Promise.allSettled([commit(token),commit(token)])
    assert(results.filter(r=>r.status==='fulfilled').length===1,'동시 요청 하나만 성공')
    await refuse(()=>commit(token),'승인 재사용 차단')
    assert((await load()).doc.rev===rev+1 && (await cut('catalog')).list.length===original.list.length+1,'영상과 편집판 한 번만 등록')
    return
  }
  await enter()
  if(kind==='replace'){
    const {token}=await inspect()
    await snap('swap')
    await wait(1000)
    await refuse(()=>commit(token),'점검 후 같은 이름 파일 교체 차단')
    return retained()
  }
  if(kind==='blocked'){
    assert(timeline.clips.length>0 && !get('open')?.matches(':enabled'),'편집판에 컷이 있으면 열기 차단')
    await refuse(()=>inspect(),'기존 편집판 덮어쓰기 차단')
    return retained()
  }
  if(kind==='dirty'){
    await press('컷 추가','.source-row')
    assert(!$('.save-production').disabled && !get('open')?.matches(':enabled'),'미저장 편집 보호')
    return retained()
  }
  if(reopen){
    const {clips,cues}=timeline
    const last=clips.at(-1).end-1
    const s=original.list.find(s=>s.id===clips[0].take)
    assert(!files.length && s?.camera && s.received && clips.every(c=>c.take===s.id),'인계 파일 없는 재시작과 원본 등록',err())
    assert(!timeline.burn && clips.every(c=>c.volume===100&&!c.sound&& !c.patches.length),'혼합 소리 한 번만 사용, 다시 입히기 해제')
    trace.frames=frames(timeline)
    trace.clips=clips.length
    trace.cues=cues.length
    trace.source=s.id
    assert(s.frames===trace.frames && s.first===0,'전체 확인 구간 유지')
    if(kind==='render'){
      assert(clips.length===5 && clips[0].end>12,'재편집 시작점')
      await seek(12)
      await key('KeyS','s',false)
      await until(()=>all('.video-track').length===6,'받은 원본의 첫 컷을 두 구간으로 분할')
      await panel('자막')
      const index = cues.findIndex(c=>c.lang==='ko')
      await write('select[aria-label="자막 선택"]',String(index))
      await write('textarea[aria-label="자막 문구"]','인계 후 수정')
      await press('자막 적용','.cue-editor')
      await save()
      const next=(await load()).doc
      assert(next.rev===rev+1 && next.value.timeline.clips.length===6 &&
        next.value.timeline.clips[0].end===12 && next.value.timeline.clips[1].start===12 &&
        next.value.timeline.cues.some(c=>c.text==='인계 후 수정'),'컷 분할과 자막 수정 저장')
      await panel('출력')
      trace.output=await render('final')
      assert(trace.output.frames===trace.frames && trace.output.captions.length===3,'재출력 길이와 세 언어 유지')
      await snap('rendered')
      return
    }
    if(kind==='done') {
      assert(clips.length===6 && cues.some(c=>c.text==='인계 후 수정') && baseline.final?.frames===trace.frames,'다시 연 편집과 최종 출력 일치')
    }
    const start=performance.now()
    await seek(last)
    await until(()=>Number($('.big-picture img')?.dataset.frame)===last && $('.big-picture img')?.naturalWidth>0,'실제 마지막 화면',60000)
    trace.seekMs=Math.round(performance.now()-start)
    assert(frame()===last && !err(),'마지막 프레임까지 탐색',err())
    await snap('reopen')
    fit('재시작 배치')
    return retained()
  }
  await until(()=>get('open') && !get('open').disabled,'인계본 열기 버튼')
  const open=async()=>{
    get('open').focus()
    const start=performance.now()
    get('open').click()
    await until(()=>get('ready') || get('error'),'점검창 응답',90000)
    assert(!!get('ready'),'점검 성공',get('error')?.textContent)
    return Math.round(performance.now()-start)
  }
  if(kind==='empty' || kind==='bad'){
    await refuse(()=>inspect(),'빈 경로·손상·링크 점검 차단')
    await click(get('open'))
    await until(()=>get('dialog') && (!files.length || get('error')),'오류 또는 빈 목록')
    await wait(160)
    assert(!get('ready') && !get('commit')?.matches(':enabled'),'사용할 수 없는 파일 승인 차단')
    await snap('unavailable')
    await click(get('cancel'))
    return retained()
  }
  assert(same(files,[name]),'전달된 OTIOZ 한 개',files)
  trace.inspectMs=await open()
  const review=async()=>{
    assert(!get('approve').checked && get('commit').disabled,'직접 확인 전 저장 차단')
    const buttons=all('[data-receive-frame]')
    assert(buttons.length===3,'처음·가운데·끝 선택')
    for(const b of buttons){
      await click(b)
      await until(()=>get('dialog')?.querySelector('img')?.naturalWidth>0,'영상 프레임 판독')
    }
    trace.previewIndices=buttons.map(n=>+n.dataset.receiveFrame)
    const box=get('dialog')
    const over=[box,...box.querySelectorAll('button,select,footer')].filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1)
    assert(!over.length,'점검창 가로 넘침 없음',over.map(n=>n.className))
    for(const k of ['commit','approve','cancel']){
      const r=get(k).getBoundingClientRect()
      assert(r.width>0 && r.height>0 && r.left>=0 && r.top>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1,'주요 조작 표시 · '+k)
    }
    await snap('inspect')
  }
  await review()
  if(kind==='make'){
    get('cancel').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}))
    await until(()=>!get('dialog'),'Esc 취소')
    assert(document.activeElement===get('open'),'취소 후 진입 버튼 초점 복귀')
    await retained()
    await open()
    assert(!get('approve').checked && get('commit').disabled,'재진입 시 승인 초기화')
  }
  await click(get('approve'))
  assert(!get('commit').disabled,'사용 확인 후 저장 허용')
  const start=performance.now()
  get('commit').click()
  if(kind==='cancel'){
    await until(()=>get('stop')?.matches(':enabled'),'가져오기 중단 버튼')
    await click(get('stop'))
    await until(()=>!get('stop') && !$('.production-bar .busy'),'중단 완료',40000)
    return retained()
  }
  await until(()=>get('error') || (!get('dialog') && !$('.production-bar .busy')),'등록 완료',180000)
  trace.saveMs=Math.round(performance.now()-start)
  assert(!get('error'),'등록 성공',get('error')?.textContent)
  const data=await load()
  const t=data.doc.value.timeline
  const catalog=await cut('catalog')
  assert(data.doc.rev===rev+1 && t?.clips?.length && same(data.versions,versions),'새 판 한 번 저장, 기존 검수 유지',err())
  const source=catalog.list.find(s=>s.id===t.clips[0].take)
  assert(catalog.list.length===original.list.length+1 && source?.received && source.camera &&
    t.clips.every((c,i)=>c.take===source.id && c.start===(i?t.clips[i-1].end:0)),'단일 인계 영상과 연속 컷')
  trace.source=source.id
  trace.frames=frames(t)
  trace.clips=t.clips.length
  trace.cues=t.cues.length
  assert(!t.burn && same(trace.previewIndices,[0,Math.floor(trace.frames/2),trace.frames-1]),'시작·가운데·끝 위치와 자막 중복 방지')
  assert(!(await cut('latest')).final,'새로 발행하지 않음')
  if(kind==='long')assert(trace.frames>=43200 && trace.clips>=300,'장편 전체 등록')
  await until(()=>$('.program .monitor-head')?.innerText.includes('인계 영상') && frame()===0,'원본 등록 반영')
  fit('첫 컷 표시')
  await snap('imported')
}
