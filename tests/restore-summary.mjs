// Verify the measured runs, including the real app's audit history, after the independent decode.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
const root = resolve(import.meta.dirname, '../_검수')
const qa = join(root, '12단계')
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const history = readFileSync(join(qa, '실행이력.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
const proof = read(join(qa,'부분독립대조.json'))
const evidence = proof.results
assert(proof.ok && proof.passed===3 && proof.total===3 && evidence.length===3)
const find = (run) => {
  const matches = evidence.filter((v) => v.run === 'P3-s12' + run)
  assert.equal(matches.length,1,run)
  const [x] = matches
  assert(x.ok && x.mismatches.length===0,run)
  return x
}
const formal = []
const folder = (key) => join(root,'앱-P3-'+key)
const use = (run, scenario) => {
  const found = history.filter((v) => v.run === 'P3-s12'+run && v.scenario === scenario)
  assert.equal(found.length,1,run+' '+scenario)
  const [event] = found
  const trace = read(join(folder('s12'+run),scenario+'.json'))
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
    const {v,rev}=db.prepare("select v,rev from docs where k='production'").get()
    const {timeline,...body}=JSON.parse(v)
    const board=db.prepare('select graph_json from canvas_boards').get().graph_json
    const delivery=JSON.parse(db.prepare("select v from docs where k='delivery'").get().v)
    return {entries,files,work,timeline,rev,body,board,delivery}
  } finally {db.close()}
}
const retained=[]
function keep(run,expected) {
  const event=formal.find(e=>e.run==='P3-s12'+run)
  const before=inventory(event.from)
  const after=inventory('s12'+run)
  assert.deepEqual(after.entries.slice(0,before.entries.length),before.entries)
  const extra=after.entries.slice(before.entries.length)
  const exports=extra.filter(e=>e.event_type==='timeline_exported')
  assert.equal(exports.length,expected,run)
  assert(before.files.every((file)=>after.files.includes(file)))
  assert.equal(after.files.length-before.files.length,expected)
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
const parts = []
const protections = []
const stamp = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const payload = e => JSON.parse(e.payload_json)
const info = events => events.filter(e => e.event_type==='timeline_edited')
const bytes = (path) => {
  assert(lstatSync(path).isFile())
  return readFileSync(path)
}
function runCase(run, kind) {
  const trace = use(run,'editrestore'+kind)
  for (const screen of trace.screens) {
    const path = join(folder('s12'+run),screen.label+'.png')
    const image = bytes(path)
    assert(image.length > 10000 && !screen.overflow.length)
    assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],screen.window)
    screens.push([run,screen.label,...screen.window])
  }
  if (['all','picture','sound','captions','back'].includes(kind)) {
    assert.equal(trace.visibleArea.overflow,0)
    assert.deepEqual([trace.visibleArea.width,trace.visibleArea.height],kind==='back'?[1440,900]:[1280,800])
    assert.equal(trace.visibleArea.measurements.length,5)
  }
  return trace
}
function validateOrigin(group,before,edit) {
  const {rev,restore:r} = payload(edit)
  assert.equal(rev,before.rev+1)
  assert.equal(r.scope,group)
  assert.equal(r.beforeRev,before.rev)
  assert.deepEqual(r.before,before.timeline)
  assert.equal(r.beforeStamp,stamp(before.timeline))
  assert.equal(r.result,edit.artifact_sha256)
  const source = before.entries.find(e=>e.id===r.id)
  assert.equal(source.event_type,'timeline_exported')
  const origin = payload(source)
  assert.equal(origin.kind,'final')
  assert.equal(origin.rev,before.rev-1)
  assert.equal(r.hash,source.artifact_sha256)
  assert.equal(r.stamp,origin.stamp)
  assert.equal(r.stamp,stamp(origin.timeline))
  return {r,source,origin}
}

for (const run of ['mix01','mix02','mix03','mix04','mix05','long01']) {
  const long = run==='long01'
  const a=runCase(run,'all')
  const b=runCase(run,'back')
  const {before,after,extra,exports} = keep(run, long?0:1)
  assert.equal(after.rev,before.rev+2)
  assert.deepEqual(after.timeline,before.timeline)
  assert.deepEqual(after.delivery,{})
  const edits = info(extra)
  assert.equal(edits.length,2)
  const [edit,undo] = edits
  const {r,source,origin} = validateOrigin('all',before,edit)
  assert.equal(r.result,r.stamp)
  assert.equal(b.undo.id,edit.id)
  assert.deepEqual(b.stats,a.after)
  assert.deepEqual(a.stats,b.undo.stats)
  assert.equal(undo.artifact_sha256,r.beforeStamp)
  assert.equal(payload(undo).rev,after.rev)
  assert.deepEqual(payload(undo).undo,{id:edit.id,beforeStamp:r.result,result:r.beforeStamp})
  assert.deepEqual([a.stats.frames,b.stats.frames],long?[43212,43200]:[168,164])
  assert.deepEqual([a.stats.clips,b.stats.clips],long?[301,300]:[5,3])
  const copied = []
  if (!long) {
    const [issue] = exports
    const receipt = payload(issue)
    assert(edit.id < issue.id && issue.id < undo.id)
    assert.deepEqual(receipt.timeline,origin.timeline)
    assert.equal(receipt.stamp,r.stamp)
    assert.equal(receipt.origin.id,source.id)
    assert.equal(issue.artifact_sha256,source.artifact_sha256)
    assert.notEqual(issue.target_id,source.target_id)
    const original = dirname(join(before.work,source.target_id))
    const delivered = dirname(join(after.work,issue.target_id))
    const list = path=>readdirSync(path).map(name=>name.normalize()).sort()
    assert.deepEqual(list(original),list(delivered))
    const manifest = read(join(original,'파일목록.json'))
    assert.deepEqual(list(original),[...Object.keys(manifest),'파일목록.json'].sort())
    for (const file of list(original)) {
      const src = bytes(join(original,file))
      assert(src.equals(bytes(join(delivered,file))))
      copied.push({file,bytes:src.length,hash:createHash('sha256').update(src).digest('hex')})
    }
    assert(copied.some(c=>c.file==='최종.mp4') && copied.some(c=>c.file.endsWith('.srt')))
  }
  rows.push({run,from:a.stats.frames,to:b.stats.frames,prior:r.id,restore:edit.id,undo:undo.id,
    initial:before.rev,after:after.rev,openMs:a.openMs,saveMs:a.saveMs,undoMs:b.undoMs,deliverMs:b.deliverMs,copied})
}

for (const scope of ['picture','sound','captions']) {
  const run = scope+'01'
  const action=runCase(run,scope)
  const verification=runCase(run,'verify')
  const {before,after,extra,exports} = keep(run,1)
  const edits = info(extra)
  assert.equal(edits.length,1)
  const {r} = validateOrigin(scope,before,edits[0])
  assert.equal(verification.scope,scope)
  assert.equal(after.rev,before.rev+1)
  assert.equal(stamp(after.timeline),r.result)
  assert.notEqual(r.result,r.stamp)
  assert.equal(verification.undo.id,edits[0].id)
  assert.deepEqual(payload(exports[0]).timeline,after.timeline)
  assert.equal(exports[0].artifact_sha256,after.delivery.final.hash)
  const decoded = find(run)
  assert.equal(decoded.frames,164)
  assert.equal(decoded.paired,164)
  assert.equal(decoded.current.id,exports[0].id)
  assert.equal(decoded.prior.id,r.id)
  assert.deepEqual(decoded.masks,verification.masks)
  assert.deepEqual(decoded.reasons,verification.reasons)
  assert.deepEqual(decoded.edits,verification.edits)
  const counts = [1,2,4,8,16,32,64,128].map(bit=>decoded.reasons.filter(r=>r&bit).length)
  assert.deepEqual(counts, {
    picture:[0,0,0,25,72,48,48,9],
    sound:[7,6,16,25,0,0,0,0],
    captions:[7,6,16,0,72,48,48,9],
  }[scope])
  parts.push({scope,frames:decoded.frames,counts,video:decoded.video,audio:decoded.audio,
    captions:decoded.masks.filter(m=>m&28).length,changed:decoded.changed,mismatches:decoded.mismatches.length,
    openMs:action.openMs,saveMs:action.saveMs,renderMs:action.timings[0].ms,scanMs:verification.scanMs})
}

for (const [run,kind] of [
  ['badprior01','bad'],['badlink01','bad'],['unlock01','unlock'],['race01','race'],
  ['guard01','guard'],['equal01','equal'],['legacy04','empty'],['same04','empty'],
  ['dirty01','dirty'],['different01','different'],
]) {
  const trace = runCase(run,kind)
  const {before,after,extra} = keep(run,0)
  const changes = info(extra)
  if (kind==='race') {
    assert.equal(after.rev,before.rev+3)
    assert.equal(changes.length,3)
    assert(payload(changes[1]).restore)
    assert.deepEqual(after.timeline,{...payload(before.entries.find(e=>e.id===trace.items[0].id)).timeline,
      burn:!payload(before.entries.find(e=>e.id===trace.items[0].id)).timeline.burn})
  } else {
    assert.equal(changes.length,0)
    assert.equal(after.rev,before.rev)
    assert.deepEqual(after.timeline,before.timeline)
    assert.deepEqual(after.delivery,before.delivery)
  }
  protections.push({run,checks:trace.checks.length,changes:changes.length})
}

// A second restoration directly after a partial one must select the last requested
// publication and replace the single undo target, with three matching backups.
function verifySwitch(run) {
  const trace=runCase(run,'switch')
  const {before,after,extra}=keep(run,0)
  const edits=info(extra)
  assert.equal(edits.length,2)
  assert.equal(after.rev,before.rev+2)
  assert.deepEqual(after.timeline,before.timeline)
  assert.deepEqual(after.delivery,{})
  const source=payload(before.entries.find(e=>e.id===trace.items[1].id))
  assert.equal(source.rev,32)
  const {restore:r}=payload(edits[0])
  assert.equal(r.id,trace.items[1].id)
  assert.equal(r.stamp,source.stamp)
  assert.deepEqual(r.before,before.timeline)
  assert.equal(r.result,stamp(source.timeline))
  assert.equal(payload(edits[1]).undo.id,edits[0].id)
  assert.equal(edits[1].artifact_sha256,stamp(before.timeline))
  const base=folder('s12'+run)
  const db=new DatabaseSync(join(base,'studio.sqlite'),{readOnly:true})
  let records
  try {
    records=db.prepare('SELECT id,snapshot_path,sha256,size_bytes FROM backup_snapshots ORDER BY rowid').all()
      .filter(r=>dirname(r.snapshot_path).normalize()===join(base,'백업').normalize())
  } finally {db.close()}
  assert.equal(records.length,3)
  const docs=records.map(r=>{
    assert(r.id.includes('_auto_'))
    assert.equal(realpathSync(r.snapshot_path).normalize(),r.snapshot_path.normalize())
    const blob=bytes(r.snapshot_path)
    assert.equal(blob.length,r.size_bytes)
    assert.equal(createHash('sha256').update(blob).digest('hex'),r.sha256)
    return JSON.parse(blob).body
  })
  assert.deepEqual(docs[0],{...before.body,timeline:before.timeline})
  assert.deepEqual(docs[1],{...before.body,timeline:source.timeline})
  assert.deepEqual(docs[2],docs[0])
  return {run,source:source.rev,backups:records.length,restore:edits[0].id,undo:edits[1].id}
}
const switched = verifySwitch('history01')

const counts = events=>({launches:events.length,passed:events.filter(e=>e.ok).length,
  checks:events.reduce((s,e)=>s+(e.checks||0),0)})
const short=rows.slice(0,5)
const times = Object.fromEntries(['openMs','saveMs','undoMs','deliverMs'].map(key=>{
  const samples=short.map(r=>r[key]).sort((a,b)=>a-b)
  assert(samples.every(n=>Number.isSafeInteger(n)&&n>0))
  return [key,{min:samples[0],median:samples[2],max:samples[4]}]
}))
const totals = {
  copies:retained.length,screens:screens.length,verifiedFrames:parts.reduce((s,p)=>s+p.frames,0),
  comparedFiles:short.reduce((s,e)=>s+e.copied.length,0),
  priorFiles:retained.reduce((s,r)=>s+r.keptFiles,0),priorEvents:retained.reduce((s,r)=>s+r.previous,0),
}
assert.equal(formal.length,29)
assert.equal(retained.length,20)
console.log(JSON.stringify({ok:true,formal:counts(formal),all:counts(history),totals,times,parts,rows,protections,switched,
  failed:history.filter(e=>!e.ok).map(e=>[e.run,e.scenario]),retained,screens},null,2))
