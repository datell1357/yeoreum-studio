// Read the exact five numbered trials, including every process in a trial.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const base = '_검수/22단계'
const read = (...args) => readFileSync(join(base,...args), 'utf8')
const json = (...args) => JSON.parse(read(...args))
const history = read('과제이력.jsonl').trim().split('\n').map(s=>JSON.parse(s))
const sum = values => values.reduce((a,b)=>a+b,0)
const stats = times => {
  assert(times.length === 5 && times.every(x=>Number.isFinite(x) && x>0))
  const [min,,median,,max] = times.toSorted((a,b)=>a-b)
  return { min,median,max,times }
}
const expected = {
  A: ['cut', 'same','change','reopen'], B: ['spot','spot'], C: ['talk','talk'],
  D: ['drama','one','two','three'], E: ['long','size','stop','lost','long','editload'],
  pair: ['pair','same','pair'],
}
const sample = [1,2,3,4,5]
const trials = {}
let runs = 0
for (const [group, [stem,...names]] of Object.entries(expected)) {
  const list = history.filter(h=>h.group===group)
  const byId = sample.map(i=>list.filter(h=>h.run==='P3-s22'+stem+'0'+i))
  for (const trial of byId) {
    assert.deepEqual(trial.map(r=>r.scenario),names.map(n=>n==='editload' ? n : 'editbench'+n))
    for (const {run,scenario,ok,status,checks} of trial) {
      runs++
      const trace = json('..','앱-'+run,scenario+'.json')
      assert(ok && !status && trace.ok && trace.background && !trace.errors.length && trace.scenario===scenario)
      assert.equal(checks, trace.checks.length)
    }
  }
  trials[group] = {
    runs: list.length, checks: sum(list.map(h=>h.checks)),
    elapsedMs: stats(byId.map(t=>sum(t.map(h=>h.elapsed)))),
    perProcessMs: Object.fromEntries(names.map((n,i)=>[n,stats(byId.map(t=>t[i].elapsed))])),
  }
}
assert.equal(history.length,runs)
const readEvidence = (id,task) => {
  const a = json('독립검사',id+'-'+task+'.json')
  assert(a.background && a.run==='P3-s22'+id && a.scenario==='editbench'+task)
  return a
}
const sizes = entries => {
  const outputs = entries.flatMap(e=>Object.values(e.files))
  return { files:outputs.length, frames:sum(outputs.map(o=>Number(o.v.nb_frames))) }
}
const result = sample.map(i=>{
  const a = readEvidence('cut0'+i,'same')
  const b = readEvidence('spot0'+i,'spot')
  const c = readEvidence('talk0'+i,'talk')
  const d = ['one','two','three'].map(t=>readEvidence('drama0'+i,t))
  const e = readEvidence('long0'+i,'long')
  const pair = readEvidence('pair0'+i,'pair')
  assert(a.audio.preAndPostPCM && a.restoredEquality.audio && a.burned.length===20)
  assert.deepEqual(b.orientation.map(o=>o.distinct),[360,360])
  assert(c.interview.match && c.interview.overlay.length===20)
  for(const el of d) {
    assert(el.episode.audio && el.episode.captions.length===48)
    assert.deepEqual(el.episode.references,d[0].episode.references)
  }
  assert(e.long.decoded===43200 && e.long.reused===299 && !e.long.bad)
  assert.deepEqual(pair.equal,[true,true])
  return {i,main:sizes([a,b,c,...d,e]),pair:sizes([pair]),upgrade:a.upgradeEquality.video,
    restore:a.restoredEquality.video,differentFrames:a.restoredEquality.differences?.length ?? 0,
    long:e.long,seekMs:e.load.seekMs,openMs:e.load.openMs}
})
const exchange = json('인계','교환검사.json')
assert.deepEqual(exchange.map(h=>h.run).sort(),['cut','long','talk'].flatMap(n=>sample.map(i=>n+'0'+i)))
const real = readEvidence('real01','real')
assert.equal(real.burned.length,72)
const files = result.map(r=>r.main)
console.log(JSON.stringify({trials,result, exchange:exchange.length, relocation:exchange.filter(e=>e.relocated).length,
  main:{files:sum(files.map(f=>f.files)),frames:sum(files.map(f=>f.frames))},
  external:{...sizes([real]),input:real.input,changed:real.burned.length},
  openMs:stats(result.map(r=>r.openMs)),seekMs:stats(result.map(r=>r.seekMs)),
  people:{judges:0,new:0,expert:0}, winner:null},null,2))
