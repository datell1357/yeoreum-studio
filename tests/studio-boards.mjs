// Canonical graph data only. Convert stored edge tuples to the layout checker's field names.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { writeFileSync, realpathSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { checkBoard } from '../src/production/board.ts'

const root = realpathSync('_검수')
const guard = process.argv[2]
const out = join(root, '22단계', '정렬검증')
mkdirSync(out, { recursive: true })
const plain = p => {
  assert.equal(realpathSync(p).normalize('NFC'),p.normalize('NFC'))
  return p
}
plain(out)
const results = []
for (const name of readdirSync(root).map(s=>s.normalize('NFC')).sort()) {
  if (!/^앱-(S18-t\d+|S19-live\d+|P3-s6v22\d+|P3-s22[a-z]+\d+)$/.test(name)) continue
  const db = new DatabaseSync(plain(join(root,name,'studio.sqlite')), {readOnly:true})
  const records = db.prepare('SELECT graph_json FROM canvas_boards').all()
  db.close()
  for(const [i,record] of records.entries()) {
    const graph = JSON.parse(record.graph_json)
    const local = checkBoard(graph)
    assert(local.valid, name+' '+JSON.stringify(local))
    const normalized = { ...graph, edges:graph.edges.map(([source,target])=>({source,target})) }
    const key = name.slice(2)+'-'+i
    const path = join(out,key+'.json')
    writeFileSync(path,JSON.stringify(normalized))
    const check = JSON.parse(execFileSync('python3',['-B','-S',guard,'--check-canvas-layout',path]))
    assert(check.status==='PASS' && !check.violations.length,name)
    assert.equal(check.edge_count,graph.edges.length)
    assert.equal(check.node_count,graph.nodes.length)
    writeFileSync(join(out,key+'.log'),JSON.stringify(check,null,2))
    results.push({name,i,...check,...local})
  }
}
assert(results.length)
console.log(JSON.stringify(results,null,2))
