// Verify the measured runs, including the real app's audit history, after independent source and SRT checks.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '13단계')
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const history = readFileSync(join(qa, '실행이력.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
const proof = read(join(qa,'구간독립대조.json'))
const evidence = proof.results
assert(proof.ok && proof.passed===11 && proof.total===11 && evidence.length===11)
const find = (run) => {
  const matches = evidence.filter((v) => v.run === 'P3-s13' + run)
  assert.equal(matches.length,1,run)
  const [x] = matches
  assert(x.ok && x.mismatches.length===0,run)
  return x
}
const formal = []
const folder = (key) => join(root,'앱-P3-'+key)
const use = (run, scenario) => {
  const found = history.filter((v) => v.run === 'P3-s13'+run && v.scenario === scenario)
  assert.equal(found.length,1,run+' '+scenario)
  const [event] = found
  const trace = read(join(folder('s13'+run),scenario+'.json'))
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
    const entries=db.prepare('select id,actor,project_id,step_no,event_type,target_id,artifact_sha256,payload_json from audit_events order by id').all()
    const files=readdirSync(join(work,'06_최종')).map((s)=>s.normalize()).sort()
    assert(!files.some((name)=>name.startsWith('.edit-')))
    const {v,rev}=db.prepare("select v,rev from docs where k='production'").get()
    const {timeline,...body}=JSON.parse(v)
    const board=db.prepare('select graph_json from canvas_boards').get().graph_json
    const delivery=JSON.parse(db.prepare("select v from docs where k='delivery'").get().v)
    return {entries,files,work,timeline,rev,body,board,delivery}
  } finally {db.close()}
}
const retained=[]
function keep(run,expected) {
  const event=formal.find(e=>e.run==='P3-s13'+run)
  const before=inventory(event.from)
  const after=inventory('s13'+run)
  assert.deepEqual(after.entries.slice(0,before.entries.length),before.entries)
  const extra=after.entries.slice(before.entries.length)
  const exports=extra.filter(e=>e.event_type==='timeline_exported')
  assert.equal(exports.length,expected,run)
  assert(before.files.every((file)=>after.files.includes(file)))
  assert.equal(after.files.length-before.files.length,expected + extra.filter(e=>e.event_type==='copyright_exported').length)
  const damaged = ['badprior','badlink'].includes(event.group)
  const rev = 32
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
  assert.deepEqual(before.body,after.body,run+' 비편집 정보 유지')
  assert.deepEqual(before.board,after.board,run+' 그래프 보존')
  return {before,after,extra,exports}
}
const screens = []
const rows = []
const groups = {
  mix: ['make', 'back'],
  extended: ['long'],
  equal: ['map'],
  none: ['map'],
  effects: ['map'],
  legacy: ['legacy'],
  same: ['legacy'],
  release: ['release', 'persist'],
  guard: ['guard'],
  race: ['race', 'inactive'],
  unlock: ['unlock'],
  badprior: ['seed', 'bad'],
  badlink: ['seed', 'bad'],
  dirty: ['dirty'],
  languages: ['langs'],
}
const tasks = [
  ['release', 'release01'],
  ['guard', 'guard01'],
  ['race', 'race01'],
  ['equal', 'equal01'],
  ['effects', 'effects01'],
  ['none', 'none01'],
  ['legacy', 'legacy01'],
  ['same', 'same01'],
  ['badprior', 'badprior01'],
  ['badlink', 'badlink01'],
  ['unlock', 'unlock01'],
  ['dirty', 'dirty01'],
  ['extended', 'long01'],
  ['mix', 'mix01'],
  ['mix', 'mix02'],
  ['mix', 'mix03'],
  ['mix', 'mix04'],
  ['mix', 'mix05'],
  ['languages', 'langs01'],
]
const payload = e => JSON.parse(e.payload_json)
function runCase(run, kind) {
  const trace = use(run,'editnote'+kind)
  for (const screen of trace.screens) {
    const path = join(folder('s13'+run),screen.label+'.png')
    assert(lstatSync(path).isFile())
    const image = readFileSync(path)
    assert(image.length>10000 && !screen.overflow.length)
    assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],screen.window)
    assert(['1440,900','1280,800'].includes(screen.window.join()))
    screens.push([run,screen.label,...screen.window])
  }
  if (['make','back','long'].includes(kind)) {
    assert.equal(trace.areas.length,trace.screens.length)
    for (const {boxes,w,h} of trace.areas) {
      assert.deepEqual([w,h],kind==='make'?[1280,800]:[1440,900])
      assert(boxes.length>=6 && boxes.every(([,l,t,r,b,x])=>Math.min(l,t,r,b)>=0 && x<=1))
    }
    for(const k of ['openMs','seekMs','saveMs']) assert(Number.isInteger(trace[k]) && trace[k]>0)
    rows.push({run,kind,openMs:trace.openMs,seekMs:trace.seekMs,saveMs:trace.saveMs,landing:trace.landing})
  }
  return trace
}
function journal(events, extra) {
  const logs=extra.filter(e=>e.event_type.startsWith('review_note_'))
  const final=(id)=>events.find(e=>e.id===id && e.event_type==='timeline_exported' && payload(e).kind==='final')
  const notes=new Map()
  return logs.map(e=>{
    const {id,note,current,rev}=payload(e)
    const {source,stamp,category,text,resolved,start,end}=note
    const item=final(source.id), live=final(current.id)
    assert(e.actor==='human' && e.step_no===6 && e.project_id===e.target_id)
    assert(item && live && item.id<e.id && live.id<e.id)
    assert.equal(payload(item).stamp,stamp)
    assert.equal(payload(item).rev,note.rev)
    assert.equal(payload(live).rev,current.rev)
    assert.equal(current.hash,live.artifact_sha256)
    assert.equal(source.hash,item.artifact_sha256)
    assert.equal(e.artifact_sha256,source.hash)
    assert(start>=0 && start<=end && end<payload(item).frames)
    assert(['sound','picture','captions','other'].includes(category))
    assert(text.trim() && text.trim()===text && Array.from(text).length<=500)
    assert(resolved===null || resolved===current.id)
    const anchor={source,start,end,stamp,rev:note.rev}
    if(e.event_type==='review_note_added') {
      assert(id===null && resolved===null)
      notes.set(e.id,anchor)
    } else {
      assert.equal(e.event_type,'review_note_updated')
      assert.deepEqual(anchor,notes.get(id))
    }
    return {event:e.id,note:id??e.id,current:current.id,rev,text,resolved,start,end,category}
  })
}
function proofFiles(run,events,after,logs) {
  const record=events.filter(e=>e.event_type==='copyright_exported')
  assert.equal(record.length,1)
  const dir=dirname(join(after.work,record[0].target_id))
  const backup=join(folder('s13'+run),'백업')
  const files=readdirSync(dir).map(s=>join(dir,s))
  const snapshots=readdirSync(backup).map(s=>join(backup,s))
  assert(files.length>=9 && snapshots.length===1)
  assert.deepEqual(read(snapshots[0]).body,{...after.body,timeline:after.timeline})
  const history=read(join(dir,'제작_이력.json'))
  assert(history.length>0 && history.every(r=>!r.kind.startsWith('review_note_')))
  for (const file of [...files,...snapshots]) {
    assert(lstatSync(file).isFile())
    const body=readFileSync(file,'utf8')
    assert(!body.includes('review_note_') && !body.includes('검토 메모') && !logs.some(log=>body.includes(log.text)))
  }
  return {documents:files.length,backups:snapshots.length,audit:history.length}
}
const eventsByGroup={mix:4,extended:1,release:3,legacy:1,same:1,guard:4,race:2,unlock:1,badprior:1,badlink:1}
const checks=[]
let privacy,sequence
for(const [group,run] of tasks) {
  const traces=groups[group].map(kind=>runCase(run,kind))
  const {before,after,extra,exports}=keep(run,group==='release'?2:0)
  const [trace,back]=traces
  const logs=journal(after.entries,extra)
  assert.equal(logs.length,eventsByGroup[group]??0,run+' 기록 수')
  const probes=traces.flatMap(t=>t.probes??[])
  if (!['legacy','same'].includes(group) && probes.length) {
    const check=find(run)
    assert.equal(probes.length,check.probes)
    assert.equal(check.frames,probes.reduce((sum,p)=>sum+p.end-p.start+1,0))
  }
  if(group!=='release' && group!=='race') {
    assert.equal(before.rev,after.rev,run)
    assert.deepEqual(before.timeline,after.timeline,run)
    assert.deepEqual(before.delivery,after.delivery,run)
    if(group!=='unlock') assert.equal(extra.length,logs.length,run+' 메모 이외 변경 없음')
  } else assert.equal(before.rev+1,after.rev)
  if(group==='mix') {
    const [added,edited,done,reopened]=logs
    assert.equal(trace.current.frames,168)
    assert.equal(trace.prior.frames,164)
    assert.equal(back.cursor,added.event)
    assert.equal(added.category,'sound')
    assert.equal(edited.category,'captions')
    assert.notEqual(added.text,edited.text)
    assert.deepEqual(logs.map(l=>l.resolved),[null,null,trace.current.id,null])
    assert.equal(done.text,reopened.text)
    assert.equal(edited.text,reopened.text)
    assert(logs.every(l=>l.start===84 && l.end===100 && l.note===added.event))
    assert.equal(back.landing,88)
    assert.deepEqual(probes[0].counts,{same:44,moved:100,missing:8,repeated:12})
    assert.deepEqual(probes[2].matches,[44,150])
    assert.deepEqual(probes.map(p=>p.currentIndex),[88,null,null,150,88])
  } else if(group==='extended') {
    assert.equal(trace.prior.frames,43200)
    assert.equal(trace.current.frames,43212)
    assert.equal(trace.landing,21600)
    assert.equal(probes[0].matches.length,301)
    assert.equal(probes[0].counts.repeated,43200)
    assert.equal(probes[1].counts.same,43212)
    assert.equal(logs[0].end-logs[0].start+1,43200)
  } else if(group==='release') {
    sequence=trace.sequence
    assert.deepEqual(sequence,[trace.current.id,exports[0].id,null,exports[1].id])
    assert.deepEqual(logs.map(l=>l.resolved),[null,trace.current.id,exports[1].id])
    assert.equal(payload(exports[1]).origin.id,trace.prior.id)
    const source=before.entries.find(e=>e.id===trace.prior.id)
    assert.deepEqual(after.timeline,payload(source).timeline)
    assert.deepEqual(before.timeline,payload(exports[0]).timeline)
    execFileSync('/usr/bin/diff',['-qr',dirname(join(before.work,source.target_id)),dirname(join(after.work,exports[1].target_id))])
    privacy=proofFiles(run,extra,after,logs)
  } else if(group==='race') {
    assert.equal(logs[1].resolved,trace.current.id)
    assert.equal(after.timeline.burn,!before.timeline.burn)
  } else if(group==='languages') {
    assert.deepEqual(probes.map(p=>p.index),[24,25,26,48,90])
    for(const key of ['ja','ko','en']) {
      assert(probes.some(p=>p.sourceCaptions[key] && p.currentCaptions[key]))
    }
    assert(probes[1].sourceCaptions.ja && !probes[1].currentCaptions.ja)
  } else if(group==='guard') {
    assert.equal(logs[0].text.length,500)
    assert.notEqual(logs[0].note,logs[3].note)
  }
  checks.push({group,run,events:logs.length,anchor:trace.prior.id,current:trace.current.id,
    frames:[trace.prior.frames,trace.current.frames],counts:probes[0]?.counts})
}
const counts = events=>({launches:events.length,passed:events.filter(e=>e.ok).length,
  checks:events.reduce((s,e)=>s+(e.checks||0),0)})
function timings(kind) {
  const values=rows.filter(r=>r.kind===kind)
  assert.equal(values.length,5)
  return Object.fromEntries(['openMs','seekMs','saveMs'].map(key=>{
    const samples=values.map(r=>r[key]).sort((a,b)=>a-b)
    return [key,{min:samples[0],median:samples[2],max:samples[4]}]
  }))
}
const totals={
  copies:retained.length,screens:screens.length,events:checks.reduce((s,r)=>s+r.events,0),
  probes:evidence.reduce((s,r)=>s+r.probes,0),frames:evidence.reduce((s,r)=>s+r.frames,0),
  previousFolders:retained.reduce((s,r)=>s+r.keptFiles,0),priorEvents:retained.reduce((s,r)=>s+r.previous,0),
}
assert.equal(formal.length,28)
assert.equal(retained.length,19)
console.log(JSON.stringify({ok:true,formal:counts(formal),all:counts(history),totals,sequence,privacy,
  times:{make:timings('make'),back:timings('back'),long:rows.find(r=>r.kind==='long')},rows,checks,
  failed:history.filter(e=>!e.ok).map(e=>[e.run,e.scenario]),retained,screens},null,2))
