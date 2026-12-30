// Check the native app records, prior assets and extracted streams independently of the UI.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '15단계')
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const history = readFileSync(join(qa, '실행이력.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
const proof = read(join(qa,'이동독립대조.json'))
const evidence = proof.results
assert(proof.ok && proof.total === proof.passed && proof.total === evidence.length)
const find = (run) => {
  const matches = evidence.filter((v) => v.run === 'P3-s15' + run)
  assert.equal(matches.length,1,run)
  const [x] = matches
  assert(x.ok && x.mismatches.length===0,run)
  return x
}
const formal = []
const folder = (key) => join(root,'앱-P3-'+key)
const use = (run, scenario) => {
  const found = history.filter((v) => v.run === 'P3-s15'+run && v.scenario === scenario)
  assert.equal(found.length,1,run+' '+scenario)
  const [event] = found
  const trace = read(join(folder('s15'+run),scenario+'.json'))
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

const cases = [["extended","long01"],["mix","mix01"],["cross","cross01"],["legacy","legacy01"],["base","base01"],["guard","guard01"],["cancel","cancel01"],["during","during01"],["race","race01"],["unlock","unlock01"],["dirty","dirty01"],["both","both01"],["replace","replace01"],["badcurrent","badcurrent01"],["badlink","badlink01"],["badsrt","badsrt01"],["corrupt","corrupt01"],["arclink","arclink01"],["none","none01"],["ko","ko01"],["en","en01"],["ja","ja01"],["koen","koen01"],["enja","enja01"],["all","all01"],["mix","mix02"],["mix","mix03"],["mix","mix04"],["mix","mix05"],["oldcut","oldcut01"],["extended","verifylong01"],["mix","check01"],["mix","check02"],["mix","check03"],["mix","check04"],["mix","check05"]]
const steps = {
  oldcut: ['legacy'],
  "mix": [
    "make",
    "back"
  ],
  "extended": [
    "long",
    "back"
  ],
  "cross": [
    "cross"
  ],
  "legacy": [
    "legacy"
  ],
  "both": [
    "both",
    "back"
  ],
  "base": [
    "missing"
  ],
  "guard": [
    "guard"
  ],
  "unlock": [
    "unlock"
  ],
  "dirty": [
    "dirty"
  ],
  "during": [
    "during"
  ],
  "race": [
    "race"
  ],
  "cancel": [
    "stop"
  ],
  "replace": [
    "make",
    "replace"
  ],
  "badcurrent": [
    "make",
    "bad"
  ],
  "badlink": [
    "make",
    "bad"
  ],
  "badsrt": [
    "make",
    "bad"
  ],
  "corrupt": [
    "make",
    "corrupt"
  ],
  "arclink": [
    "make",
    "corrupt"
  ],
  "ko": [
    "ko"
  ],
  "en": [
    "en"
  ],
  "ja": [
    "ja"
  ],
  "koen": [
    "koen"
  ],
  "enja": [
    "enja"
  ],
  "all": [
    "all"
  ],
  "none": [
    "none"
  ]
}
const intentionallyDamaged = ['badlink','badcurrent','badsrt','during']
const unavailable = ['guard','dirty','cancel','during','unlock','base']
const media = read(join(qa,'미디어.json'))
assert.equal(media.length,proof.total)
const retained=[], screens=[], samples=[]
for(const [group,run] of cases) {
  const traces = steps[group].map(stage=>use(run,'editpack'+stage))
  for (const trace of traces) {
    for(const screen of trace.screens) {
      assert.equal(screen.overflow.length,0)
      const file=join(folder('s15'+run),screen.label+'.png')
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
  const after=inventory('s15'+run)
  assert.deepEqual(after.entries.slice(0,before.entries.length),before.entries)
  const changed=after.entries.slice(before.entries.length)
  const notes=before.entries.filter(e=>e.event_type.startsWith('review_note_')).length
  assert(!changed.some(e=>e.event_type.startsWith('review_note_')))
  assert.deepEqual(JSON.parse(after.board),JSON.parse(before.board))
  assert.equal(after.rev,before.rev)
  assert.deepEqual(after.timeline,before.timeline)
  assert.deepEqual(after.body,before.body)
  for (const slot of ['01_기획','02_프롬프트','03_테이크','05_검수']) {
    execFileSync('diff',['-qr',join(before.work,slot),join(after.work,slot)])
  }
  const pubs=changed.filter(e=>e.event_type==='timeline_exported')
  const exports=pubs.filter(e=>JSON.parse(e.payload_json).kind==='portable')
  assert.equal(exports.length,unavailable.includes(group)?0:1,run)
  assert.equal(pubs.length,exports.length+Number(group==='replace'||group==='both'),run)
  if(group==='during') assert.equal(event.changed,true)
  if(group==='both') {
    assert.equal(JSON.parse(pubs[0].payload_json).kind,'exchange')
    assert.equal(after.delivery.exchange.hash,pubs[0].artifact_sha256)
  }
  if(!['unlock','replace'].includes(group)) assert.equal(changed.length,pubs.length,run)
  const created=after.files.filter(n=>!before.files.includes(n))
  assert.deepEqual(created,pubs.map(e=>dirname(e.target_id).normalize()).sort(),run)
  assert.equal(before.files.length+created.length,after.files.length)
  for(const e of exports) {
    const data=JSON.parse(e.payload_json)
    const dir=join(after.work,dirname(e.target_id))
    const file=join(after.work,e.target_id)
    const names=readdirSync(dir).map(n=>n.normalize()).sort()
    const want=['발행본.otioz','파일목록.json']
    if(group==='arclink') want.push('발행본.otioz.saved')
    assert.deepEqual(names,want.sort())
    const manifest=read(join(dir,'파일목록.json'))
    assert.deepEqual(Object.keys(manifest),['발행본.otioz'])
    assert.deepEqual(manifest['발행본.otioz'],{bytes:data.bundle.bytes,sha256:e.artifact_sha256})
    assert.equal(lstatSync(file).isSymbolicLink(),group==='arclink')
    if(group!=='arclink') assert.equal(lstatSync(file).size,data.bundle.bytes+Number(group==='corrupt'))
    assert(!JSON.stringify(data.bundle).includes('/') && !JSON.stringify(data.bundle).includes('token'))
  }
  const changedFiles=[]
  for(const rel of before.files) {
    const original=join(before.work,rel), copy=join(after.work,rel)
    assert(!lstatSync(copy).isSymbolicLink())
    const expected=dirname(before.delivery.final?.file ?? 'unknown').normalize()
    if(rel===expected && intentionallyDamaged.includes(group)) {
      const name=group==='badlink'?'자막.ko.srt':group==='badsrt'?'자막.en.srt':'최종.mp4'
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
  assert.equal(changedFiles.length,Number(intentionallyDamaged.includes(group)))
  retained.push({group,run,audit:before.entries.length,notes,prior:before.files.length,changedFiles,
    archives:exports.length,added:created.length})
  if(unavailable.includes(group)||intentionallyDamaged.includes(group)||['corrupt','arclink'].includes(group)) continue
  const check=find(run)
  const trace=traces.find(t=>t.portable)
  const {portable,inspection,selected}=trace
  const result=media.find(m=>m.run===check.run)
  assert(result.ok && check.moved===2 && result.decoded===inspection.frames)
  assert.deepEqual([result.width,result.height],[inspection.width,inspection.height])
  assert.deepEqual(check.selected,selected)
  assert.equal(check.bytes,portable.bundle.bytes)
  assert.deepEqual(JSON.parse(exports[0].payload_json).bundle,portable.bundle)
  const back=traces.find(t=>t.receipt)
  if(steps[group].includes('back')) assert.deepEqual(back.receipt,portable)
  if(group==='cross') assert(inspection.burned && after.timeline.overlays.length>0)
  if(group==='legacy') assert(after.timeline.cues.length===2 && selected.length===1)
  if(group==='oldcut') assert(!after.timeline.cues && after.timeline.clips.some(c=>c.captions[0]) && selected.length===1)
  if(run.startsWith('check') || run.startsWith('verifylong') || group==='oldcut') {
    assert.equal(trace.previewLabel,'예상 '+trace.sizeLabel)
    if(back) assert.equal(back.sizeLabel,trace.sizeLabel)
  }
  if(group==='extended') assert(check.clips>=300 && check.frames>=43200 && !selected.length)
  samples.push({run,group,edition:inspection.final.id,frames:check.frames,clips:check.clips,bytes:check.bytes,
    burned:inspection.burned,selected,moved:check.moved,decoded:result.decoded,
    openMs:trace.openMs,saveMs:trace.saveMs,backMs:back?.openMs})
}
const choices=new Set(samples.map(s=>s.selected.join()))
assert.deepEqual(choices,new Set(['','ko','en','ja','ko,en','ko,ja','en,ja','ko,en,ja']))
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
  totals:{copies:cases.length,screens:screens.length,notes:total(retained,'notes'),history:total(retained,'audit'),
    oldFolders:total(retained,'prior'),altered:retained.flatMap(r=>r.changedFiles).length,archives:total(retained,'archives'),
    selections:choices.size,verified:samples.length,moved:total(samples,'moved'),clips:total(samples,'clips'),
    frames:total(samples,'frames'),decoded:total(samples,'decoded'),captions:samples.flatMap(s=>s.selected).length,
    restarts:samples.filter(s=>s.backMs).length},
  times:times('mix'),finalTimes:times('check'),samples,retained,screens,
  failed:history.filter(r=>!r.ok).map(r=>[r.run,r.scenario])},null,2))
