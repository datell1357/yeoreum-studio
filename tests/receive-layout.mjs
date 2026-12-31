import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { join } from 'node:path'

const stage = process.argv[2] ?? '16'
assert(['16','17'].includes(stage))
const qa = '_검수/'+stage+'단계/'
const dest = qa+'정렬검증/'
const prefix = '앱-P3-s'+stage
assert(process.env.STUDIO_WIKI_TEST, '정렬 검사 도구가 있는 STUDIO_WIKI_TEST 경로가 필요합니다.')
const guard = join(process.env.STUDIO_WIKI_TEST,'scripts/workspace_guard.py')
mkdirSync(dest, {recursive:true})
let count=0, nodeCount=0, edgeCount=0
const work = new Set(readFileSync(qa+'실행이력.jsonl','utf8').trim().split('\n').map(s=>'앱-'+JSON.parse(s).run))
for (const dir of work) {
  assert(dir.startsWith(prefix) && /^[a-z0-9]+$/.test(dir.slice(prefix.length)))
  const db = new DatabaseSync('_검수/'+dir+'/studio.sqlite',{readOnly:true})
  const rows = db.prepare("select graph_json from canvas_boards").all()
  db.close()
  assert.equal(rows.length,stage==='16' && /first01|fresh01/.test(dir)?2:1)
  for(const row of rows) {
    count++
    const {nodes,edges} = JSON.parse(row.graph_json)
    const fresh = nodes.length===6
    if (fresh) assert.equal(rows.length,2)
    assert.equal(nodes.length,fresh?6:21)
    assert.equal(edges.length,fresh?5:18)
    const scenes = new Set(nodes.map(n=>n.scene))
    assert.equal(scenes.size,fresh?1:3)
    const columns = [...new Set(nodes.map(n=>n.x))].sort((a,b)=>a-b)
    assert.equal(columns.length,5)
    const byId = new Map(nodes.map(n=>[n.id,n]))
    const used = new Set()
    for(const scene of scenes) {
      const group = nodes.filter(n=>n.scene===scene).sort((a,b)=>a.x-b.x||a.y-b.y)
      assert.deepEqual(group.map(n=>n.step),fresh?[1,2,3,4,5,6]:[1,2,2,3,4,5,6])
      for(const n of group) {
        assert.equal(n.column,Math.max(1,n.step-1))
        assert.equal(n.x,columns[n.column-1])
      }
    }
    for (const [i,a] of nodes.entries()) for(const b of nodes.slice(i+1))
      assert(a.x+a.width<=b.x || b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y)
    const links=edges.map(([source,target])=>{
      const a=byId.get(source), b=byId.get(target)
      assert(a.scene===b.scene && a.x + a.width <= b.x && a.column+1===b.column)
      used.add(source);used.add(target)
      return {source,target}
    })
    assert.equal(used.size,nodes.length)
    const name = dir.normalize().slice(prefix.length)+(fresh?'-new':'')
    const path = dest+name+'.json'
    writeFileSync(path,JSON.stringify({nodes,edges:links},null,2)+'\n')
    const output = execFileSync('python3',['-B','-S',guard,'--check-canvas-layout',path])
    writeFileSync(dest+name+'.log',output)
    const r=JSON.parse(output)
    assert(r.status==='PASS' && !r.violations.length)
    assert.equal(r.node_count,nodes.length)
    assert.equal(r.edge_count,edges.length)
    nodeCount+=nodes.length
    edgeCount+=edges.length
  }
}
console.log({copies:work.size,count,nodeCount,edgeCount})
