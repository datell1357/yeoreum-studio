// Run only in the non-activating, project-local app-qa build on a fresh fixture.
window.alignmentTest = async function ({
  scenario, trace, assert, until, refuse, load, go, cut, take, panel, size, snap, click, write,
  $, all, wait, fit, frame, matchingBoard, setEdit, output,
}) {
  const state = await load()
  const { rev, value: { timeline } } = state.doc
  const before = state.delivery.final
  const cue = (lang, start, end, text) => ({lang, start, end, text})
  const mode = scenario.slice('editalign'.length)
  if (['mix','short','ends','equal','none'].includes(mode)) {
    assert(rev===31 && before.frames===164, '복원한 164프레임')
    const board = await matchingBoard()
    const [a,b,c] = timeline.clips
    const trim = (clip,start,end) => ({...clip,start,end})
    const plan = (clips,cues) => ({...timeline,clips,cues,burn:false})
    const first = cue('en',0,1,'Start')
    const base = mode==='none' ? plan([a],[first]) : plan([a,b,c],[
      first, cue('ko',66,74,'삭제 예정'), cue('ko',84,104,'수정 전'),
      cue('en',136,144,'Post office'), cue('ja',160,164,'晴れ'),
    ])
    const r = await setEdit(board,base)
    trace.baseline = await output(r)
    const variants = {
      mix: plan([a,trim(c,30,42),trim(b,0,22),trim(b,30,72),c],[
        first, cue('ko',44,56,'삽입 부분'), cue('ko',88,108,'수정 후'),
        cue('en',140,148,'Post office'), cue('ja',164,167,'晴れ'),
      ]),
      short: plan([trim(a,24,56),b,trim(c,0,40)],[cue('ko',54,62,'삭제 예정')]),
      ends: plan([trim(c,10,16),a,b,c,trim(a,12,18)],[cue('en',6,7,'Start')]),
      equal: plan([a,trim(c,30,42),trim(b,0,22),trim(b,34,72),c],[first]),
      none: plan([b],[cue('ko',0,72,'새 장면')]),
    }
    const next = await setEdit(board,variants[mode])
    assert(!(await cut('latest')).final, '편집 후 이전 발행본 해제')
    trace.updated = await output(next)
    const rows = await cut('change_candidates',{rev:next})
    assert(rows.choices.length===1 && rows.choices[0].rev===r && rows.choices[0].frames===trace.baseline.frames &&
      rows.current.rev===next && rows.current.frames===trace.updated.frames,'발행 길이와 회차별 후보')
    return
  }

  if (mode==='insert') {
    assert(before.frames===43200 && timeline.clips.length===300 && !timeline.cues.length,
      '반복 300컷 기준판')
    const board=await matchingBoard()
    const clips=timeline.clips.slice()
    clips.splice(150,0,{...clips[0],start:37,end:49})
    const next=await setEdit(board,{...timeline,clips})
    trace.updated=await output(next)
    assert(trace.updated.frames===43212 && trace.updated.hash!==before.hash,'12프레임을 넣은 실제 301컷 발행')
    return
  }
  const long = ['long','stop','race','stretch'].includes(mode)
  const candidates = () => cut('change_candidates',{rev})
  if (mode==='bad' && !before) {
    await refuse(candidates,'훼손된 현재 최종본 거부')
    return
  }
  const {current,choices} = await candidates()
  const prior = choices[0]
  const ref = ({id,hash})=>({id,hash})
  assert(before && before.hash===current.hash && choices.length===1 && prior.id<current.id,'재시작 후 정확한 발행 기록 선택')
  const request = {rev,current:ref(current),prior:ref(prior),aligned:true}
  Object.assign(trace,request,{currentFrames:current.frames,priorFrames:prior.frames})
  const compare = (p={})=>cut('compare_outputs',{...request,...p})
  const still = (index,p={})=>cut('compare_frame',{...request,index,...p})
  const get = (key) => $('[data-changes="' + key + '"]')
  const act = async key => {
    await until(()=>get(key) && !get(key).disabled,'조작 · '+key,30000)
    await click(get(key))
  }
  const ready = (img) => img?.complete && img.naturalWidth>0
  const open = async () => {
    await size(1280,800)
    await go(6)
    await until(()=>ready($('.paused-frame')),'현재 출력 정지 화면',20000)
    await panel('출력')
    await until(()=>get('open') && !get('open').disabled,'비교 가능')
    get('open').scrollIntoView({block:'center'})
    await act('open')
    await until(()=>get('select')?.options.length,'목록',30000)
    assert(+get('select').value===prior.id,'기준판 번호 확인')
  }
  if (mode==='bad') {
    await refuse(compare,'손상된 기준판 검사 차단')
    await refuse(()=>still(44),'기준 화면이 없는 위치라도 훼손은 차단')
    await open()
    await act('scan')
    await until(()=>get('error'),'오류 안내')
    assert(!get('result') && !get('pair'),'실패한 화면에서 이전 결과 없음')
    await snap('blocked')
    return
  }
  if (mode==='unlock') {
    const id=timeline.clips[0].take
    assert((await still(44)).prior===null,'잠금 해제 전 원본 대응')
    const {hash}=await take('inspect',{id})
    await take('lock',{id,hash,approved:true,locked:false})
    await refuse(candidates,'잠금 해제 후 목록 거부')
    await refuse(compare,'승인 상태 변경 후 거부')
    await refuse(()=>still(44),'잠금이 바뀐 뒤 이전 화면 거부')
    return
  }
  if (!long) {
    assert(current.rev===33 && prior.rev===32,'두 편집판 모두 보존')
    assert((await cut('editions',{rev})).length===1,'비교 후보를 납품 후보와 분리')
    await refuse(()=>cut('redeliver',{rev,...ref(prior),approved:true}),'다른 편집판 납품 거부')
    await refuse(()=>compare({rev:rev-1}),'오래된 편집 번호 거부')
    await refuse(()=>compare({prior:ref(current)}),'자기 자신과 대조 거부')
    await refuse(()=>compare({prior:{id:prior.id,hash:'0'.repeat(64)}}),'잘못된 지문 거부')
    await refuse(()=>compare({spans:[]}),'외부 대응표 주입 거부')
    await refuse(()=>still(0,{priorIndex:0}),'임의의 기준 프레임 거부')
    if (current.frames!==prior.frames) {
      await refuse(()=>compare({aligned:false}),'길이가 다를 때 같은 시점 비교 거부')
      await refuse(()=>still(0,{aligned:false}),'길이가 다를 때 같은 시점 사진 거부')
    }
  }
  const clock = ()=>performance.now()
  if (mode==='race') {
    const board=await matchingBoard()
    const start=clock()
    const reading=compare().then(()=>'성공',String)
    await wait(800)
    const changed=await setEdit(board,{...timeline,burn:!timeline.burn})
    trace.saveMs=Math.round(clock()-start)
    trace.rejected=await reading
    trace.rejectMs=Math.round(clock()-start)
    assert(changed===rev+1 && /바뀌었/.test(trace.rejected),'검사 중 편집 저장 후 결과 폐기',trace.rejected)
    await refuse(candidates,'이전 편집 번호 거부')
    return
  }
  const key = code => get('seek').dispatchEvent(new KeyboardEvent('keydown',{key:code,bubbles:true,cancelable:true}))
  async function at(index,a,b) {
    const text = n=>n==null ? '' : String(n)
    await until(()=>+get('pair')?.dataset.index===index,'대조 위치 '+index,25000)
    const data=get('pair').dataset
    assert(data.current===text(a) && data.prior===text(b),'실제 위치 '+text(a)+' / '+text(b),[data.current,data.prior])
    for(const [side,n] of [['current',a],['prior',b]])
      assert(n==null ? !get(side) : ready(get(side)),side+'의 실제 프레임 존재 여부',n)
    assert(get('jump').disabled===(a==null),'현재가 있을 때만 편집 이동')
  }
  const noOverflow=async name=>{
    const dialog=get('select').closest('dialog')
    const r=dialog.getBoundingClientRect()
    const bad=all('dialog[open] [data-changes]').filter(e=>{
      const p=e.getBoundingClientRect()
      return p.width && (p.left<r.left-1 || p.right>r.right+1 || p.top<r.top-1 || p.bottom>r.bottom+1)
    }).map(e=>e.dataset.changes)
    assert(!bad.length && r.top>=-1 && r.bottom<=innerHeight+1 &&
      dialog.scrollWidth<=dialog.clientWidth+1 && $('.changes-main').scrollHeight<=$('.changes-main').clientHeight+1,
      '모든 필수 조작을 한 화면에 표시 · '+name,[bad,r.top,r.bottom,
        $('.changes-main').scrollHeight,$('.changes-main').clientHeight])
    fit('편집 영역 보존')
    await snap(name)
  }
  const scan=async () => {
    const t=clock()
    await act('scan')
    await until(()=>get('result') || get('error'), '실제 검사 완료',long?200000:30000)
    const ms=Math.round(clock()-t)
    assert(!!get('result'),'검사 완료 상태',get('error')?.innerText)
    return ms
  }
  if (mode==='stretch') {
    assert(current.frames===43212 && prior.frames===43200 && prior.rev===27 && current.rev===28,
      '길이가 다른 장편 재시작 후 기준판 확인')
    const t=clock()
    const report=await compare()
    trace.scanMs=Math.round(clock()-t)
    Object.assign(trace,report)
    assert(report.frames===43212 && report.repeated && report.masks.length===43212 &&
      report.masks.every((m,i)=>i>=21600 && i<21612 ? m===32 : m>=0 && m<32),'중간 삽입 12개 외 모든 위치 대응')
    await open()
    trace.uiMs=await scan()
    assert(+get('end').value===43211 && +get('result').dataset.count===report.masks.filter(Boolean).length,
      '30분 수정본의 전체 대조 위치와 변경 수')
    await act('added')
    assert(get('result').dataset.count==='12' && get('result').dataset.ranges==='1','장편의 중간 삽입 구간')
    await at(21600,21600,null)
    await noOverflow('inserted')
    const start=clock()
    key('End')
    await at(43211,43211,43199)
    trace.lastMs=Math.round(clock()-start)
    await noOverflow('differentlast')
    assert(JSON.stringify(await cut('latest'))===JSON.stringify(state.delivery),'장편 발행 상태 보존')
    return
  }
  if (long) {
    assert(current.frames===43200 && prior.frames===43200 && current.hash===prior.hash,'장편 300컷')
    trace.frames=current.frames
    await open()
    await act('aligned')
    if (mode==='stop') {
      const t=clock()
      await act('scan')
      await until(()=>get('stop') && !get('stop').disabled,'중단 가능')
      await wait(450)
      const st=clock()
      await act('stop')
      await until(()=>get('scan') && !get('scan').disabled && !get('stop'),'중단 후 대기',30000)
      trace.stopMs=Math.round(clock()-st)
      trace.elapsedMs=Math.round(clock()-t)
      assert(!get('pair') && !get('result') && /중단/.test(get('error')?.textContent||''),'사용자 중단 후 결과 폐기')
      await snap('stopped')
      return
    }
    trace.uiMs=await scan()
    assert(get('result').dataset.count==='0' && +get('end').value===43199 && get('removed') && get('added'),
      '원본 기준 43,200쌍에서 차이 없음')
    const t=clock()
    key('End')
    await at(43199,43199,43199)
    trace.lastMs=Math.round(clock()-t)
    assert(get('current').src===get('prior').src,'마지막 프레임 일치')
    await noOverflow('longlast')
    return
  }

  const t=clock()
  const report=await compare()
  trace.scanMs=Math.round(clock()-t)
  const {masks,frames,spans,repeated}=report
  Object.assign(trace,report)
  const added=masks.filter(m=>m===32).length
  const removed=masks.filter(m=>m===64).length
  const paired=frames-added-removed
  assert(current.frames===added+paired && prior.frames===removed+paired &&
    masks.length===frames && spans.reduce((n,s)=>n+s.length,0)===frames,'각 프레임을 정확히 한 번씩 사용')
  const expected={
    168:[156,12,8,true], 144:[144,0,20,false], 176:[164,12,0,true],
    164:[152,12,12,true], 72:[0,72,44,false],
  }
  const result=[paired,added,removed,repeated]
  assert(JSON.stringify(result)===JSON.stringify(expected[current.frames]),'대응·현재만·기준만·반복',result)
  await refuse(()=>still(frames),'마지막 위치 초과 거부')
  await open()
  if (current.frames===prior.frames) {
    trace.fixedMs=await scan()
    assert(+get('end').value===163,'기존 같은 시점 대조 유지')
    await act('aligned')
    assert(!get('result') && !get('pair'),'방식 전환 시 기존 결과 제거')
  }
  trace.uiMs=await scan()
  assert(+get('end').value===frames-1,'대조 위치의 마지막 번호')
  const check=(bits,exclude=false)=>{
    const expected=masks.filter((m,i)=>(m&bits) && (!exclude || i<44 || i>55)).length
    assert(+get('result').dataset.count===expected,'항목 합계 '+bits+(exclude?' 범위 밖':''),[expected,get('result').dataset.count])
  }
  check(127)
  if (current.frames===168) {
    assert(masks.every((m,i)=>!!(m&32)===(i>=44 && i<=55) && !!(m&64)===(i>=78 && i<=85) &&
      !!(m&4)===(i>=96 && i<=115) && !(m&8) && !!(m&16)===(i===175)),'추가·삭제와 세 자막의 서로 다른 시계')
    for (const [filter,bit] of [['video',1],['audio',2],['ko',4],['en',8],['ja',16],['added',32]]) {
      await act(filter)
      check(bit)
    }
    await at(44,44,null)
    const a=await still(44)
    assert(a.prior===null && a.captions.prior===null && a.captions.current.ko==='삽입 부분' &&
      a.current===get('current').src,'현재만 영상과 자막')
    await noOverflow('added_1280')
    key('ArrowDown')
    await at(78,null,66)
    assert(get('removed').getAttribute('aria-pressed')==='true','아래 키로 기준만 선택')
    check(64)
    const b=await still(78)
    assert(b.current===null && b.captions.current===null && b.captions.prior.ko==='삭제 예정' &&
      b.prior===get('prior').src,'기준만 영상과 자막')
    await noOverflow('removed_1280')
    for (const [side,value] of [['end',55],['start',44]]) {
      await write('[data-changes="'+side+'"]',value)
      get(side).blur()
      await wait(85)
    }
    await act('outside')
    for (const [filter,bit] of [['added',32],['removed',64],['all',127]]) {
      await act(filter)
      check(bit,true)
    }
    await size(1440,900)
    await act('ko')
    await at(96,88,84)
    assert(get('current-cue')?.textContent==='수정 후' && get('prior-cue')?.textContent==='수정 전','문구와 실제 프레임 확인')
    key('ArrowRight')
    await at(97,89,85)
    key('ArrowLeft')
    await at(96,88,84)
    await noOverflow('paired_1440')
    await act('jump')
    await until(()=>!get('select') && frame()===88,'실제 편집 시점으로 이동')
    assert(frame()===88,'대조 위치 96에서 현재 88로 복귀')
    await snap('returned')
  } else {
    if (current.frames===144 || current.frames===176) {
      const shorter=current.frames===144
      await act(shorter?'removed':'added')
      check(shorter?64:32)
      assert(get('result').dataset.ranges==='2','앞뒤 두 구간')
      await at(0,shorter?null:0,shorter?0:null)
      key('PageDown')
      await at(shorter?156:170,shorter?null:170,shorter?156:null)
      key('PageUp')
      await at(0,shorter?null:0,shorter?0:null)
      await act('next')
      await at(shorter?156:170,shorter?null:170,shorter?156:null)
      await act('prev')
      await at(0,shorter?null:0,shorter?0:null)
    } else if (current.frames===72) {
      assert(+get('result').dataset.ranges===2,'공통 부분이 없어도 두 종류를 분리')
      await at(0,null,0)
      await act('added')
      await at(44,0,null)
    } else {
      await act('added')
      await at(44,44,null)
    }
    await noOverflow('edge_1280')
    await act('close')
    await until(()=>!get('select') && document.activeElement===get('open'),'닫기 후 초점 복귀')
  }
  assert(JSON.stringify(await cut('latest'))===JSON.stringify(state.delivery) && (await load()).doc.rev===rev,
    '비교 뒤 원본 발행과 검수·저장판 유지')
}
