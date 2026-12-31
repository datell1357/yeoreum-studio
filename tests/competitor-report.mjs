// 7단계에서 보관한 1~5회 기록만 집계한다. 이 명령은 어떤 편집기·동봉 도구도 실행하지 않는다.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { join, basename } from 'node:path'
import { plain, hash, save, root, evidence } from './competitor-local.mjs'

const [qcName, mode] = process.argv.slice(2)
assert([undefined,'--save','--check'].includes(mode))
assert(/^QC0-[a-zA-Z0-9]{6}$/.test(qcName))
const qc = plain(join(evidence,qcName))
const read = file => fs.readFileSync(plain(file),'utf8')
const json = file => JSON.parse(read(file))
const time = s => Date.parse(s)
const sum = ns => +ns.reduce((a,b)=>a+b,0).toFixed(2)
const n5 = [1,2,3,4,5]
const ref = json(join(qc,'frames.json'))
assert(ref.originalHashesIntact && ref.runs.length===5)
const seen = {sessions:new Set(),projects:new Set()}
const files = fs.readdirSync(evidence)
const rows = []
const history = read(join(evidence,'../과제이력.jsonl')).trim().split('\n').map(JSON.parse)
  .filter(v=>/^P3-s7(cut|spot|talk)0[1-5]$/.test(v.run))
assert.equal(history.length,25)
const tc = s => s.split(':').reduce((a,v,i)=>a*(i===3?24:60)+Number(v),0)
const count = {inputs:0, outputs:0, subtitleFiles:0}
const expectedSrt = {
  'caption.srt':'1\n00:00:02,500 --> 00:00:03,333\n한 구절만',
  B:'1\n00:00:00,500 --> 00:00:14,500\n여름스튜디오',
  kor:'1\n00:00:00,000 --> 00:00:00,958\n안녕하세요.\n\n2\n00:00:00,958 --> 00:00:04,000\n오늘은 날씨가 나쁩니다.',
  eng:'1\n00:00:00,000 --> 00:00:00,958\nHello.\n\n2\n00:00:00,958 --> 00:00:04,000\nThe weather is bad today.',
}
function shoty(folder, result, receipt, readJson) {
  assert(receipt.launch==='official-default' && receipt.passed && receipt.saves===2)
  assert(receipt.steps.every(s=>!s.signal && (s.exit===0 || (s.exit===4 && s.action==='import_media'))))
  const project=readJson('open0').project
  assert(!seen.projects.has(project))
  seen.projects.add(project)
  for(const i of [0,1]) {
    const o=readJson('open'+i), s=readJson('save'+(i+1))
    assert(o.project===project && s.project===project && s.closed===o.session && s.saved)
    assert(!seen.sessions.has(o.session))
    seen.sessions.add(o.session)
  }
  const plan=readJson('plan')
  assert.deepEqual(plan.map(c=>[c.media,tc(c.source_range.start),tc(c.source_range.end),tc(c.at)]),
    [['인사 & 손짓.mp4',12,56,0],['오늘 날씨.mp4',0,72,44],['다음 약속.mp4',0,48,116]])
  assert.equal(readJson('plain').cues.cue_count,0)
  for(const state of ['saved','reopened']) {
    const {clips,cues}=readJson(state)
    assert.deepEqual(clips.map(c=>[c.name.normalize('NFC'),tc(c.start_tc),tc(c.end_tc)]),
      [['인사 & 손짓.mp4',0,44],['오늘 날씨.mp4',44,116],['다음 약속.mp4',116,164]])
    assert.deepEqual(cues.documents.filter(d=>d.active).flatMap(d=>d.cues.map(c=>
      [c.text.normalize('NFC'),24*c.start_sec,24*c.end_sec])),[['한 구절만',60,80]])
  }
  const evidenceFile=join(qc,folder+'.json')
  const q=json(evidenceFile)
  assert(q.run===folder && q.receiptSha256===result.receiptSha256 && q.skill.scope.frames===164)
  assert.deepEqual(receipt.outputs.map(o=>o.label),['base','caption'])
  for(const f of receipt.outputs) {
    const path=join(evidence,folder,f.label+'.mp4')
    assert.equal(readJson('export-'+f.label).status.type,'completed')
    assert.equal(hash(path),f.sha256)
    assert.equal(f.sha256,q[f.label].sha256)
    assert.equal(q[f.label].mapping.length,164)
    count.outputs++
  }
  const {base,caption,visible,missing,outside,sameMono,changes}=q
  const saved = readJson('export-caption')
  const exports=receipt.steps.filter(s=>['export_sequence','get_export_status'].includes(s.action))
  assert.deepEqual(exports.map(s=>s.action),['export_sequence','get_export_status','export_sequence','get_export_status'])
  const both=i=>sum(exports.slice(i,i+2).map(s=>s.ms))
  Object.assign(result,{
    kind:'Shoty 공식 CLI 직접 편집', saves:receipt.saves, editAndExportCompleted:true, restored:true,
    baseExportMs:both(0),captionExportMs:both(2), outputs:receipt.outputs,
    frameProof:qcName+'/'+folder+'.json',frameProofSha256:hash(evidenceFile), hits:[base.hits,caption.hits],
    tail:[base.tail,caption.tail],graySha256:[base.graySha256,caption.graySha256],sameMono,
    stored:[60,80],visible,missing,outside,exactCaption:missing.length===0 && outside.length===0,
    minGlyphCorrelation:Math.min(...changes.filter(c=>c.visible).map(c=>c.correlation)),
    scope:q.skill.scope, warnings:q.skill.checks.filter(c=>c.status!=='PASS'),
    unchecked:saved.checks.map(c=>c.check),notes:saved.warnings.map(c=>c.check),
  })
}
function bundle(folder,result,r,readJson) {
  assert(r.directDesktop===false && r.steps.every(s=>s.exit===0))
  const { task } = r
  for(const f of r.files) {
    assert.equal(basename(f.name),f.name)
    assert.equal(hash(join(evidence,folder,f.name)),f.sha256)
    count.outputs++
  }
  result.files=r.files
  if(task==='OCR') {
    const doc=readJson('ocr')
    assert(r.set==='s7cut0'+r.index && doc.ok && r.fps===4 && r.key==='captioned')
    const ref=json(join(root,'_검수/앱-P3-'+r.set,'editbenchsame.json'))
    assert(ref.ok && ref.captioned.burn && ref.captioned.hash===r.inputs[0].sha256)
    const frames=doc.frames.map(f=>{
      const k=Math.round(f.t*24)
      const matched=f.items.some(i=>i.text.normalize('NFC').replace(/[^가-힣]/g,'')==='한구절만')
      return { k, matched, expected:k>=60 && k<80 }
    })
    const positive=frames.filter(f=>f.expected)
    const matches=positive.filter(f=>f.matched).length
    const outside=frames.filter(f=>!f.expected && f.matched).length
    assert.deepEqual(frames.map(f=>f.k),Array.from({length:28},(_,i)=>i*6))
    assert.deepEqual([frames.length,positive.length,matches,outside],[r.sampled,r.positive,r.match,r.outside])
    Object.assign(result,{kind:'CozyClay 동봉 OCR 단독',input:r.set,sampled:frames.length,positive:positive.map(f=>f.k),
      matches,outside,items:sum(doc.frames.map(f=>f.items.length)),recognizeMs:r.steps[0].ms})
    return
  }
  assert(r.passed)
  result.kind='Sume 동봉 FFmpeg·FFprobe 단독'
  result.processMs=sum(r.steps.filter(s=>s.tool==='sume'||s.tool==='probe').map(s=>s.ms))
  result.writeMs=sum(r.steps.filter(s=>['cut','mux','vertical','horizontal','speech','insert'].includes(s.action)).map(s=>s.ms))
  result.subtitles=[]
  function compare(name,expected) {
    assert.equal(read(join(evidence,folder,name)).replaceAll('\r','').trim(),expected)
    result.subtitles.push(name)
    count.subtitleFiles++
  }
  if(task==='A') {
    const entry=r.steps.find(s=>s.tool==='shoty')
    const critique=readJson('critique')
    assert(entry.action==='critique' && r.critique===critique.passed)
    result.offlineCritique={ms:entry.ms,passed:r.critique,score:critique.score}
    compare('reopened.srt',expectedSrt['caption.srt'])
  }
  result.videos=task==='A'?{A:r.streams}:r.outputs
  const names={A:['A'],B:['vertical','horizontal'],C:['speech','insert']}[task]
  assert.deepEqual(Object.keys(result.videos),names)
  for(const [name,streams] of Object.entries(result.videos)) {
    const v=streams[0]
    assert.deepEqual([v.avg_frame_rate,+v.nb_read_frames,v.width,v.height],['24/1',{A:164,B:360,C:96}[task],
      ...(name==='horizontal'?[854,480]:[480,854])])
    assert.equal(streams.filter(s=>s.codec_name==='mov_text').length,task==='C'?2:1)
    if(task==='B')compare(name+'-kor.srt',expectedSrt.B)
    if(task==='C')for(const lang of ['kor','eng'])compare(name+'-'+lang+'.srt',expectedSrt[lang])
  }
}

for(const group of ['SA','A','B','C','OCR']){
  const names=files.filter(d=>new RegExp('^'+group+'[1-5]-[a-zA-Z0-9]{6}$').test(d)).sort()
  assert.deepEqual(names.map(n=>+n[group.length]),n5)
  for(const folder of names) {
    const directory=plain(join(evidence,folder))
    const readJson=name=>json(join(directory,name+'.json'))
    const r=readJson('receipt'), index=Number(r.index)
    assert.equal(folder.split('-')[0],group+index)
    assert.equal(r.task,group==='SA'?'A':group)
    assert(r.intact)
    for(const f of r.inputs){
      const src=join(root,f.file)
      assert(src.startsWith(join(root,'_검수')+'/') && /^.+\.mp4$/.test(f.file))
      assert.equal(hash(src),f.sha256)
      count.inputs++
    }
    if(r.task==='A')assert.deepEqual(r.inputs.map(f=>f.sha256),ref.sources.map(s=>s.sha256))
    const row={folder,group,index,started:r.started,ended:r.ended,elapsedMs:time(r.ended)-time(r.started),
      steps:r.steps.map(({action,ms,exit})=>({action,ms,exit})),inputs:r.inputs,receiptSha256:hash(join(directory,'receipt.json'))}
    if(group==='SA')shoty(folder,row,r,readJson)
    else bundle(folder,row,r,readJson)
    rows.push(row)
  }
}
const get=g=>rows.filter(r=>r.group===g)
function stats(raw) {
  const sorted=[...raw].sort((a,b)=>a-b)
  assert.equal(raw.length,5)
  return {raw,min:sorted[0],median:sorted[2],max:sorted[4]}
}
const timings={}
for(const [g,keys] of Object.entries({SA:['elapsedMs','baseExportMs','captionExportMs'],A:['processMs','writeMs'],
  B:['processMs','writeMs'],C:['processMs','writeMs'],OCR:['recognizeMs']})){
  timings[g]=Object.fromEntries(keys.map(k=>[k,stats(get(g).map(r=>r[k]))]))
}
timings.critique=stats(get('A').map(r=>r.offlineCritique.ms))
const sa=get('SA'), ocr=get('OCR')
const clips=sa.flatMap(r=>r.hits)
const totals={ projects:seen.projects.size,closedSessions:seen.sessions.size,
  shotyMp4Files:clips.length,matchedFrames:sum(clips),expectedFrames:clips.length*164,
  tailFrames:sum(sa.flatMap(r=>r.tail.map(t=>t.length))),
  exactScreenIntervals:sa.filter(r=>r.exactCaption).length,captionFrames:sum(sa.map(r=>r.visible.length-r.outside.length)),
  captionExpected:sa.length*20,outside:sum(sa.map(r=>r.outside.length)),
  monoSame:sa.filter(r=>r.sameMono).length,sha256Comparisons:count.inputs+count.outputs,compared:count,
  ocr:{samples:sum(ocr.map(r=>r.sampled)),positive:sum(ocr.map(r=>r.positive.length)),
    matched:sum(ocr.map(r=>r.matches)),outside:sum(ocr.map(r=>r.outside)),items:sum(ocr.map(r=>r.items))} }
const c=get('C')
assert.equal(c[0].folder,'C1-wzthJ8')
const cScope=json(join(evidence,c[0].folder,'겹침대조.json'))
assert.equal(cScope.input_identity.size,fs.statSync(join(evidence,c[0].folder,'insert.mp4')).size)
const byName=(r,name)=>r.files.find(f=>f.name===name).sha256
for(const g of ['A','B','C']){
  const group=get(g)
  for(const f of group[0].files.filter(f=>f.name.endsWith('.mp4')))
    assert.equal(new Set(group.map(r=>byName(r,f.name))).size,1)
}
const overlay={reference:c[0].folder,identicalPairs:c.length,scope:cScope.change_scope,
  checks:cScope.checks.filter(v=>v.status!=='PASS').map(({check,status,value})=>({check,status,value}))}
const events=history.map(v=>({name:v.run+'-'+v.scenario,start:v.time,end:v.time+v.elapsed,ok:v.ok}))
for(const row of rows){
  const start=time(row.started),end=time(row.ended)
  row.overlap=events.filter(e=>e.start<end&&e.end>start).map(e=>({name:e.name,ms:Math.min(e.end,end)-Math.max(e.start,start)}))
}
const timeline=[...events,...rows.map(r=>({name:r.folder,start:time(r.started),end:time(r.ended)}))].sort((a,b)=>a.start-b.start)
const report={qcName,environment:{measured:'2026-12-30',os:'macOS 27.3.1 arm64',Shoty:'1.0.25',Sume:'26.1229.254',CozyClay:'1.0.35'},
  unit:'ms',totals,timings,overlay,timeline,rows}
const file=join(evidence,'종합.json')
if(mode==='--save')save(file,report)
if(mode==='--check')assert.deepEqual(json(file),report)
console.log(JSON.stringify({totals,timings,overlay,shoty:sa.map(r=>[r.folder,r.started,r.ended,r.overlap,r.minGlyphCorrelation]),
  gray:[0,1].map(i=>new Set(sa.map(r=>r.graySha256[i])).size)},null,2))
