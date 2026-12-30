// Verify the measured runs, including the real app's audit history, after the independent decode.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, lstatSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '9단계')
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const history = readFileSync(join(qa, '실행이력.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
const evidence = read(join(qa, '독립대조.json'))
const find = (run) => {
  const matches = evidence.results.filter((v) => v.run === 'P3-s9' + run)
  assert.equal(matches.length,1,run)
  const [x] = matches
  assert(x.ok && x.frames===164 && x.mismatches.length===0,run)
  return x
}
const formal = []
const folder = (key) => join(root,'앱-P3-'+key)
const use = (run, scenario) => {
  const found = history.filter((v) => v.run === 'P3-s9'+run && v.scenario === scenario)
  assert.equal(found.length,1,run+' '+scenario)
  const [event] = found
  const trace = read(join(folder('s9'+run),scenario+'.json'))
  assert(event.ok && event.status===0 && trace.ok && trace.background && trace.errors.length===0,run)
  assert.equal(trace.checks.length,event.checks)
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
  const event=formal.find(e=>e.run==='P3-s9'+run)
  const before=inventory('s7'+event.from)
  const after=inventory('s9'+run)
  assert.deepEqual(after.entries.slice(0,before.entries.length),before.entries)
  const extra=after.entries.slice(before.entries.length)
  const exports=extra.filter(e=>e.event_type==='timeline_exported')
  assert.equal(exports.length,expected,run)
  assert(before.files.every((file)=>after.files.includes(file)))
  assert.equal(after.files.length-before.files.length,expected)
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
for (const prefix of ['old','new']) for (let i=1;i<=5;i++) {
  const run=prefix+'0'+i
  const old=prefix==='old'
  if (!old) use(run,'editchangeprep')
  const t=use(run,'editchanges')
  const {current,prior,video,audio,ko,en,ja,masks,changed,outside,mp4Equal}=find(run)
  assert.deepEqual(t.masks,masks)
  assert.deepEqual([t.current.id,t.prior.id],[current.id,prior.id])
  assert(!mp4Equal)
  if (old) {
    assert.deepEqual([prior.rev,current.rev,video,audio,ko,en,ja],[29,31,i===4?90:0,0,0,0,0])
  } else {
    assert.deepEqual([prior.rev,current.rev,ko,en,ja],[32,33,20,2,3])
    assert(video>0 && audio>0 && outside>0)
    for (const name of ['changes_1280','outside_1440','korean','resumed'])
      assert(t.screens.some(s=>s.label===name && !s.overflow.length))
  }
  const extra=keep(run,old?0:3)
  assert.equal(extra.length,old?0:5)
  assert(t.uiMs>0 && t.scanMs>0)
  rows.push({run,frames:t.frames,video,audio,ko,en,ja,changed,outside,uiMs:t.uiMs,scanMs:t.scanMs})
}
// Copying a legacy reference must not be confused with comparing it to its re-encode.
const same='receipt04'
const issued=use(same,'editeditions')
const reopened=use(same,'editreceipt')
const match=use(same,'editchanges')
const proof=find(same)
assert.deepEqual(match.masks,proof.masks)
assert.equal(issued.receipt.hash,reopened.receipt.hash)
assert.equal(proof.prior.hash,issued.receipt.hash)
assert.equal(proof.changed,0)
assert(proof.mp4Equal)
assert.equal(keep(same,1).length,1)

for(const run of ['badmovie','nosrt','linksrt','badmeta','badcurrent','unlocked']){
  use(run,run==='unlocked'?'editchangeunlock':'editchangebad')
  const added=keep(run,0)
  if(run!=='unlocked') assert.equal(added.length,0)
}
const long='long01'
use(long,'editchangelong')
const stop=use(long,'editchangestop')
const race=use(long,'editchangerace')
assert.equal(stop.frames,43200)
assert.equal(race.frames,43200)
assert.match(stop.stopped,/중단/)
assert.match(race.rejected,/바뀌었/)
assert(race.saveMs < race.rejectMs)
assert.equal(keep(long,1).length,2)

// Full-length control. Confirm the separately issued copy independently, byte for byte.
const extended='complete01'
use(extended,'editchangelong')
const completed=use(extended,'editchanges')
assert.equal(completed.changed,0)
assert.equal(completed.frames,43200)
assert(completed.uiMs>0 && completed.lastMs>0 && completed.screens.some(s=>s.label==='longlast'))
assert.equal(keep(extended,1).length,1)
const full=inventory('s9'+extended)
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
for(const prefix of ['old','new','']){
  const subset=rows.filter((r)=>r.run.startsWith(prefix))
  times[prefix||'all']={scanMs:stats(subset.map(r=>r.scanMs)),uiMs:stats(subset.map(r=>r.uiMs))}
}
const counts = (events)=>({launches:events.length,passed:events.filter(e=>e.ok).length,
  checks:events.reduce((s,e)=>s+(e.checks||0),0)})
const summary={ok:true,frames:rows.reduce((n,r)=>n+r.frames,0),fieldsPerFrame:5,rows,times,
  same:{prior:proof.prior.id,current:proof.current.id,mp4Equal:true,changed:0,copyMs:issued.deliverMs},
  complete:{frames:completed.frames,changed:completed.changed,identicalFiles:true,uiMs:completed.uiMs,lastMs:completed.lastMs},
  long:{stopMs:stop.stopMs,saveMs:race.saveMs,rejectionMs:race.rejectMs,afterSaveMs:race.rejectMs-race.saveMs},
  retained,formal:counts(formal),all:counts(history),
  failed:history.filter(e=>!e.ok).map(e=>[e.run,e.scenario])}
assert.equal(summary.frames,1640)
assert.equal(summary.formal.launches,29)
console.log(JSON.stringify(summary,null,2))
