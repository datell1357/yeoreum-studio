// Verify the measured runs, including the real app's audit history, after the independent decode.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '11단계')
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const history = readFileSync(join(qa, '실행이력.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
const evidence = ['독립대조.json','장편독립대조.json'].flatMap(name => {
  const proof=read(join(qa,name))
  assert(proof.ok && proof.passed===proof.total && proof.passed===proof.results.length)
  return proof.results
})
const find = (run) => {
  const matches = evidence.filter((v) => v.run === 'P3-s11' + run)
  assert.equal(matches.length,1,run)
  const [x] = matches
  assert(x.ok && x.mismatches.length===0,run)
  return x
}
const formal = []
const folder = (key) => join(root,'앱-P3-'+key)
const use = (run, scenario) => {
  const found = history.filter((v) => v.run === 'P3-s11'+run && v.scenario === scenario)
  assert.equal(found.length,1,run+' '+scenario)
  const [event] = found
  const trace = read(join(folder('s11'+run),scenario+'.json'))
  assert(event.ok && event.status===0 && trace.ok && trace.background && trace.errors.length===0,run)
  assert.equal(trace.checks.length,event.checks)
  const log = readFileSync(join(qa,event.run+'-'+scenario+'.log'),'utf8')
  assert(log.includes('검증 격리 1 · {{-12000,'), run)
  formal.push(event)
  return trace
}
function inventory(key) {
  const base=folder(key)
  const db=new DatabaseSync(join(base,'studio.sqlite'),{readOnly:true})
  try {
    const {work_dir: work} = db.prepare('select work_dir from projects').get()
    assert(work.normalize().startsWith(base.normalize()+'/'))
    const entries=db.prepare('select id,event_type,target_id,artifact_sha256,payload_json from audit_events order by id').all()
    const files=readdirSync(join(work,'06_최종')).map((s)=>s.normalize()).sort()
    assert(!files.some((name)=>name.startsWith('.edit-')))
    return {entries,files,work}
  } finally {db.close()}
}
const retained=[]
function keep(run,expected) {
  const event=formal.find(e=>e.run==='P3-s11'+run)
  const before=inventory(event.from)
  const after=inventory('s11'+run)
  assert.deepEqual(after.entries.slice(0,before.entries.length),before.entries)
  const extra=after.entries.slice(before.entries.length)
  const exports=extra.filter(e=>e.event_type==='timeline_exported')
  assert.equal(exports.length,expected,run)
  assert(before.files.every((file)=>after.files.includes(file)))
  assert.equal(after.files.length-before.files.length,expected)
  const damaged = ['badprior','badlink','badcurrent'].includes(event.group)
  const rev = event.group==='badcurrent'?33:32
  const affected = damaged && before.entries.find(e => e.event_type==='timeline_exported' &&
    JSON.parse(e.payload_json).kind==='final' && JSON.parse(e.payload_json).rev===rev)
  assert(!damaged || affected)
  for (const path of before.files) {
    const a=join(before.work,'06_최종',path)
    const b=join(after.work,'06_최종',path)
    if (!damaged || dirname(join(before.work,affected.target_id)).normalize()!==a.normalize()) {
      execFileSync('/usr/bin/diff',['-qr',a,b])
      continue
    }
    const link = event.group==='badlink'
    const list = d=>readdirSync(d).map(s=>s.normalize()).sort()
    assert.deepEqual(list(b),[...list(a),...(link?['자막.ko.srt.saved']:[])].sort())
    for (const file of list(a)) {
      const dest=join(b,file)
      const original=readFileSync(join(a,file))
      if (link && file==='자막.ko.srt') {
        assert(lstatSync(dest).isSymbolicLink())
        assert.equal(realpathSync(dest).normalize(),(dest+'.saved').normalize())
      } else assert(lstatSync(dest).isFile())
      const bytes=readFileSync(dest)
      assert(bytes.equals(!link && file==='최종.mp4'?Buffer.concat([original,Buffer.from(' ')]):original))
    }
  }
  for (const e of exports) {
    const {stamp,timeline,kind} = JSON.parse(e.payload_json)
    assert.equal(kind,'final')
    assert.equal(createHash('sha256').update(JSON.stringify(timeline)).digest('hex'),stamp)
  }
  retained.push({run,previous:before.entries.length,keptFiles:before.files.length,added:exports.length,
    events:extra.map(e=>e.event_type)})
  return extra
}
const rows=[]
const samples=[
  ...Array.from({length:5},(_,i)=>['mix0'+(i+1),'mix',164,168,156,12,8]),
  ['effects01','effects',164,164,164,0,0],
  ['equal01','equal',164,164,152,12,12],
  ['none01','none',44,72,0,72,44],
  ['voice01','voice',164,164,164,0,0],
  ['legacy04','legacy',164,164,164,0,0],
  ['same04','same',164,164,164,0,0],
  ['long01','extended',43200,43212,43200,12,0],
]
assert.equal(evidence.length,samples.length)
const count = a=>a.filter(Boolean).length
const freq = (a,bit)=>count(a.map(m=>m&bit))
const screens=[]
for (const [run,kind,old,size,pairs,ins,del] of samples) {
  const prep=kind==='effects' && use(run,'editrecordprep')
  const t=use(run,'editrecord')
  const {current,prior,currentFrames,priorFrames,frames,paired,added,removed,video,audio,ko,en,ja,
    changed,masks,repeated,edits,reasons,editChanged,outputOnly}=find(run)
  assert.deepEqual(t.masks,masks)
  assert(t.aligned && t.repeated===repeated && !('masks' in t.quick))
  assert.deepEqual([t.current.id,t.prior.id,t.current.hash,t.prior.hash],[current.id,prior.id,current.hash,prior.hash])
  assert.deepEqual([priorFrames,currentFrames,frames,paired,added,removed],[old,size,pairs+ins+del,pairs,ins,del])
  assert.deepEqual([t.frames,t.currentFrames,t.priorFrames],[frames,size,old])
  for (const scan of [t.quick,t]) {
    assert.deepEqual(scan.edits,edits)
    assert.deepEqual(scan.reasons,reasons)
    assert.deepEqual(scan.spans,t.spans)
    assert.equal(scan.repeated,repeated)
    assert.equal(scan.frames,frames)
  }
  assert.deepEqual([count(masks),count(edits),count(masks.map((m,i)=>!edits[i] && m))],[changed,editChanged,outputOnly])
  const editOnly=editChanged-(changed-outputOnly)
  assert(editOnly>=0)
  const counts=[1,2,4,8,16,32,64,128].map(bit=>freq(reasons,bit))
  const labels=['quick_1280','only_1280']
  if (kind==='mix') {
    labels.push('paired_1440')
    assert.deepEqual([ko,en,ja,editChanged],[20,0,1,41])
    assert(edits.every((m,i)=>m===(i>=44&&i<56?32:i>=78&&i<86?64:i>=96&&i<116?4:i===175?16:0)))
  }
  if (kind==='effects') {
    labels.push('reasons_1280','reasons_1440')
    assert.deepEqual([prep.baseline.hash,prep.updated.hash],[prior.hash,current.hash])
    assert.deepEqual(counts,[7,6,16,25,72,48,48,9])
    assert.equal(reasons[48],4+8+16+128)
    assert(t.reason)
  }
  if (kind==='voice') {
    labels.push('patch_1280')
    assert.equal(counts[5],48)
  }
  if (kind==='legacy' || kind==='same') {
    assert.deepEqual([editChanged,outputOnly,changed],kind==='same'?[0,0,0]:[0,90,90])
    assert.equal(prior.hash===current.hash,kind==='same')
  }
  if (!pairs) assert.deepEqual([video,audio,ko,en,ja,changed,editChanged,outputOnly],[0,0,0,0,0,frames,frames,0])
  if (kind==='extended') {
    labels.push('last_1440')
    assert.deepEqual([editChanged,changed,outputOnly],[12,30987,30975])
    assert(edits.every((m,i)=>m===(i>=21600 && i<21612 ? 32 : 0)))
    assert(t.quickUiMs<t.uiMs && repeated)
    const [previous]=read(join(root,'10단계','장편독립대조.json')).results
    assert.deepEqual([current,prior,masks],[previous.current,previous.prior,previous.masks])
  }
  for (const label of labels) {
    const s=t.screens.find(s=>s.label===label)
    assert(s && !s.overflow.length,run+' '+label)
    assert.deepEqual(s.window,label.includes('1280')?[1280,800]:[1440,900])
    assert(readFileSync(join(folder('s11'+run),label+'.png')).length>10000)
    screens.push([run,label])
  }
  assert.deepEqual(keep(run,prep?2:0).map(e=>e.event_type),
    prep?['timeline_edited','timeline_exported','timeline_edited','timeline_exported']:[])
  assert(t.scanMs>0 && t.uiMs>0 && t.quickMs>0 && t.quickUiMs>0)
  rows.push({run,prior:priorFrames,current:currentFrames,frames,paired,added,removed,video,audio,ko,en,ja,changed,
    editChanged,outputOnly,editOnly,editVideo:freq(edits,1),editAudio:freq(edits,2),counts,reason:t.reason,
    repeated,quickMs:t.quickMs,quickUiMs:t.quickUiMs,scanMs:t.scanMs,uiMs:t.uiMs})
}
for (const run of ['tamper01','current01','link01','unlock01']) {
  const unlock=run==='unlock01'
  use(run,unlock?'editrecordunlock':'editrecordbad')
  assert.deepEqual(keep(run,0).map(e=>e.event_type),unlock?['take_locked']:[])
}
const fixed=use('fixed04','editchanges')
assert(fixed.masks.length===164 && fixed.masks.every(mask=>mask===0 || mask===1))
assert.equal(count(fixed.masks),90)
assert.equal(keep('fixed04',0).length,0)
const issued=use('delivery04','editeditions')
const reopened=use('delivery04','editreceipt')
assert.equal(issued.receipt.hash,reopened.receipt.hash)
assert.equal(keep('delivery04',1).length,1)
const stop=use('cancel02','editrecordstop')
const race=use('race03','editrecordrace')
assert(stop.stopMs>0)
assert.match(race.rejected,/바뀌었/)
assert.equal(race.savedRev,race.rev+1)
assert.deepEqual(race.events.slice(0,2),['기록 비교 요청','편집 저장 요청'])
assert.equal(keep('cancel02',0).length,0)
assert.deepEqual(keep('race03',0).map(e=>e.event_type),['timeline_edited'])
const [long]=rows.filter(r=>r.run==='long01')
const {current,prior}=find(long.run)
for (const t of [stop,race]) {
  assert.deepEqual([t.currentFrames,t.priorFrames],[43212,43200])
  assert.deepEqual([t.current.id,t.prior.id,t.current.hash,t.prior.hash],[current.id,prior.id,current.hash,prior.hash])
}
const stats=(values)=>{
  const v=[...values].sort((a,b)=>a-b)
  return {n:v.length,min:v[0],median:(v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2,max:v.at(-1)}
}
const times={}
for (const key of ['quickMs','quickUiMs','scanMs','uiMs']) {
  times[key]=stats(rows.filter(r=>r.run.startsWith('mix')).map(r=>r[key]))
}
const counts = (events)=>({launches:events.length,passed:events.filter(e=>e.ok).length,
  checks:events.reduce((s,e)=>s+(e.checks||0),0)})
// UI timing on the final build. Re-use the decoded results only after matching every byte of the publications.
const replay=[]
for (const [run,source] of [['key01','mix01'],['long02','long01']]) {
  const t=use(run,'editrecord')
  const expected=find(source)
  const first=read(join(folder('s11'+source),'editrecord.json'))
  assert.equal(formal.find(e=>e.run==='P3-s11'+run).from,formal.find(e=>e.run==='P3-s11'+source).from)
  assert.equal(keep(run,0).length,0)
  assert(t.viewKeys && t.quickUiMs>0 && t.uiMs>0)
  if (run==='long02') assert(t.quickUiMs<t.uiMs)
  for (const key of ['rev','aligned','prior','current','priorFrames','currentFrames','quick','spans','repeated'])
    assert.deepEqual(t[key],first[key],run+' '+key)
  for (const key of ['frames','edits','reasons','masks']) assert.deepEqual(t[key],expected[key],run+' '+key)
  assert.deepEqual(t.screens.map(s=>s.label),first.screens.map(s=>s.label))
  for (const s of t.screens) {
    assert(!s.overflow.length)
    assert.deepEqual(s.window,s.label.includes('1280')?[1280,800]:[1440,900])
    assert(readFileSync(join(folder('s11'+run),s.label+'.png')).length>10000)
    screens.push([run,s.label])
  }
  replay.push({run,source,quickMs:t.quickMs,quickUiMs:t.quickUiMs,scanMs:t.scanMs,uiMs:t.uiMs,
    speedup:t.uiMs/t.quickUiMs,viewKeys:t.viewKeys})
}
const totals={pairs:rows.length,screens:screens.length}
for (const k of ['prior','current','frames','paired','added','removed','changed','editChanged','outputOnly','editOnly']) {
  totals[k]=rows.reduce((sum,r)=>sum+r[k],0)
}
assert.equal(totals.frames,totals.paired+totals.added+totals.removed)
totals.outputFields=5*totals.paired
totals.reasons=8*totals.paired
totals.priorFiles=retained.reduce((n,r)=>n+r.keptFiles,0)
totals.priorEvents=retained.reduce((n,r)=>n+r.previous,0)
assert.equal(retained.length,22)
const summary={ok:true,rows,times,totals,replay,formal:counts(formal),all:counts(history),
  failed:history.filter(e=>!e.ok).map(e=>[e.run,e.scenario]),retained,screens,
  fixed:{frames:fixed.masks.length,changed:count(fixed.masks),uiMs:fixed.uiMs},
  delivery:{copyMs:issued.deliverMs,receiptMatch:true},
  long:{speedup:long.uiMs/long.quickUiMs,stopMs:stop.stopMs,saveMs:race.saveMs,
    rejectMs:race.rejectMs,sequence:race.events,revision:race.savedRev,shownMs:stop.shownMs}}
assert.equal(summary.formal.launches,24)
console.log(JSON.stringify(summary,null,2))
