import { listScenes, type Production } from './production.ts'
export const columns = ['캐릭터 시트', '참조', '프롬프트', '생성', '편집', '완성 영상']
export type Tile = {
  id: string
  scene: string
  step: number
  column: number
  row: number
  x: number
  y: number
  width: number
  height: number
  ref: string | null
}
export type Board = { nodes: Tile[]; edges: [string, string][]; width: number; height: number }
export function makeBoard(p: Production): Board {
  const nodes: Tile[] = [],
    edges: [string, string][] = []
  let y = 48
  const widths = [160, 160, 208, 176, 160, 160]
  const lefts = [0, 0, 208, 464, 688, 896]
  listScenes(p).forEach(({ shot }, row) => {
    const stack = [true, false].flatMap((character, k) => {
      const refs = shot.refs.filter((r) => (r.role === 'character') === character)
      return (refs.length ? refs : [null]).map((r) => ({ ref: r?.id ?? null, step: k + 1 }))
    })
    const height = stack.length * 160 - 24
    function tile(step: number, top: number, h: number, ref: string | null = null) {
      const id = shot.id + ':' + step + (ref ? ':' + ref : '')
      nodes.push({
        id,
        scene: shot.id,
        ref,
        step,
        column: Math.max(1, step - 1),
        row,
        x: lefts[step - 1],
        y: top,
        width: widths[step - 1],
        height: h,
      })
      if (step < 6) edges.push([id, shot.id + ':' + Math.max(step + 1, 3)])
    }
    stack.forEach((item, i) => tile(item.step, y + 160 * i, 136, item.ref))
    for (let step = 3; step <= 6; step++) tile(step, y + (height - 224) / 2, 224)
    y += height + 80
  })
  return { nodes, edges, width: 1056, height: y - 48 }
}
export function checkBoard(b: Board) {
  let overlap = 0,
    reverse = 0,
    spacing = 0,
    incomplete = 0
  const ids = new Map(b.nodes.map((n) => [n.id, n]))
  const count = new Map<string, number>()
  const rows = new Map<string, Tile[]>()
  for (const [i, n] of b.nodes.entries()) {
    if (!rows.has(n.scene)) rows.set(n.scene, [])
    rows.get(n.scene)!.push(n)
    if (
      n.step < 1 ||
      n.step > 6 ||
      n.column !== Math.max(1, n.step - 1) ||
      n.width <= 0 ||
      n.height <= 0 ||
      ![n.x, n.y, n.width, n.height].every(Number.isFinite)
    )
      incomplete++
    for (let j = 0; j < i; j++) {
      const m = b.nodes[j]
      const dx = Math.max(m.x - n.x - n.width, n.x - m.x - m.width)
      const dy = Math.max(m.y - n.y - n.height, n.y - m.y - m.height)
      if (dx < 0 && dy < 0) overlap++
      if (
        m.column === n.column
          ? dy < 24 || Math.abs(m.x - n.x) > 32
          : dx < 48 || m.column < n.column !== m.x < n.x
      )
        spacing++
    }
  }
  for (const [from, to] of b.edges) {
    const a = ids.get(from),
      c = ids.get(to)
    if (!a || !c || a.x >= c.x || a.scene !== c.scene || c.step !== Math.max(3, a.step + 1)) reverse++
    count.set(from, (count.get(from) ?? 0) + 1)
    count.set(to, (count.get(to) ?? 0) + 1)
  }
  if (ids.size !== b.nodes.length || !ids.size) incomplete++
  for (const row of rows.values()) {
    const inputs = row.filter((n) => n.step <= 2)
    const center = (Math.min(...inputs.map((n) => n.y)) + Math.max(...inputs.map((n) => n.y + n.height))) / 2
    for (let step = 1; step <= 6; step++) {
      const group = row.filter((n) => n.step === step)
      if (!group.length || (step > 2 && group.length !== 1)) incomplete++
      for (const n of group) {
        if (step > 2 && n.y + n.height / 2 !== center) spacing++
        if (count.get(n.id) !== (step <= 2 || step === 6 ? 1 : step === 3 ? inputs.length + 1 : 2))
          incomplete++
      }
    }
  }
  const orphan = b.nodes.filter((n) => !count.has(n.id)).length
  return {
    overlap,
    reverse,
    orphan,
    spacing,
    incomplete,
    valid: !(overlap || reverse || orphan || spacing || incomplete),
  }
}
