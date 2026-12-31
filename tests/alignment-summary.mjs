// Verify the measured runs, including the real app's audit history, after the independent decode.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '10단계')
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const history = readFileSync(join(qa, '실행이력.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
const evidence = read(join(qa, '독립대조.json'))
const find = (run) => {
  const matches = evidence.results.filter((v) => v.run === 'P3-s10' + run)
  assert.equal(matches.length,1,run)
  const [x] = matches
  assert(x.ok && x.mismatches.length===0,run)
  return x
}
const formal = []
const folder = (key) => join(root,'앱-P3-'+key)
const use = (run, scenario) => {
  const found = history.filter((v) => v.run === 'P3-s10'+run && v.scenario === scenario)
  assert.equal(found.length,1,run+' '+scenario)
  const [event] = found
  const trace = read(join(folder('s10'+run),scenario+'.json'))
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
  const event=formal.find(e=>e.run==='P3-s10'+run)
  const before=inventory(event.from.startsWith('s9') ? event.from : 's7'+event.from)
  const after=inventory('s10'+run)
  assert.deepEqual(after.entries.slice(0,before.entries.length),before.entries)
  const extra=after.entries.slice(before.entries.length)
  const exports=extra.filter(e=>e.event_type==='timeline_exported')
  assert.equal(exports.length,expected,run)
  assert(before.files.every((file)=>after.files.includes(file)))
  assert.equal(after.files.length-before.files.length,expected)
  for (const path of before.files) {
    execFileSync('/usr/bin/diff',['-qr',join(before.work,'06_최종',path),join(after.work,'06_최종',path)])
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
const edits=['timeline_edited','timeline_exported','timeline_edited','timeline_exported']
const samples=[
  ...Array.from({length:5},(_,i)=>['mix0'+(i+1),'mix',164,168,156,12,8]),
  ['short01','short',164,144,144,0,20],
  ['ends01','ends',164,176,164,12,0],
  ['equal01','equal',164,164,152,12,12],
  ['none01','none',44,72,0,72,44],
]
assert.equal(evidence.results.length,samples.length)
for (const [run,kind,old,size,pairs,ins,del] of samples) {
  const prep=use(run,'editalign'+kind)
  const t=use(run,'editalign')
  const {current,prior,currentFrames,priorFrames,frames,paired,added,removed,video,audio,ko,en,ja,changed,masks,repeated}=find(run)
  assert.deepEqual(t.masks,masks)
  assert(t.aligned && t.repeated===repeated && !t.errors.length)
  assert.deepEqual([t.current.id,t.prior.id,t.current.hash,t.prior.hash],[current.id,prior.id,current.hash,prior.hash])
  assert.deepEqual([prep.baseline.hash,prep.updated.hash],[prior.hash,current.hash])
  assert.deepEqual([prior.rev,current.rev],[32,33])
  assert.deepEqual([priorFrames,currentFrames,frames,paired,added,removed],[old,size,pairs+ins+del,pairs,ins,del])
  assert.deepEqual([t.frames,t.currentFrames,t.priorFrames],[frames,size,old])
  if(kind==='mix') assert.deepEqual([ko,en,ja],[20,0,1])
  if(kind==='equal') assert(t.fixedMs>0)
  if(!pairs) assert.deepEqual([video,audio,ko,en,ja,changed],[0,0,0,0,0,frames])
  const screens=kind==='mix'?['added_1280','removed_1280','paired_1440','returned']:['edge_1280']
  for (const label of screens) {
    const s=t.screens.find(s=>s.label===label)
    assert(s && !s.overflow.length)
    assert.deepEqual(s.window,label.includes('1280')?[1280,800]:[1440,900])
    assert(readFileSync(join(folder('s10'+run),label+'.png')).length>10000)
  }
  assert.deepEqual(keep(run,2).map(e=>e.event_type),edits)
  assert(t.scanMs>0 && t.uiMs>0)
  rows.push({run,prior:priorFrames,current:currentFrames,frames,paired,added,removed,video,audio,ko,en,ja,changed,
    repeated,scanMs:t.scanMs,uiMs:t.uiMs,fixedMs:t.fixedMs})
}
for(const run of ['tamper01','current01','link01','unlock01']) {
  const unlock=run==='unlock01'
  use(run,'editalignmix')
  use(run,unlock?'editalignunlock':'editalignbad')
  const extra=keep(run,2)
  assert.deepEqual(extra.slice(0,4).map(e=>e.event_type),edits)
  assert.deepEqual(extra.slice(4).map(e=>e.event_type),unlock?['take_locked']:[])
}
const old=use('legacy04','editchanges')
assert.equal(old.masks.length,164)
assert(old.masks.every(mask=>mask===0 || mask===1))
assert.equal(old.masks.filter(Boolean).length,90)
assert.equal(keep('legacy04',0).length,0)
const same='delivery04'
const issued=use(same,'editeditions')
const reopened=use(same,'editreceipt')
const match=use(same,'editchanges')
assert.equal(issued.receipt.hash,reopened.receipt.hash)
assert.equal(match.prior.hash,issued.receipt.hash)
assert.equal(match.current.hash,issued.receipt.hash)
assert(match.masks.length===164 && match.masks.every(m=>m===0))
assert.equal(keep(same,1).length,1)
const long='large01'
const completed=use(long,'editalignlong')
const stop=use(long,'editalignstop')
const race=use(long,'editalignrace')
for(const t of [completed,stop,race]) {
  assert.deepEqual([t.currentFrames,t.priorFrames],[43200,43200])
  assert.deepEqual(t.current,completed.current)
  assert.deepEqual(t.prior,completed.prior)
}
assert(completed.uiMs>0 && completed.lastMs>0 && completed.screens.some(s=>s.label==='longlast' && !s.overflow.length))
assert(stop.stopMs>0 && stop.elapsedMs>stop.stopMs)
assert.match(race.rejected,/바뀌었/)
assert(race.saveMs<race.rejectMs)
assert.deepEqual(keep(long,0).map(e=>e.event_type),['timeline_edited'])
const full=inventory('s10'+long)
function longOutput(ref) {
  const e=full.entries.find(e=>e.id===ref.id)
  assert(e && e.event_type==='timeline_exported' && ref.hash===e.artifact_sha256)
  assert.equal(JSON.parse(e.payload_json).frames,43200)
  const file=join(full.work,e.target_id)
  assert(file.startsWith(join(full.work,'06_최종')+'/') && file.endsWith('/최종.mp4'))
  assert.deepEqual(readdirSync(dirname(file)).map(s=>s.normalize()).sort(),['최종.mp4','파일목록.json'])
  for(const path of [file,join(dirname(file),'파일목록.json')]) {
    assert(realpathSync(path).normalize()===path.normalize() && lstatSync(path).nlink===1)
  }
  return file
}
const a=longOutput(completed.prior), b=longOutput(completed.current)
assert.notEqual(a,b)
execFileSync('/usr/bin/cmp',['-s',a,b])
execFileSync('/usr/bin/cmp',['-s',join(dirname(a),'파일목록.json'),join(dirname(b),'파일목록.json')])
const info=JSON.parse(execFileSync('ffprobe',['-v','error','-threads','1','-protocol_whitelist','file','-f','mov',
  '-enable_drefs','0','-select_streams','v:0','-show_entries','stream=width,height,nb_frames,duration,avg_frame_rate','-of','json',a]))
assert.deepEqual(info.streams,[{width:480,height:854,nb_frames:'43200',duration:'1800.000000',avg_frame_rate:'24/1'}])

const stats=(values)=>{
  const v=[...values].sort((a,b)=>a-b)
  return {n:v.length,min:v[0],median:(v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2,max:v.at(-1)}
}
const times={}
for(const prefix of ['mix','']){
  const subset=rows.filter((r)=>r.run.startsWith(prefix))
  times[prefix||'all']={scanMs:stats(subset.map(r=>r.scanMs)),uiMs:stats(subset.map(r=>r.uiMs))}
}
const counts = (events)=>({launches:events.length,passed:events.filter(e=>e.ok).length,
  checks:events.reduce((s,e)=>s+(e.checks||0),0)})
const totals={}
for (const k of ['prior','current','frames','paired','added','removed','changed']) totals[k]=rows.reduce((sum,r)=>sum+r[k],0)
totals.fields=5*totals.paired
assert.deepEqual([totals.frames,totals.paired,totals.added,totals.removed,totals.fields],[1512,1240,156,116,6200])
const stretch='stretch01'
const insert=use(stretch,'editaligninsert')
const scan=use(stretch,'editalignstretch')
const proof=read(join(qa,'장편독립대조.json'))
assert(proof.ok && proof.results.length===1)
const measured=proof.results[0]
assert(measured.run==='P3-s10'+stretch && measured.ok && !measured.mismatches.length)
assert.deepEqual([measured.priorFrames,measured.currentFrames,measured.paired,measured.added,measured.removed],
  [43200,43212,43200,12,0])
assert.deepEqual([measured.current.id,measured.current.hash,measured.prior.id,measured.prior.hash],
  [scan.current.id,scan.current.hash,completed.current.id,completed.current.hash])
assert.equal(scan.current.hash,insert.updated.hash)
assert.deepEqual(measured.masks,scan.masks)
assert.deepEqual(keep(stretch,1).map(e=>e.event_type),edits.slice(0,2))
assert(scan.repeated && scan.uiMs>0 && scan.scanMs>0 && scan.lastMs>0)
for (const label of ['inserted','differentlast']) {
  assert(scan.screens.some(s=>s.label===label && !s.overflow.length))
  assert(readFileSync(join(folder('s10'+stretch),label+'.png')).length>10000)
}
const {video,audio,ko,en,ja,changed,frames,paired,added,removed}=measured
const longEdit={frames,paired,added,removed,video,audio,ko,en,ja,changed,
  exportMs:insert.timings[0].ms,scanMs:scan.scanMs,uiMs:scan.uiMs,lastMs:scan.lastMs}
const combined={pairs:rows.length+1,positions:totals.frames+frames,paired:totals.paired+paired,
  fields:totals.fields+paired*5,added:totals.added+added,removed:totals.removed+removed}
const summary={ok:true,rows,times,totals,longEdit,combined,formal:counts(formal),all:counts(history),failed:history.filter(e=>!e.ok).map(e=>[e.run,e.scenario]),
  retained,legacy:{frames:old.masks.length,changed:old.masks.filter(Boolean).length,uiMs:old.uiMs},
  delivery:{frames:match.masks.length,copyMs:issued.deliverMs,uiMs:match.uiMs,changed:0},
  large:{frames:completed.frames,identicalFiles:true,uiMs:completed.uiMs,lastMs:completed.lastMs,stopMs:stop.stopMs,
    elapsedMs:stop.elapsedMs,saveMs:race.saveMs,rejectMs:race.rejectMs,afterSaveMs:race.rejectMs-race.saveMs}}
assert.equal(summary.formal.launches,35)
console.log(JSON.stringify(summary,null,2))
