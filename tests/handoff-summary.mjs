// Verify the measured runs, including prior files and events, after independently reading the exchange documents.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '14단계')
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const history = readFileSync(join(qa, '실행이력.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
const proof = read(join(qa,'교환독립대조.json'))
const evidence = proof.results
assert(proof.ok && proof.passed===19 && proof.total===19 && evidence.length===19)
const find = (run) => {
  const matches = evidence.filter((v) => v.run === 'P3-s14' + run)
  assert.equal(matches.length,1,run)
  const [x] = matches
  assert(x.ok && x.mismatches.length===0,run)
  return x
}
const formal = []
const folder = (key) => join(root,'앱-P3-'+key)
const use = (run, scenario) => {
  const found = history.filter((v) => v.run === 'P3-s14'+run && v.scenario === scenario)
  assert.equal(found.length,1,run+' '+scenario)
  const [event] = found
  const trace = read(join(folder('s14'+run),scenario+'.json'))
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
    const files=['04_편집','06_최종'].flatMap(slot=>readdirSync(join(work,slot)).map(s=>join(slot,s.normalize()))).sort()
    assert(!files.some((name)=>name.includes('/.edit-')))
    const {v,rev}=db.prepare("select v,rev from docs where k='production'").get()
    const {timeline,...body}=JSON.parse(v)
    const board=db.prepare('select graph_json from canvas_boards').get().graph_json
    const delivery=JSON.parse(db.prepare("select v from docs where k='delivery'").get().v)
    return {entries,files,work,timeline,rev,body,board,delivery}
  } finally {db.close()}
}

const cases = [["mix","mix01"],["extended","long01"],["during","during01"],["sheet","sheet01"],["dirty","dirty02"],["mix","mix02"],["mix","mix03"],["mix","mix04"],["mix","mix05"],["cross","cross02"],["effects","effects02"],["talk","talk02"],["guard","guard02"],["cancel","cancel02"],["race","race02"],["unlock","unlock02"],["replace","replace02"],["badcurrent","badcurrent02"],["badlink","badlink02"],["base","base02"],["original","original02"],["legacy","legacy03"],["mix","check01"],["mix","check02"],["mix","check03"],["mix","check04"],["mix","check05"],["extended","long02"],["cross","cross03"]]
const steps = {
  mix: ['make','back'], extended: ['make','back'], cross: ['prepare','make'],
  badlink: ['make','bad'], badcurrent: ['make','bad'], replace: ['make','replace'],
  legacy: ['legacy'], base:['original'], original:['original'], sheet:['make','sheet'],
  effects:['make'], talk:['make'], guard:['guard'], dirty:['dirty'], cancel:['stop'],
  unlock:['unlock'], race:['race'], during:['during']
}
const retained=[], screens=[], samples=[]
const probe=(file,selector,fields)=>{
  const body = execFileSync('ffprobe',['-v','error','-select_streams',selector,'-show_entries',
    'stream='+fields,'-of','json',file],{encoding:'utf8'})
  const {streams}=JSON.parse(body)
  assert.equal(streams.length,1)
  return streams[0]
}
for(const [group,run] of cases) {
  const traces = steps[group].map(stage=>use(run,'editgive'+stage))
  for (const trace of traces) {
    for(const screen of trace.screens) {
      assert.equal(screen.overflow.length,0)
      const file=join(folder('s14'+run),screen.label+'.png')
      const bytes=readFileSync(file)
      const dims = [bytes.readUInt32BE(16),bytes.readUInt32BE(20)]
      assert.equal(bytes.subarray(1,4).toString(),'PNG')
      assert.deepEqual(dims,screen.label==='reopen'?[1440,900]:[1280,800])
      screens.push({run,label:screen.label,dims})
    }
  }
  const event=formal.at(-1)
  assert.equal(event.group,group)
  const before=inventory(event.from)
  const after=inventory('s14'+run)
  assert.deepEqual(after.entries.slice(0,before.entries.length),before.entries)
  const changed=after.entries.slice(before.entries.length)
  const notes=before.entries.filter(e=>e.event_type.startsWith('review_note_')).length
  assert(!changed.some(e=>e.event_type.startsWith('review_note_')))
  assert.deepEqual(JSON.parse(after.board),JSON.parse(before.board))
  if(group!=='cross') {
    assert.equal(after.rev,before.rev)
    assert.deepEqual(after.timeline,before.timeline)
  }
  const pubs=changed.filter(e=>e.event_type==='timeline_exported')
  const exports=pubs.filter(e=>JSON.parse(e.payload_json).kind==='exchange')
  const none=['guard','dirty','cancel','during','unlock'].includes(group)
  assert.equal(exports.length, none ? 0 : 1,run)
  assert.equal(pubs.length,exports.length+Number(group==='replace' || group==='cross'),run)
  const created=after.files.filter(n=>!before.files.includes(n))
  assert.deepEqual(created,pubs.map(e=>dirname(e.target_id).normalize()).sort(),run)
  assert.equal(before.files.length+created.length,after.files.length)
  for(const e of exports) {
    const data=JSON.parse(e.payload_json)
    assert.equal(data.handoff.version,1)
    assert.equal(data.handoff.hash.length,64)
    const dir=join(after.work,dirname(e.target_id))
    assert(!readdirSync(dir).some(n=>/\.(mp4|mov|m4v)$/i.test(n)))
    if(group!=='sheet') assert.equal(read(join(dir,'파일목록.json'))['인계점검.json'].sha256,data.handoff.hash)
  }
  const changedFiles=[]
  for(const rel of before.files) {
    const original=join(before.work,rel), copy=join(after.work,rel)
    assert(!lstatSync(copy).isSymbolicLink())
    const expected=dirname(before.delivery.final?.file ?? 'unknown').normalize()
    if(rel===expected && ['badlink','badcurrent','during'].includes(group)) {
      const name=group==='badlink'?'자막.ko.srt':'최종.mp4'
      for(const file of readdirSync(original)) {
        const from=join(original,file), to=join(copy,file)
        if(file.normalize()!==name) execFileSync('cmp',[from,to])
        else if(group==='badlink') {
          assert(lstatSync(to).isSymbolicLink())
          execFileSync('cmp',[from,to+'.saved'])
        } else assert.equal(lstatSync(to).size,lstatSync(from).size+1)
      }
      changedFiles.push(join(rel,name))
    } else execFileSync('diff',['-qr',original,copy])
  }
  assert.equal(changedFiles.length,Number(['badlink','badcurrent','during'].includes(group)))
  retained.push({group,run,audit:before.entries.length,notes,prior:before.files.length,changedFiles,
    exchanges:exports.length,added:created.length})
  if (['mix','extended','legacy','cross','base','original','effects','talk'].includes(group)) {
    const proof=find(run)
    const trace=traces.find(t=>t.exchange)
    const {exchange,inspection}=trace
    const {report}=inspection
    const screen=exchange.handoff.screen
    assert.equal(proof.readers,screen?5:3)
    assert.equal(proof.moved,run==='mix01'||run==='long01'?2:0)
    assert.deepEqual(JSON.parse(exports[0].payload_json).handoff,exchange.handoff)
    const wav=probe(join(after.work,dirname(exchange.file),'편집음성.wav'),'a','duration_ts,time_base,sample_rate,channels')
    assert.equal(wav.channels,2)
    assert.equal(wav.sample_rate,'48000')
    assert.equal(wav.time_base,'1/48000')
    assert.equal(wav.duration_ts,trace.frames*2000)
    if(screen) {
      const video=probe(join(after.work,after.delivery.final.file),'v','nb_frames,r_frame_rate,width,height')
      assert.equal(video.r_frame_rate,'24/1')
      assert.equal(+video.nb_frames,trace.frames)
      assert.deepEqual([video.width,video.height],[report.width,report.height])
    }
    const back=traces.find(t=>t.receipt)
    if(group==='mix'||group==='extended') {
      assert.deepEqual(back.receipt,exchange)
      assert.equal(back.jump,report.rows.at(-1).start)
      assert.equal(report.clips,group==='mix'?5:301)
    }
    if(group==='base') assert.equal(inspection.unavailable,'missing')
    if(group==='original') assert(inspection.final && !screen)
    samples.push({group,run,selected:screen?.id??null,frames:trace.frames,clips:report.clips,
      picture:report.picture,sound:report.sound,captions:report.captions,readers:proof.readers,moved:proof.moved,
      samples:wav.duration_ts,openMs:trace.openMs,saveMs:trace.saveMs,backMs:back?.openMs,jump:back?.jump})
  }
}
assert.equal(new Set(samples.map(s=>s.run)).size,proof.total)
const count=events=>({launches:events.length,passed:events.filter(r=>r.ok).length,
  checks:events.reduce((sum,r)=>sum+r.checks,0)})
const total=(list,key)=>list.reduce((sum,x)=>sum+x[key],0)
function times(prefix) {
  const rows=samples.filter(x=>x.run.startsWith(prefix))
  assert.equal(rows.length,5)
  return Object.fromEntries(['openMs','saveMs','backMs'].map(key=>{
    const numbers=rows.map(x=>x[key]).sort((a,b)=>a-b)
    assert(numbers[0]>0)
    return [key,{min:numbers[0],median:numbers[2],max:numbers[4]}]
  }))
}
console.log(JSON.stringify({ok:true,formal:count(formal),all:count(history),
  totals:{copies:cases.length,screens:screens.length,notes:total(retained,'notes'),
    history:total(retained,'audit'),oldFolders:total(retained,'prior'),
    altered:retained.flatMap(r=>r.changedFiles).length,exchanges:total(retained,'exchanges'),
    readers:total(samples,'readers'),moved:total(samples,'moved'),clips:total(samples,'clips'),
    frames:total(samples,'frames'),waveSamples:total(samples,'samples'),
    selected:samples.filter(s=>s.selected).length,trimChecks:samples.reduce((n,r)=>n+r.clips*r.readers,0)},
  times:{mix:times('mix'),check:times('check')},samples,retained,screens,
  failed:history.filter(r=>!r.ok).map(r=>[r.run,r.scenario])},null,2))
