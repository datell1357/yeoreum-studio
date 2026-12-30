// Runs in the off-screen app-qa webview on an isolated copy of a previously measured work.
window.recordTest = async function ({
  scenario, trace, assert, until, refuse, load, query, go, cut, take, panel, size, snap, click, write,
  $, all, wait, fit, frame, matchingBoard, setEdit, output,
}) {
  const state = await load()
  const { rev, value: { timeline } } = state.doc
  const before = state.delivery.final
  if (scenario === 'editrecordprep') {
    assert(rev===31 && before.frames===164, '7단계 3컷 복원')
    const board = await matchingBoard()
    const clip = (overrides,i) => ({...timeline.clips[i],...overrides})
    const sound = (await cut('sounds',{query:'다음 인사'}))[0]
    assert(sound?.hash && sound.rel.endsWith('인사.wav'),'사본 내부의 검증된 음성')
    const asset = {rel:sound.rel,hash:sound.hash}
    const line = (lang,start,end,text) => ({lang,start,end,text})
    const base = {...timeline,burn:false,cues:[
      line('ko',48,60,'우체국'),line('en',90,98,'Post office'),line('ja',20,26,'朝'),
    ]}
    trace.baseline = await output(await setEdit(board,base))
    const motion = [[4,0],[8,8],[12,0]].map(([at,x])=>({at,x,y:0,scale:100,rotation:0,opacity:100,speed:100}))
    const next = {...base,burn:true,
      clips:[
        clip({fadeIn:6,audioOut:4},0),
        clip({volume:65,audioIn:5,patches:[{start:12,end:60,word:'날씨',reading:'',sound:asset}]},1),
        clip({motion,sound:asset,level:50},2),
      ],
      overlays:[{take:timeline.clips[2].take,at:36,start:4,end:20,x:30,y:-20,scale:40,opacity:85}],
      cues:[line('ko',48,60,'우체국'),line('en',90,98,'Letters'),line('ja',20,25,'朝')],
    }
    trace.updated = await output(await setEdit(board,next))
    assert(trace.updated.frames===164 && trace.updated.hash!==trace.baseline.hash,'변경판 실제 발행')
    return
  }
  const clock = ()=>performance.now()
  const candidates = ()=>cut('change_candidates',{rev})
  if (scenario==='editrecordbad' && !before) {
    await refuse(candidates,'훼손된 현재판 차단')
    return
  }
  const {current,choices}=await candidates()
  const prior = before.origin?.id ? choices.find(c=>c.id===before.origin.id) : choices[0]
  assert(current.hash===before.hash && prior?.id<current.id, '두 판의 실제 발행 번호 확인')
  const ref = ({id,hash})=>({id,hash})
  const request = {rev,current:ref(current),prior:ref(prior),aligned:true}
  Object.assign(trace,request,{currentFrames:current.frames,priorFrames:prior.frames})
  const quick = (p={})=>cut('compare_edits',{...request,...p})
  const full = ()=>cut('compare_outputs',request)
  const get = key=>$('[data-changes="'+key+'"]')
  const act = async key=>{
    await until(()=>get(key) && !get(key).disabled,'조작 가능 · '+key,30000)
    await click(get(key))
  }
  // 화면 밖 웹뷰의 타이머가 밀려도 짧은 검사와 중단 버튼의 표시를 놓치지 않는다.
  function observeClick(key,test,max=12000) {
    const button=get(key)
    assert(button && !button.disabled,'버튼 활성 · '+key)
    return new Promise((resolve,reject)=>{
      const observer=new MutationObserver(()=>{
        if (!test()) return
        observer.disconnect()
        clearTimeout(deadline)
        resolve(Math.round(clock()-t))
      })
      const deadline=setTimeout(()=>{
        observer.disconnect()
        reject(Error('기한 초과 · '+key))
      },max)
      observer.observe(button.closest('dialog'),{attributes:true,childList:true,subtree:true})
      const t=clock()
      button.click()
    })
  }
  const ready = img=>img?.complete && img.naturalWidth>0
  const open = async ()=>{
    await size(1280,800)
    await go(6)
    await until(()=>ready($('.paused-frame')),'최종본 정지 화면',30000)
    await panel('출력')
    await until(()=>get('open') && !get('open').disabled,'변경 구간 찾기')
    get('open').scrollIntoView({block:'center'})
    await act('open')
    await until(()=>get('select')?.options.length,'발행 목록',30000)
    if (+get('select').value!==prior.id) await write('[data-changes="select"]',prior.id)
    assert(+get('select').value===prior.id,'기준판 선택')
  }
  if (scenario==='editrecordbad') {
    await refuse(quick,'기준판 훼손 시 기록 비교 거부')
    await refuse(full,'기준판 훼손 시 전수 검사 거부')
    await open()
    await act('quick')
    await until(()=>get('error'),'손상 안내')
    assert(!get('pair') && !get('result'),'잘못된 결과 표시 없음')
    await snap('blocked')
    return
  }
  if (scenario==='editrecordunlock') {
    const id=timeline.clips[0].take
    assert((await quick()).frames===176,'잠금 상태 확인')
    const {hash}=await take('inspect',{id})
    await take('lock',{id,hash,approved:true,locked:false})
    await refuse(quick,'잠금 해제 후 빠른 경로 거부')
    await refuse(full,'잠금 해제 후 전수 경로 거부')
    await refuse(()=>cut('compare_frame',{...request,index:0}),'잠금 해제 후 화면 거부')
    return
  }
  if (scenario==='editrecordstop') {
    await open()
    trace.shownMs=await observeClick('quick',()=>get('stop') && !get('stop').disabled)
    trace.stopMs=await observeClick('stop',()=>get('quick') && !get('quick').disabled && !get('stop'),30000)
    assert(!get('result') && !get('pair') && get('error')?.textContent==='검사를 중단했습니다.','중단한 비교 결과 없음',get('error')?.textContent)
    await snap('stopped')
    await act('quick')
    await until(()=>get('result')?.dataset.view==='edits','중단 후 재검사',30000)
    assert(get('result').dataset.count==='12','재시도한 기록 비교')
    return
  }
  if (scenario==='editrecordrace') {
    const board=await matchingBoard()
    // 미리 읽은 판을 사용해 검사와 저장을 잇달아 제출하고 각각의 완료 시점을 기록한다.
    const body={...state.doc.value,timeline:{...timeline,burn:!timeline.burn}}
    const t=clock()
    trace.events=['기록 비교 요청']
    const result=quick().then(()=>'성공',String).then(value=>{
      trace.events.push('비교 응답')
      trace.rejectMs=Math.round(clock()-t)
      return value
    })
    trace.submitMs=Math.round(clock()-t)
    trace.events.push('편집 저장 요청')
    const changed=await query({op:'save',rev,body,board})
    trace.saveMs=Math.round(clock()-t)
    trace.events.push('저장 응답')
    trace.rejected=await result
    trace.savedRev=(await load()).doc.rev
    assert(changed===rev+1 && trace.savedRev===changed && /바뀌었/.test(trace.rejected),
      '저장 충돌 시 결과 폐기',[trace.rejected,trace.saveMs,trace.rejectMs])
    await refuse(quick,'오래된 편집판 재요청 차단')
    return
  }
  const long=current.frames===43212
  const mixed=current.frames===168
  if(!long) {
    for(const p of [{aligned:false},{rev:rev-1},{prior:request.current},{edits:[]},{reasons:[]},
      {masks:[]},{spans:[]},{approved:true},{file:'x.mp4'},{prior:{id:prior.id,hash:'0'.repeat(64)}}])
      await refuse(()=>quick(p),'잘못된 요청 거부 · '+Object.keys(p).join())
    if (rev>31) await refuse(()=>cut('redeliver',{rev,...request.prior,approved:true}),'다른 편집판 납품 거부')
  }
  const start=clock()
  const first=await quick()
  trace.quickMs=Math.round(clock()-start)
  trace.quick=first
  assert(!('masks' in first) && first.edits.length===first.frames && first.reasons.length===first.frames,
    '기록 비교는 영상과 소리 전수 판정을 제공하지 않음')
  const scan=clock()
  const report=await full()
  trace.scanMs=Math.round(clock()-scan)
  Object.assign(trace,report)
  const {frames,masks,edits,reasons}=report
  assert(masks.length===frames && ['frames','spans','repeated','edits','reasons'].every(
    k=>JSON.stringify(first[k])===JSON.stringify(report[k])),'빠른 비교와 전수 검사에서 편집 영향 일치')
  const only=masks.map((m,i)=>edits[i]?0:m)
  const count=arr=>arr.filter(Boolean).length
  assert(edits.every((m,i)=>(m===32||m===64)?masks[i]===m && !reasons[i]:
    m===((masks[i]&28)|(reasons[i]&15?1:0)|(reasons[i]&240?2:0))),'한쪽·항목·사유 일관성')
  const effects=timeline.overlays?.length===1 && rev===33
  if (mixed) {
    assert(frames===176 && count(edits)===41 && edits.every((m,i)=>m===(
      i>=44&&i<56?32:i>=78&&i<86?64:i>=96&&i<116?4:i===175?16:0)),
      '추가 12·삭제 8·한국어 20·일본어 1')
  } else if (effects) {
    const wanted=Array.from({length:164},(_,i)=>
      (i>=121&&i<=127?1:0) | (i<6?2:0) | (i>=36&&i<52?4:0) |
      (i>=20&&i<25||i>=48&&i<60||i>=90&&i<98?8:0) | (i>=44&&i<116?16:0) |
      (i>=56&&i<104?32:0) | (i>=116?64:0) | (i>=40&&i<49?128:0))
    assert(frames===164 && reasons.every((r,i)=>r===wanted[i]),'여덟 편집 설정과 실제 구간 경계',
      reasons.findIndex((r,i)=>r!==wanted[i]))
  } else if (long) {
    assert(count(only)===30975 && count(masks)===30987 && count(edits)===12 &&
      edits.every((m,i)=>m===(i>=21600&&i<21612?32:0)),'장편 추가와 출력만 분리')
  } else if (rev===31) {
    assert(!count(edits) && count(only)===(current.hash===prior.hash?0:90),'동일한 편집 기록과 실제 화소 구별')
  } else if (current.frames===72) {
    assert(count(edits)===116 && !count(only),'공통 장면이 없는 교체')
  }
  const check=(view,arr)=>{
    const {count:total,view:shown}=get('result').dataset
    assert(shown===view && +total===count(arr),'보기와 개수 · '+view,[shown,total,count(arr)])
  }
  async function run(key,view,arr) {
    const ms=await observeClick(key,()=>get('result')?.dataset.view===view || get('error'),long?190000:30000)
    assert(!get('error') && !!get('result'),'대조 완료 · '+key,get('error')?.textContent)
    check(view,arr)
    return ms
  }
  async function at(index,a,b) {
    await until(()=>+get('pair')?.dataset.index===index,'정지 화면 '+index,30000)
    const t=get('pair').dataset
    assert(t.current===String(a??'') && t.prior===String(b??''),'양쪽 실제 위치 '+index,[t.current,t.prior])
    assert((a===null?!get('current'):ready(get('current'))) && (b===null?!get('prior'):ready(get('prior'))),
      '있는 쪽만 정지 화면 표시')
    assert(get('jump').disabled===(a===null),'편집 가능 위치 확인')
  }
  async function picture(label) {
    const modal=get('select').closest('dialog')
    const r=modal.getBoundingClientRect()
    const panel=$('.changes-main')
    const clipped=all('dialog[open] [data-changes]').filter(el=>{
      const box=el.getBoundingClientRect()
      return box.width && (box.top<r.top-1||box.bottom>r.bottom+1||box.left<r.left-1||box.right>r.right+1)
    }).map(el=>el.dataset.changes)
    await snap(label)
    assert(r.top>=-1 && r.bottom<=innerHeight+1 && panel.scrollHeight<=panel.clientHeight+1 &&
      modal.scrollWidth<=modal.clientWidth+1 && !clipped.length,
      '모든 필수 조작을 한 화면에 표시 · '+label,[clipped,panel.scrollHeight,panel.clientHeight])
    fit('타임라인 영역 보존')
  }
  const key=key=>get('seek').dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
  const show=async view=>{
    await act('view-'+view)
    assert(get('view-'+view).getAttribute('aria-pressed')==='true' && get('result').dataset.view===view,
      '재검사 없이 보기 전환 · '+view)
    await act('all')
  }
  await open()
  trace.quickUiMs=await run('quick','edits',edits)
  assert(get('aligned').checked && !get('view-only')?.matches(':enabled'),'원본 기준으로 기록만 대조')
  if (mixed || long) {
    const added=long?21600:44
    await at(added,added,null)
    await picture('quick_1280')
  } else if (effects) {
    await at(0,0,0)
    assert(get('reason')?.innerText.trim(),'첫 화면의 페이드 사유')
    await picture('quick_1280')
  } else {
    await until(()=>get('pair'),'빠른 대조 정지 화면',30000)
    await picture('quick_1280')
  }
  trace.uiMs=await run('scan','output',masks)
  assert(get('view-output')?.getAttribute('aria-pressed')==='true','전수 검사 후 출력 차이 표시')
  if (mixed || long) {
    get('view-output').focus()
    for (const [key,view,values] of [['ArrowLeft','only',only],['ArrowRight','output',masks],
      ['ArrowRight','edits',edits],['ArrowLeft','output',masks]]) {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
      await until(()=>get('result')?.dataset.view===view,'방향키로 보기 전환 · '+view)
      const selected=get('view-'+view)
      assert(document.activeElement===selected && selected.tabIndex===0 &&
        selected.getAttribute('aria-pressed')==='true' && all('.changes-views button').filter(b=>b.tabIndex===0).length===1,
        '보기와 키보드 초점 일치 · '+view)
      check(view,values)
    }
    trace.viewKeys=true
  }
  await show('only')
  check('only',only)
  await until(()=>get('pair'),'출력만 보기 정지 화면',30000)
  await picture('only_1280')
  await show('edits')
  check('edits',edits)
  if (mixed) {
    await act('removed')
    await at(78,null,66)
    for(const [side,value] of [['end',55],['start',44]]) {
      await write('[data-changes="'+side+'"]',value)
      get(side).blur()
      await wait(80)
    }
    await act('outside')
    const outside=arr=>arr.filter((m,i)=>i<44||i>55)
    for(const [view,arr] of [['output',masks],['only',only],['edits',edits]]) {
      await show(view)
      check(view,outside(arr))
      assert(get('outside').getAttribute('aria-pressed')==='true' && +get('start').value===44 && +get('end').value===55,
        '보기 전환 후 범위와 제외 유지 · '+view)
    }
    await size(1440,900)
    await act('ko')
    await at(96,88,84)
    assert(get('current-cue')?.textContent==='수정 후' && get('prior-cue')?.textContent==='수정 전','자막 원문')
    key('ArrowRight')
    await at(97,89,85)
    key('ArrowLeft')
    await at(96,88,84)
    await picture('paired_1440')
    await act('jump')
    await until(()=>!get('select') && frame()===88,'현재판으로 복귀')
    assert(frame()===88,'대조 96에서 편집 88로 이동')
  } else {
    if (long) {
      await at(21600,21600,null)
      await size(1440,900)
      key('End')
      await at(43211,43211,43199)
      await picture('last_1440')
    } else if (effects) {
      await act('video')
      await at(0,0,0)
      key('PageDown')
      await at(20,20,20)
      key('PageDown')
      await at(36,36,36)
      // Move into the overlap between overlay, burned text, original gain and audio fade.
      await write('[data-changes="seek"]',48)
      await at(48,48,48)
      trace.reason=get('reason')?.textContent
      assert(!!trace.reason,'복합 편집 사유',trace.reason)
      await picture('reasons_1280')
      await size(1440,900)
      await picture('reasons_1440')
    } else if (current.frames===72) {
      await at(0,null,0)
      await act('added')
      await at(44,0,null)
    } else if (current.frames===164 && rev===33 && reasons.some(r=>r&32)) {
      await act('audio')
      await at(64,64,64)
      await picture('patch_1280')
    }
    if (choices.length>1) {
      await write('[data-changes="select"]',choices.find(c=>c.id!==prior.id).id)
      assert(!get('pair') && !get('result') && !get('view-only'),'기준판 변경 후 이전 결과 폐기')
    } else if (current.frames===prior.frames) {
      await act('aligned')
      assert(!get('pair') && !get('result') && !get('view-only'),'같은 번호로 복귀 후 이전 결과 폐기')
    }
    await act('close')
    await until(()=>!get('select') && document.activeElement===get('open'),'닫기 후 초점 복귀')
  }
  assert(JSON.stringify(await cut('latest'))===JSON.stringify(state.delivery) && (await load()).doc.rev===rev,
    '편집 기록·출력 검사 후 기존 판과 승인 보존')
}
