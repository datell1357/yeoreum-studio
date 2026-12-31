// Only the non-activating QA app runs this script on cloned local projects.
window.portableTest = async function ({
  scenario, trace, assert, until, refuse, load, go, cut, take, panel, size, snap, click, $, all,
  wait, fit, output,
}) {
  const state = await load()
  const {rev, value:{timeline}} = state.doc
  const kind = scenario.slice('editpack'.length)
  const inspect = (p={}) => cut('inspect_portable',{rev,...p})
  const send = (hash,p={}) => cut('produce',{action:'portable',rev,approved:true,hash,...p})
  if(kind==='both') {
    const previous = await inspect()
    await output(rev,'exchange')
    await refuse(()=>send(previous.options[0].token),'외부 편집본 생성 전 점검 거부')
  }
  const get = k => $('[data-pack="'+k+'"]')
  const boxes = () => all('[data-pack="language"]')
  const trigger = () => $('[data-produce="portable"]')
  const same = (a,b) => JSON.stringify(a)===JSON.stringify(b)
  const before = await cut('latest')
  const checkState = async (delivery = true) => {
    assert(same((await load()).doc,state.doc),'편집판과 컷 보존')
    if(delivery) assert(same(await cut('latest'),before),'출력 이력 유지')
  }
  const first = await inspect()
  const {final,options,clips,frames} = first
  const token = options[0]?.token
  const available = options.at(-1)?.languages || []
  Object.assign(trace,{rev,frames,inspection:first})
  assert(rev===first.rev && clips===timeline.clips.length &&
    frames===timeline.clips.reduce((n,c)=>n+c.end-c.start,0),'저장판과 컷 수, 길이')
  if (final) {
    assert(final.hash===before.final.hash && options.length===2**available.length &&
      options[0].languages.length===0 && options.every(o=>o.bytes>0 && o.token.length===64) &&
      new Set(options.map(o=>o.token)).size===options.length, '발행 일치와 언어별 점검')
  } else assert(!options.length && !before.final,'발행본이 없을 때 선택 지문 없음')
  if(kind==='during') {
    assert(final && clips>=300,'장편 발행본 선택')
    await refuse(()=>send(token),'진행 중 원본 변경 거부')
    const after = await cut('latest')
    assert(!after.final && !after.portable && (await inspect()).unavailable==='damaged','성공 기록 제외')
    return checkState(false)
  }
  if(kind==='corrupt') {
    assert(!before.portable && final && token,'인계 파일 훼손·링크 시 해당 인계만 제외')
    return checkState()
  }
  if(kind==='guard') {
    const {screenToken}=await cut('inspect_exchange',{rev})
    for(const fields of [{rev:rev-1},{rev:rev+1},{file:'x'},{languages:['ko']},{final}])
      await refuse(()=>inspect(fields),'잘못된 점검 거부 · '+Object.keys(fields)[0])
    for(const fields of [{hash:undefined},{hash:''},{hash:'0'.repeat(64)},{hash:final.hash},{hash:screenToken},
      {approved:false},{rev:rev-1},{file:'x'},{path:'x'},{languages:['ko']},{source:final},{bundle:{}}])
      await refuse(()=>send(token,fields),'잘못된 인계 거부 · '+Object.keys(fields)[0])
    return checkState()
  }
  if(kind==='unlock') {
    const id=timeline.clips[0].take
    const {hash}=await take('inspect',{id})
    await take('lock',{id,hash,approved:true,locked:false})
    await refuse(()=>inspect(),'잠금 해제 후 점검 거부')
    await refuse(()=>send(token),'잠금 해제 후 발행 거부')
    return checkState(false)
  }
  if(kind==='race') {
    const other = options.at(-1).token
    const events = await Promise.allSettled([send(token),send(other)])
    assert(events.filter(x=>x.status==='fulfilled').length===1,'동시 요청 중 하나만 발행')
    trace.portable=(await cut('latest')).portable
    trace.selected=trace.portable.bundle.languages
    for (const h of [token,other]) await refuse(()=>send(h),'저장 뒤 점검 재사용 거부')
    return checkState(false)
  }
  if(kind==='stop') {
    const job=send(token).then(()=>'성공',e=>String(e))
    await wait(110)
    await cut('stop')
    const message=await job
    assert(/중지|중단/.test(message),'장편 발행 중단',message)
    return checkState()
  }
  if(kind==='replace') {
    assert(before.portable.bundle.final.id===final.id,'이전 선택 유지')
    const data=await cut('redeliver',{rev,id:final.id,hash:final.hash,approved:true})
    const newer=await inspect()
    assert(!data.portable && newer.final.hash===final.hash && newer.final.id!==final.id,'동일 바이트 재납품 구별')
    await refuse(()=>send(token),'재납품 뒤 이전 점검 거부')
    return checkState(false)
  }
  async function enter(width=1280,height=800) {
    await size(width,height)
    await go(6)
    await panel('출력')
    await until(()=>trigger() && !trigger().disabled,'한 파일 인계 진입')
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
    assert(Number(get('ready').dataset.clips)===clips && get('submit').disabled===!final,'현재 컷 수와 저장 가능 여부')
    assert(same(boxes().map(el=>el.dataset.lang),available) && boxes().every(el=>!el.checked),'있는 언어만 기본 미선택')
    if(final) assert(+get('size').dataset.bytes===options[0].bytes &&
      !!$('.pack-warning')===first.burned,'예상치와 입힌 자막 경고')
    return ms
  }
  async function capture(label) {
    await snap(label)
    const overflow=all('.portable-review,.pack-body,.pack-columns,.pack-contents,.pack-choices,.portable-review .dialog-footer')
      .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth])
    assert(!overflow.length,'인계 창 가로 넘침 없음',overflow)
    for(const node of [$('.portable-review'),get('submit'),get('close'),...boxes()]) {
      const r=node.getBoundingClientRect()
      assert(r.width && r.height && r.left>=0 && r.top>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1,
        '인계 창과 주요 조작 화면 안',node.dataset.pack)
    }
    fit('타임라인 배치')
  }
  function displayed(receipt) {
    const value=receipt.bundle.bytes
    const label=value < 1000 ? value+' B' : (value/(value>=1e6?1e6:1000)).toLocaleString('ko-KR',{maximumFractionDigits:2})+(value>=1e6?' MB':' KB')
    trace.sizeLabel=label
    assert($('[data-portable-id]')?.textContent.endsWith(label),'저장 용량의 단위와 반올림',label)
    if (trace.previewLabel) assert(trace.previewLabel==='예상 '+label,'점검과 결과 용량 표기 일치')
    const row = $('[data-portable-id]')?.dataset
    assert(row?.portableId===String(final.id) && row.languages===receipt.captions.join() &&
      Number(row.bytes)===receipt.bundle.bytes && !!$('.output-entry button[title$=".otioz"]'),'발행 번호·언어·용량·위치 표시')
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
  trace.openMs=await open()
  if(!final) {
    assert(first.unavailable===(kind==='missing'?'missing':'damaged') && get('blocked') &&
      !before.portable && !$('[data-portable-id]'),'미발행·훼손 사유 및 인계 차단',first.unavailable)
    await refuse(()=>send('0'.repeat(64)),'사용 불가 상태의 인계 거부')
    await capture(kind==='missing'?'missing':'damaged')
    await click(get('close'))
    return checkState()
  }
  if(kind==='back') {
    displayed(before.portable)
    if(before.exchange) assert(!!$('[data-export-screen]'),'외부 편집본과 한 파일 인계 동시 유지')
    trace.receipt=before.portable
    await capture('reopen')
    await click(get('close'))
    assert(document.activeElement===trigger(),'닫기 뒤 진입 버튼 복귀')
    return checkState()
  }
  const selected = {make:['ko','ja'],long:[],cross:['en'],legacy:['ko'],both:['en','ja'],
    all:['ko','en','ja'],none:[],ko:['ko'],en:['en'],ja:['ja'],koen:['ko','en'],enja:['en','ja']}[kind]
  const choice=options.find(o=>same(o.languages,selected))
  assert(!!choice && (kind!=='long'||(!available.length && clips>=300 && frames>=43200)), '선택 가능한 자막',available)
  trace.selected=selected
  async function selectLanguages() {
    for(const lang of [...selected].reverse()) await click(boxes().find(el=>el.dataset.lang===lang))
    assert(+get('size').dataset.bytes===choice.bytes && same(boxes().filter(n=>n.checked).map(n=>n.dataset.lang),selected) &&
      all('.pack-files li').length===3+selected.length,'선택한 자막만 포함하고 용량 갱신')
  }
  if (available.length) {
    await click(boxes()[0])
    await click(boxes()[0])
  }
  await selectLanguages()
  await capture('inspect')
  const esc=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})
  get('close').dispatchEvent(esc)
  await until(()=>!get('close'),'Esc 뒤 점검창 닫힘')
  assert(document.activeElement===trigger(),'Esc 뒤 진입 초점 복귀',document.activeElement?.className)
  await checkState()
  await open()
  await selectLanguages()
  trace.previewLabel=get('size').querySelector('strong').textContent
  const start=performance.now()
  get('submit').click()
  await until(()=>!get('close') && (!$('.production-bar .busy') || $('.assembly-alert')),'인계 창 닫힘',180000)
  await wait(72)
  await until(()=>!$('.production-bar .busy'),'저장 완료',180000)
  trace.saveMs=Math.round(performance.now()-start)
  const data=await cut('latest')
  trace.portable=data.portable
  const r=data.portable
  assert(r?.rev===rev && same(r.captions,selected) && r.manifest.count===1 &&
    same(r.bundle.final,final) && same(r.bundle.languages,selected) && r.bundle.bytes===choice.bytes,
    '인계 결과와 예상 용량·자막 일치',[$('.assembly-alert')?.textContent,$('.toast-error')?.textContent,r?.bundle?.bytes,choice.bytes])
  displayed(r)
  assert(same(data.final,before.final) && same(data.exchange,before.exchange),'기존 최종 발행과 외부 편집본 유지')
  await refuse(()=>send(choice.token),'저장 뒤 같은 점검 재사용 거부')
  await checkState(false)
}
