// Only the opt-in non-activating QA build can open these private copies.
window.handoffTest = async function ({
  scenario, trace, assert, until, refuse, load, go, cut, take, panel, size, snap, click, $, all,
  wait, fit, frame, matchingBoard, setEdit, output, motion, overlay, chat, key,
}) {
  const state = await load()
  const { rev, value:{timeline} } = state.doc
  const kind = scenario.slice('editgive'.length)
  const inspect = (p={}) => cut('inspect_exchange',{rev,...p})
  const send = (hash, p={}) => cut('produce',{action:'exchange',rev,approved:true,hash,...p})
  const get = k => $('[data-handoff="'+k+'"]')
  const rows = () => all('[data-handoff="row"]')
  const trigger = () => $('[data-produce="exchange"]')
  const same = (a,b) => JSON.stringify(a)===JSON.stringify(b)
  const before = await cut('latest')
  const checkState = async (delivery = true) => {
    assert(same((await load()).doc,state.doc),'편집판과 컷 보존')
    if(delivery) assert(same(await cut('latest'),before),'출력 이력 유지')
  }
  const first = await inspect()
  const {token,screenToken,report,final} = first
  trace.rev = rev
  trace.frames = report.frames
  trace.inspection = first
  assert(rev===first.rev && token.length===64 && (!screenToken || screenToken!==token),'저장판과 선택 구분')
  assert(report.frames===timeline.clips.reduce((n,c)=>n+c.end-c.start,0),'누적 길이')
  if(kind==='prepare') {
    const list=timeline.clips.map(c=>({...c}))
    list[0].motion=[motion(0,100),motion(43,65,{speed:155,x:10,y:6,rotation:12,scale:125})]
    Object.assign(list[0],{fadeIn:3,audioOut:4,volume:80})
    list[1].volume=0
    list[3].motion=[motion(0,100),motion(40,100)]
    list[4].motion=[motion(0,100,{speed:125}),motion(40,100,{speed:125})]
    const cues = [{lang:'ko',start:43,end:45,text:'경계를 넘는 말'}, {lang:'en',start:44,end:56,text:'Exact'},
      {lang:'ja',start:55,end:57,text:'確認'}]
    const newer=await setEdit(await matchingBoard(),{...timeline,clips:list,cues,burn:true,
      overlays:[overlay({id:list[1].take,first:0},36)]})
    await refuse(()=>send(screenToken),'편집 변경 뒤 이전 점검 거부')
    trace.updated=await output(newer)
    const check=await inspect({rev:newer})
    assert(check.report.picture===3 && check.report.sound===2 && check.report.captions===3 &&
      check.report.rows[2].picture.join()==='burn','경계 접촉과 교차, 기본 키와 일정 속도 구분',check.report)
    return
  }
  if(kind==='during') {
    assert(screenToken && final && report.clips>=300,'장편의 발행본 선택')
    await refuse(()=>send(screenToken),'출력 중 발행본 변경 시 거부')
    const after=await cut('latest')
    assert(!after.final && !after.exchange && (await inspect()).unavailable==='damaged','변경 이후 성공 출력 없음')
    return checkState(false)
  }
  if(kind==='sheet') {
    assert(!before.exchange && before.final && screenToken,'점검표 훼손 시 해당 인계만 제외')
    return checkState()
  }
  if(kind==='guard') {
    for(const fields of [{rev:rev-1},{rev:rev+1},{file:'x'},{report:{}},{screen:true}])
      await refuse(()=>inspect(fields),'잘못된 점검 거부 · '+Object.keys(fields)[0])
    for(const fields of [{hash:undefined},{hash:''},{hash:'0'.repeat(64)},{hash:final.hash},{approved:false},
      {rev:rev-1},{file:'x'},{path:'x'},{report:{}},{source:final},{screen:final}])
      await refuse(()=>send(screenToken,fields),'잘못된 인계 거부 · '+Object.keys(fields)[0])
    return checkState()
  }
  if(kind==='unlock') {
    const id=timeline.clips[0].take
    const {hash}=await take('inspect',{id})
    await take('lock',{id,hash,approved:true,locked:false})
    await refuse(()=>inspect(),'잠금 해제 후 점검 거부')
    await refuse(()=>send(screenToken),'잠금 해제 후 발행 거부')
    return checkState(false)
  }
  if(kind==='race') {
    const events=await Promise.allSettled([send(token),send(screenToken)])
    assert(events.filter(x=>x.status==='fulfilled').length===1,'동시 요청 중 하나만 발행')
    trace.receipt=(await cut('latest')).exchange
    await refuse(()=>send(token),'저장 후 원본 점검 재사용 거부')
    await refuse(()=>send(screenToken),'저장 후 화면 점검 재사용 거부')
    return checkState(false)
  }
  if(kind==='stop') {
    const job=send(screenToken).then(()=>'성공',e=>String(e))
    await wait(110)
    await cut('stop')
    const message=await job
    assert(/중지|중단/.test(message),'장편 발행 중단',message)
    return checkState()
  }
  if(kind==='replace') {
    assert(before.exchange?.handoff.screen.id===final.id,'이전 선택 유지')
    const data=await cut('redeliver',{rev,id:final.id,hash:final.hash,approved:true})
    const newer=await inspect()
    assert(!data.exchange && newer.final.hash===final.hash && newer.final.id!==final.id,'같은 내용의 재납품 구별')
    await refuse(()=>send(screenToken),'재납품 후 이전 화면 확인 거부')
    await refuse(()=>send(token),'재납품 후 이전 원본 확인 거부')
    return checkState(false)
  }
  async function enter(width=1280,height=800) {
    await size(width,height)
    await go(6)
    await panel('출력')
    await until(()=>trigger() && !trigger().disabled,'외부 편집 인계 진입')
    trigger().scrollIntoView({block:'center'})
    trigger().focus()
  }
  async function open() {
    const ms=await new Promise((resolve,reject)=>{
      const observer=new MutationObserver(()=>{
        if (!get('ready') && !get('error')) return
        observer.disconnect()
        clearTimeout(limit)
        if(get('ready')) resolve(Math.round(performance.now()-start))
        else reject(Error(get('error').textContent))
      })
      const limit=setTimeout(()=>{observer.disconnect();reject(Error('인계 창 열기 제한'))},60000)
      observer.observe(document.body,{subtree:true,attributes:true,childList:true})
      const start=performance.now()
      trigger().click()
    })
    assert(Number(get('ready').dataset.clips)===report.clips && !get('include').checked &&
      get('include').disabled===!screenToken && !get('submit').disabled,'기본은 원본, 유효한 발행 화면만 선택 가능')
    assert(rows().length===report.clips && rows().every((el,i)=>Number(el.dataset.cut)===i+1 &&
      Number(el.dataset.start)===report.rows[i].start),'컷 번호와 시작 일치')
    return ms
  }
  async function capture(label) {
    await snap(label)
    const overflow=all('.exchange-review,.handoff-content,.handoff-list,[data-handoff="row"],.exchange-review .dialog-footer')
      .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth])
    assert(!overflow.length,'점검창과 컷 가로 넘침 없음',overflow)
    for(const node of [$('.exchange-review'),get('submit'),get('close'),get('include')]) {
      const r=node.getBoundingClientRect()
      assert(r.width && r.height && r.left>=0 && r.top>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1,
        '점검창과 주요 조작 화면 안',node.dataset.handoff)
    }
    fit('타임라인 배치')
  }
  await enter(...(kind==='back' ? [1440,900] : []))
  if(kind==='dirty') {
    const burn=all('.assembly-dock input[type=checkbox]').find(n=>n.closest('label')?.textContent.includes('입히기'))
    await click(burn)
    trigger().click()
    await wait(100)
    assert(trigger().disabled && !get('close') && !$('.save-production').disabled,'미저장 변경으로 진입 차단')
    return checkState()
  }
  if(kind==='legacy') {
    await key('KeyJ','j')
    await chat('/외부편집')
    await click('#proceed')
    await until(()=>get('ready') || get('error'),'채팅에서 인계 점검',30000)
    assert(get('ready') && !get('include').checked,'채팅 즉시 발행 금지')
    await click(get('close'))
    assert(document.activeElement===$('.chat textarea'),'채팅 진입 뒤 초점 복귀',document.activeElement?.className)
    await checkState()
    await key('KeyJ','j')
    await wait(300)
  }
  trace.openMs=await open()
  for(const name of ['picture','sound','captions','all']) {
    const tab=$('[data-handoff="filter"][data-filter="'+name+'"]')
    await click(tab)
    const filtered=report.rows.filter(r=>name==='all'||r[name==='captions'?'languages':name].length)
    assert(tab.getAttribute('aria-pressed')==='true' && same(rows().map(r=>+r.dataset.cut),filtered.map(r=>r.cut)),
      '필터와 원래 번호 · '+name,filtered.length)
  }
  if(kind==='bad') {
    assert(!before.final && !before.exchange && first.unavailable==='damaged' && !screenToken,
      '훼손된 발행 화면과 연결된 편집본 제외')
    await capture('damaged')
    await click(get('close'))
    return checkState()
  }
  if(kind==='back') {
    assert(before.exchange?.handoff.screen.id===final.id && before.exchange.rev===rev &&
      $('[data-export-screen]')?.dataset.exportScreen===String(final.id),'재시작 뒤 인계 표시 유지')
    trace.receipt=before.exchange
    await capture('reopen')
    const last=rows().at(-1)
    last.scrollIntoView({block:'nearest'})
    await click(last)
    await until(()=>!get('close') && frame()===report.rows.at(-1).start,'마지막 컷 시작 프레임 이동')
    trace.jump=frame()
    return checkState()
  }
  const useScreen=kind!=='original'
  if(useScreen) {
    assert(!!screenToken,'현재 최종 발행본 존재',first.unavailable)
    await click(get('include'))
  }
  await capture('inspect')
  const esc=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})
  get('close').dispatchEvent(esc)
  await until(()=>!get('close'),'Esc 뒤 점검창 닫힘')
  assert(document.activeElement===trigger(),'Esc 뒤 진입 초점 복귀',document.activeElement?.className)
  await checkState()
  await open()
  if(useScreen) await click(get('include'))
  assert(get('include').checked===useScreen,'명시한 출력 방식 반영')
  const start=performance.now()
  get('submit').click()
  await until(()=>!get('close') && (!$('.production-bar .busy') || $('.assembly-alert')),'내보내기 종료',180000)
  await wait(72)
  await until(()=>!$('.production-bar .busy'),'저장 완료',180000)
  trace.saveMs=Math.round(performance.now()-start)
  const data=await cut('latest')
  trace.exchange=data.exchange
  assert(trace.exchange?.rev===rev && trace.exchange.handoff?.hash.length===64 &&
    same(trace.exchange.handoff.screen,useScreen?final:null),'인계 지문과 선택한 발행 번호', $('.assembly-alert')?.textContent)
  assert(same(data.final,before.final),'기존 최종 발행 유지')
  assert($('[data-export-screen]')?.dataset.exportScreen===String(useScreen?final.id:'original'),'저장 뒤 포함 방식 표시')
  await refuse(()=>send(useScreen?screenToken:token),'기존 점검 재사용 거부')
  await checkState(false)
}
