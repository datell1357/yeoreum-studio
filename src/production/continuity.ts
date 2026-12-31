import { takeQuery, type Proof, type Subject } from './frames.ts'
import { listScenes, pad, poses, type Production, type Sheet, type Version } from './production.ts'
import type { Actor, Cut, V3 } from './scene-types.ts'
import type { Query } from './session.ts'

export const cues = { person: '인물', costume: '의상', space: '배경·공간', motion: '동선·동작' }
export type Cue = keyof typeof cues
export type Region = [number, number, number, number]
export type Both<T> = [T, T]
export type Settings = {
  frames: Both<number>
  parallel: boolean
  step: number
  threshold: number
  regions: Record<Cue, Both<Region>>
}
export type Option = Subject & { label: string; scene: string }
type Endpoint = { scene: string; version: string; id: string; hash: string; proof: string }
type Decision = 'allow' | 'recheck'
type Direction = Pick<Cut, 'frames' | 'actors' | 'set' | 'action'> & {
  index: number
  local: number
  camera: Cut['camera']['move']
}
type Picture = { frame: number; image: string; hash: string; sample: string }
export type View = Picture & {
  count: number
  neighbor: Picture | null
  movement: { energy: number; shift: Both<number> | null } | null
  refs: Sheet[]
  direction: Direction | null
  costume: string | null
  place: string | null
  position: string | null
}
export type Report = {
  pair: Both<Endpoint>
  run: string
  rev: number
  settings: Settings
  sides: Both<View>
  results: Record<Cue, { score: number | null; alert: boolean | null }>
  marks: Partial<Record<Cue, Decision>>
}
export type Action =
  | { kind: 'open' }
  | { kind: 'scan'; rev: number; settings: Settings }
  | { kind: 'mark'; rev: number; run: string; cue: Cue; decision: Decision | 'clear' }

export function videoOptions(body: Production, versions: Version[]): Option[] {
  const scenes = listScenes(body)
  return scenes.flatMap(({ shot, code }) =>
    versions.filter((v) => v.scene === shot.id).flatMap((version) =>
      version.results.filter((take) => take.kind === 'video').map((take) => ({
        version, take, scene: shot.id,
        label: [code, shot.title, 'v' + pad(version.number), take.code, take.file.split('/').pop(),
          take.locked ? '확정' : ''].filter(Boolean).join(' · '),
      }))
    )
  )
}

export function defaultPair(options: Option[], current: string): Both<string> {
  const a = options.find((v) => v.take.id === current) ?? options[0]
  const b = options.slice(options.indexOf(a) + 1).find((v) => v.scene !== a.scene)
    ?? options.find((v) => v.scene !== a.scene)
  return [a?.take.id ?? '', b?.take.id ?? '']
}

const digest = (v: string) => /^[0-9a-f]{64}$/.test(v)
const mismatch = '비교 대상과 근거가 다릅니다. 원본을 다시 확인하세요.'

export async function inspectPair(query: Query, [a, b]: Both<Option>): Promise<Both<Endpoint>> {
  if (a.scene === b.scene || a.take.id === b.take.id) throw Error('다른 씬에서 영상을 선택하세요.')
  async function read({ scene, version, take }: Option, side: string) {
    try {
      const proof = await takeQuery<Proof & { version: string }>(query, 'inspect', { id: take.id })
      if (scene !== version.scene || take.kind !== 'video' || proof.id !== take.id ||
          proof.version !== version.id || proof.hash !== take.hash || proof.fps !== 24 ||
          !digest(proof.proof) || !digest(proof.hash) || !Number.isInteger(proof.right) || proof.right < 1)
        throw Error(mismatch)
      return { scene, version: version.id, id: take.id, hash: take.hash, proof: proof.proof }
    } catch (e) {
      throw Error(side + ' 씬 · ' + String(e))
    }
  }
  // Both inspections share the native extraction lock.
  return [await read(a, '기준'), await read(b, '비교')]
}

export function validSettings(s: Settings, views: Both<View>) {
  const within = (n: number, low: number, high: number) => Number.isInteger(n) && n >= low && n <= high
  return within(s.threshold, 1, 100) && within(s.step, 1, 24)
    && s.frames.every((n, i) => within(n, 0, views[i].count - 1))
    && Object.values(s.regions).flat().every(([x, y, w, h]) =>
      within(x, 0, 95) && within(y, 0, 95) && within(w, 5, 100 - x) && within(h, 5, 100 - y))
}

export async function continuityRequest(query: Query, pair: Both<Endpoint>, action: Action) {
  const r = await query<Report>({ op: 'changes', request: { kind: 'continuity', pair, action } })
  if (!digest(r.run) || !validSettings(r.settings, r.sides) ||
      (action.kind === 'mark' && action.run !== r.run) ||
      (action.kind === 'scan' && !sameSettings(action.settings, r.settings)) ||
      (action.kind !== 'open' && r.rev !== action.rev + 1)) throw Error(mismatch)
  pair.forEach((source, i) => {
    const side = r.sides[i]
    const adjacent = side.frame + (i === 0 && !r.settings.parallel ? -1 : 1) * r.settings.step
    const available = adjacent >= 0 && adjacent < side.count
    if (Object.entries(source).some(([key, v]) => r.pair[i][key as keyof Endpoint] !== v) ||
        side.frame !== r.settings.frames[i] || available !== !!side.movement ||
        (available ? side.neighbor?.frame !== adjacent : side.neighbor !== null)) throw Error(mismatch)
    for (const image of [side, side.neighbor]) {
      if (image && (!digest(image.hash) || !digest(image.sample) || !image.image.startsWith('data:image/png;base64,')))
        throw Error(mismatch)
    }
  })
  return r
}

export function sameSettings(a: Settings, b: Settings) {
  return a.parallel === b.parallel && a.step === b.step && a.threshold === b.threshold &&
    a.frames.every((f, i) => f === b.frames[i]) &&
    (Object.keys(cues) as Cue[]).every((k) => JSON.stringify(a.regions[k]) === JSON.stringify(b.regions[k]))
}

export function references(view: View, cue: Cue) {
  if (!Array.isArray(view.refs)) return []
  return view.refs.filter((r) => {
    if (!r.approved || !digest(r.hash)) return false
    if (cue === 'person') return r.role === 'character'
    if (cue === 'space') return r.role === 'space' || r.role === 'anchor'
    return cue === 'costume' && r.role === 'costume'
  })
}

function position(actor: Actor, cut: Direction) {
  const t = cut.frames <= 1 ? 0 : cut.local / (cut.frames - 1)
  return actor.from.map((x, i) => x + t * (actor.to[i] - x))
}

function path(actor: Actor) {
  return actor.to.map((x, i) => x - actor.from[i])
}

const coords = (v: number[]) => '(' + v.map((n) => Number(n.toFixed(2))).join(', ') + ')'
const validVector = (v: V3) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)

function actors(cut: View['direction']) {
  if (!cut || !Array.isArray(cut.actors)) return []
  return cut.actors.filter((a) => a.name?.trim() && a.pose in poses && validVector(a.from) && validVector(a.to))
}

export function routeText(view: View) {
  const cut = view.direction
  if (!cut) return []
  return actors(cut).map((a) => a.name + ' · ' + poses[a.pose] + ' · ' + coords(position(a, cut)) +
    ' m · 이동 ' + coords(path(a)) + ' m')
}

// Names identify staging instructions, not people in the decoded image.
function compareRoutes([left, right]: Both<View>) {
  const a = actors(left.direction)
  const b = actors(right.direction)
  const names = [...new Set([...a, ...b].map((v) => v.name.trim()))]
  const matched: string[] = []
  let missing = !a.length || !b.length || a.length !== left.direction?.actors?.length ||
    b.length !== right.direction?.actors?.length
  let changed = false
  for (const name of names) {
    const l = a.filter((v) => v.name.trim() === name)
    const r = b.filter((v) => v.name.trim() === name)
    if (l.length !== 1 || r.length !== 1) {
      missing = true
      matched.push(name + (l.length > 1 || r.length > 1 ? ' · 이름 중복' : ' · 한쪽 동선 없음'))
      continue
    }
    const x = position(l[0], left.direction!)
    const y = position(r[0], right.direction!)
    const gap = Math.hypot(...x.map((n, i) => n - y[i]))
    const u = path(l[0]), v = path(r[0])
    const opposite = u.reduce((sum, n, i) => sum + n * v[i], 0) < 0
    const pose = l[0].pose !== r[0].pose
    const travel = u.some((n, i) => Math.abs(n - v[i]) >= 0.01)
    changed ||= gap >= 0.01 || pose || travel
    matched.push([name, '위치 차이 ' + gap.toFixed(2) + ' m',
      opposite ? '방향 반전' : travel ? '이동 벡터 차이' : '', pose ? '동작 변경' : ''].filter(Boolean).join(' · '))
  }
  return { missing, changed, reasons: matched }
}

export function metadata(sides: Both<View>, cue: Cue) {
  if (cue === 'motion') return compareRoutes(sides)
  const [left, right] = sides
  const key = (v: View) => references(v, cue).map((s) => s.role + '/' + s.hash).sort()
  const a = key(left), b = key(right)
  const needsSheet = !a.length || !b.length
  const sheets = !needsSheet && JSON.stringify(a) !== JSON.stringify(b)
  const reasons = [needsSheet ? '양쪽 시트가 필요합니다' : sheets ? '참조 지문 차이' : '참조 지문 일치']
  const detail = (side: View) => (cue === 'space' ? side.place : cue === 'costume' ? side.costume : '')?.trim()
  const description = !!detail(left) && !!detail(right) && detail(left) !== detail(right)
  if (description) reasons.push(cue === 'space' ? '장소 설명 차이' : '의상 설명 차이')
  const setA = left.direction?.set
  const setB = right.direction?.set
  const axes = ['width', 'height', 'depth'] as const
  const needsSet = cue === 'space' && axes.some((k) => !Number.isFinite(setA?.[k]) || !Number.isFinite(setB?.[k]))
  const dimensions = cue === 'space' && !needsSet && axes.some((k) => setA?.[k] !== setB?.[k])
  if (needsSet) reasons.push('해당 프레임의 세트 크기 확인 필요')
  if (dimensions) reasons.push('세트 크기 차이')
  return { missing: needsSheet || needsSet, changed: sheets || description || dimensions, reasons }
}
