import type { Assembly, Delivery, Speech } from './timeline.ts'
import type { Actor, Aspect, Cut, Prop, V3 } from './scene-types.ts'
export const FPS = 24
export const id = () => crypto.randomUUID()
export const pad = (n: number) => String(n).padStart(2, '0')
export const stamp = (n: number) =>
  pad(Math.floor(n / 1440)) + ':' + pad(Math.floor(n / 24) % 60) + ':' + pad(n % 24)
export const secs = (n: number) => Number((n / FPS).toFixed(3))
export const total = (cuts: Cut[]) => cuts.reduce((n, c) => n + c.frames, 0)
export const poses = { stand: '서기', walk: '걷기', reach: '손 내밀기', sit: '앉기', run: '달리기' }
export const moves = { fixed: '고정', dolly: '달리', truck: '트럭', crane: '크레인', custom: '직접 설정' }
export const props = {
  box: '상자',
  chair: '의자',
  table: '테이블',
  wall: '가벽',
  plant: '화분',
  door: '문',
  window: '창',
  model: '3D 모델',
}
export const roles = {
  character: '캐릭터',
  costume: '의상',
  space: '공간',
  anchor: '광각 기준',
  prop: '소품',
  reference: '추가 참조',
}
export const targets = {
  local: 'ComfyUI',
  newtake: 'Newtake',
  dreamina: 'Dreamina',
  higgsfield: 'Higgsfield',
  capcut: 'CapCut',
  xbrush: 'XBRUSH',
  gemini: 'Gemini',
}
export function isWeb(s: Pick<Shot, 'platform' | 'web'>) {
  return !['local', 'newtake', 'dreamina'].includes(s.platform) || (s.platform === 'dreamina' && !!s.web)
}
export type Lineage = 'fresh_root' | 'incremental_edit' | 'upscale_promote'
export type Branch = { kind: Lineage; take: string; hash: string }
export type Scores = {
  consistency: number
  reality_coherence: number
  controllability: number
  notes: { frame: number; text: string }[]
  comment: string
  animation?: boolean[]
}
export type Take = {
  adapter?: string
  id: string
  code: string
  file: string
  hash: string
  locked: boolean
  kind: 'video' | 'image'
  lineage: Lineage
  parent: string | null
  width: number
  height: number
  fps: number
  duration: number
  tier: string
  status: 'pending' | 'needs_edit' | 'passed' | 'rejected'
  scores: Scores | null
  failure: string | null
  refund: string | null
}
export const verdicts = { pending: '검수 전', needs_edit: '수정', passed: '채택', rejected: '기각' }

export const headings = {
  genre_look: ['장르와 질감', 'Genre & Look'],
  references: ['참조', 'References'],
  costume: ['의상', 'Costume'],
  place: ['장소', 'Place'],
  scene: ['씬과 촬영', 'Scene'],
  position: ['위치와 동선', 'Position'],
  light: ['빛', 'Light'],
  action_timeline: ['시간대별 행동', 'Action'],
  audio_dialogue: ['소리와 대사', 'Audio/Dialogue'],
} as const
export type Field = keyof typeof headings
export const fields = Object.keys(headings) as Field[]
export type Blocks = Record<Field, string>
export type Sheet = {
  id: string
  rel: string
  hash: string
  name: string
  role: keyof typeof roles
  approved: boolean
  crop: { x: number; y: number; zoom: number }
}
export type Shot = {
  speech?: Speech
  id: string
  title: string
  cuts: Cut[]
  refs: Sheet[]
  aspect: Aspect
  model: string
  platform: keyof typeof targets
  web?: boolean
  branch?: Branch
  guide: string
  focus: string
  fields: Blocks
  mode: 'blocks' | 'raw'
  originals: Record<string, string>
  scriptLine?: string
  request: string
  notes: string
}
export type Block = { id: string; title: string; scenes: Shot[] }
export type Production = { version: 1; timeline?: Assembly; blocks: Block[]; current: string }
export type Delta = ['+' | '-' | '=', string]
export type Version = {
  speech?: Speech | null
  id: string
  scene: string
  number: number
  mode: Shot['mode']
  fields: Blocks
  raw: string
  model: string
  platform: Shot['platform']
  refs: Sheet[]
  delta: Delta[]
  summary: string
  created: number
  file: string
  web?: boolean
  preview?: Output
  branch?: Branch
  results: Take[]
}
// Sound, dialogue and directing notes do not change a silent preview.
export const stageKey = (s: Shot) =>
  JSON.stringify([
    s.aspect,
    s.cuts.map(({ frames, camera, set, actors, props, light }) => [
      frames,
      camera,
      set,
      actors,
      props,
      light.position,
      light.intensity,
      light.color,
    ]),
  ])
export type Output = {
  fresh?: boolean
  basis?: string
  scene: string
  file: string
  depth: string
  still: string
  frames: number
  fps: number
  width: number
  height: number
  keys: number[]
  digest: string
  stamp: string
  rev: number
}
export type Stored = {
  doc: { value: Production; rev: number } | null
  versions: Version[]
  output: Output[]
  delivery: Delivery
  backupFailed: boolean
}
export const rawKey = (s: Shot) => s.platform + '/' + s.model
export const rawOf = (s: Shot) =>
  s.mode === 'raw' ? (s.originals[rawKey(s)] ?? compile(s.fields)) : compile(s.fields)
export const listScenes = (p: Production) =>
  p.blocks.flatMap((block, i) =>
    block.scenes.map((shot, j) => ({ shot, block, code: 'B' + pad(i + 1) + '-S' + pad(j + 1) }))
  )
export function current(p: Production) {
  const row = listScenes(p).find((x) => x.shot.id === p.current)
  if (!row) throw Error('현재 씬을 찾지 못했습니다.')
  return row
}
export function timeline(cuts: Cut[]) {
  let start = 0
  return cuts.map((cut, i) => {
    const at = start
    start += cut.frames
    return { cut, i, at, end: start }
  })
}
export function cutAt(cuts: Cut[], frame: number) {
  const rows = timeline(cuts)
  const row = rows.find((r) => frame < r.end) ?? rows[rows.length - 1]
  return { ...row, local: Math.min(row.cut.frames - 1, Math.max(0, frame - row.at)) }
}
export function actor(index: number): Actor {
  const x = index === 0 ? -0.88 : Math.min(index * 0.65, 2.5)
  return {
    id: id(),
    name: '배우 ' + (index + 1),
    height: 1.75,
    color: index === 0 ? '#efcc81' : '#a1c8df',
    from: [x, 0, index ? -0.66 : 0.38],
    to: index ? [x, 0, -0.66] : [0.52, 0, 0.22],
    yaw: index ? -32 : 0,
    pose: index ? 'stand' : 'walk',
    head: 0,
    leftArm: 0,
    rightArm: 0,
    leftElbow: 0,
    rightElbow: 0,
    leftKnee: 0,
    rightKnee: 0,
    lean: 0,
  }
}
export function prop(kind: Prop['kind'], position: V3 = [0, 0, -0.65]): Prop {
  const sizes: Record<Prop['kind'], V3> = {
    chair: [0.5, 0.9, 0.52],
    table: [1.75, 0.74, 0.82],
    plant: [0.6, 1.55, 0.6],
    door: [1, 2.2, 0.12],
    window: [1.7, 1.4, 0.16],
    wall: [1.7, 2.6, 0.14],
    box: [0.55, 0.55, 0.55],
    model: [1, 1, 1],
  }
  return {
    id: id(),
    name: props[kind],
    kind,
    position,
    size: sizes[kind],
    color: kind === 'plant' ? '#839887' : kind === 'table' ? '#af9175' : '#8997a8',
    yaw: 0,
  }
}
export function initialCut(): Cut {
  return {
    id: id(),
    title: '첫 동선',
    frames: 48,
    camera: {
      from: [2.7, 1.65, 4.2],
      to: [1.35, 1.55, 3.4],
      target: [0, 1, 0],
      aim: [0, 1, 0],
      lens: 32,
      roll: 0,
      move: 'dolly',
    },
    actors: [actor(0)],
    props: [
      prop('table', [0.5, 0, -1.22]),
      { ...prop('chair', [-0.85, 0, -1.15]), yaw: 30 },
      prop('plant', [-2.65, 0, -1.85]),
      prop('box', [2.18, 0, -0.8]),
    ],
    set: { width: 8, depth: 6, height: 3.5 },
    light: {
      position: [-2.4, 3.3, 2.4],
      intensity: 2.4,
      color: '#ffe3bd',
      note: '왼쪽 창에서 들어오는 오후 빛',
    },
    composition: '미디엄 와이드',
    edit: '바로 잇기',
    action: '테이블 앞을 가로지른다.',
    sound: '발소리',
    dialogue: '',
  }
}
export function following(c: Cut): Cut {
  const next = structuredClone(c)
  next.id = id()
  next.title = '다음 동작'
  next.action = ''
  next.dialogue = ''
  next.sound = ''
  next.actors.forEach((a) => {
    a.from = [...a.to]
    a.pose = 'stand'
  })
  next.camera = { ...next.camera, from: [...next.camera.to], target: [...next.camera.aim], move: 'fixed' }
  return next
}
export function shot(title: string): Shot {
  return {
    id: id(),
    title,
    aspect: '16:9',
    refs: [],
    cuts: [initialCut()],
    platform: 'local',
    model: 'ComfyUI',
    fields: Object.fromEntries(fields.map((k) => [k, ''])) as Blocks,
    mode: 'blocks',
    originals: {},
    request: '',
    notes: '',
    guide: '',
    focus: '',
  }
}
export function startProduction(): Production {
  const scene = shot('씬 01')
  return { version: 1, blocks: [{ id: id(), title: '도입', scenes: [scene] }], current: scene.id }
}
export function addScene(p: Production, block: boolean, copy: boolean) {
  const row = current(p)
  const s = copy ? structuredClone(row.shot) : shot('씬 ' + pad(block ? 1 : row.block.scenes.length + 1))
  if (copy) {
    s.id = id()
    s.title += ' 복사'
    for (const c of s.cuts) c.id = id()
  } else s.refs = structuredClone(row.shot.refs)
  if (block) p.blocks.push({ id: id(), title: '블록 ' + pad(p.blocks.length + 1), scenes: [s] })
  else row.block.scenes.push(s)
  p.current = s.id
}
export function compile(b: Blocks) {
  return fields
    .filter((k) => b[k].trim())
    .map((k) => '[' + headings[k][1] + ']\n' + b[k])
    .join('\n\n')
}
const vec = (v: V3) => '(' + v.map((x) => Number(x.toFixed(2))).join(', ') + ')'
export function chips(c: Cut) {
  return [
    moves[c.camera.move],
    c.composition,
    c.camera.lens + 'mm',
    c.edit,
    c.light.note || '주광',
    c.sound || (c.dialogue ? '대사' : '무음'),
  ]
}
export function describe(s: Shot, genre: string): Blocks {
  const b = s.fields
  const perCut = (fn: (c: Cut) => string) =>
    timeline(s.cuts)
      .map(({ cut, at, end, i }) => pad(i + 1) + ' · ' + secs(at) + '~' + secs(end) + '초 ' + fn(cut))
      .join('\n')
  const by = (role: Sheet['role']) =>
    s.refs
      .filter((r) => r.role === role)
      .map((r) => r.name)
      .join(', ')
  const room = (c: Cut) =>
    [
      c.set.width + ' × ' + c.set.depth + 'm, 높이 ' + c.set.height + 'm',
      c.props.map((o) => o.name + ' ' + vec(o.position) + (o.yaw ? ' ' + o.yaw + '°' : '')).join(' / '),
    ]
      .filter(Boolean)
      .join(' · ')
  const base = room(s.cuts[0])
  const same = s.cuts.every((c) => room(c) === base)
  return {
    genre_look: b.genre_look || [genre, s.aspect, '24fps'].filter(Boolean).join(' · '),
    references:
      s.refs.map((r, i) => '@image' + (i + 1) + ' ' + r.name + ' · ' + roles[r.role]).join('\n') ||
      b.references,
    costume: by('costume') || b.costume,
    place: [by('space'), by('anchor'), same ? base : perCut(room)].filter(Boolean).join(' · '),
    scene:
      s.title +
      '\n' +
      perCut(
        (x) =>
          x.title +
          ' · ' +
          x.composition +
          ', ' +
          x.camera.lens +
          'mm ' +
          moves[x.camera.move] +
          ' ' +
          vec(x.camera.from) +
          ' → ' +
          vec(x.camera.to) +
          'm, 주시점 ' +
          vec(x.camera.target) +
          ' → ' +
          vec(x.camera.aim) +
          ', 롤 ' +
          x.camera.roll +
          '°, ' +
          x.edit
      ),
    position: perCut(
      (x) =>
        x.actors
          .map((a) => a.name + ' ' + vec(a.from) + ' → ' + vec(a.to) + 'm, 방향 ' + a.yaw + '°')
          .join(' / ') || '빈 공간'
    ),
    light: perCut((x) =>
      [x.light.note, vec(x.light.position), x.light.color, '강도 ' + x.light.intensity]
        .filter(Boolean)
        .join(' · ')
    ),
    action_timeline: perCut((x) =>
      [
        x.actors
          .map(
            (a) =>
              a.name +
              ' ' +
              poses[a.pose] +
              (a.head ? ', 고개 ' + a.head + '°' : '') +
              (a.lean ? ', 상체 ' + a.lean + '°' : '') +
              ([a.leftArm, a.rightArm, a.leftElbow, a.rightElbow, a.leftKnee, a.rightKnee].some(Boolean)
                ? ', 팔 ' +
                  a.leftArm +
                  '/' +
                  a.rightArm +
                  '°, 팔꿈치 ' +
                  a.leftElbow +
                  '/' +
                  a.rightElbow +
                  '°, 무릎 ' +
                  a.leftKnee +
                  '/' +
                  a.rightKnee +
                  '°'
                : '')
          )
          .join(', '),
        x.action,
      ]
        .filter(Boolean)
        .join('. ')
    ),
    audio_dialogue: perCut(
      (x) => [x.sound, x.dialogue ? '“' + x.dialogue + '”' : ''].filter(Boolean).join(' · ') || '무음'
    ),
  }
}
export type Task = 'create' | 'retouch' | 'multi' | 'wide'
export function sheetPrompt(kind: Task, s: Shot, subject: string, locked: string, change: string) {
  const bg = kind === 'wide' || kind === 'multi'
  const ref =
    s.refs.find((r) => (bg ? r.role === 'space' || r.role === 'anchor' : r.name === subject)) ??
    (!bg ? s.refs[0] : null)
  if (bg && !ref) throw Error('공간 역할의 배경을 먼저 연결하세요.')
  if (kind === 'retouch' && !ref) throw Error('보정할 원본 시트를 선택하세요.')
  const anchor = ref ? '@image' + (s.refs.indexOf(ref) + 1) + ' ' + ref.name : ''
  const base = anchor ? '기준 이미지 ' + anchor + '. ' : ''
  const preserve =
    locked.trim() ||
    (bg
      ? '문과 창의 위치, 가구의 방향, 재료, 광원의 방향'
      : ref?.role === 'costume'
        ? '옷의 재단선, 원단과 색'
        : ref?.role === 'prop'
          ? '외곽선, 재질과 실제 크기'
          : '얼굴 비율, 머리 모양, 체형, 의상의 소재와 색')
  const actions = {
    create:
      (subject.trim() || '주연') +
      ' 시트. 같은 대상의 정면, 측면, 뒷면과 핵심 세부를 같은 배율과 중립 조명으로 나란히 놓는다.',
    retouch: '기준 시트의 구도와 크기를 유지한다. 지정한 부위만 보정한다.',
    multi:
      '같은 공간의 정면 전경, 입구에서 안쪽을 보는 시점, 반대편에서 입구를 보는 역방향, 가구 높이의 측면을 네 칸에 담는다. 각 칸의 수평선과 동선을 일치시킨다.',
    wide: '바닥에서 3.5m 높이의 방 구석 위에 카메라를 고정한다. 18mm 광각으로 대각선 반대쪽 아래를 내려다본다. 양쪽 벽과 바닥 경계, 출입구와 가구 사이 통로가 한 화면에 보이게 한다. 어안 왜곡을 피한다.',
  }
  if (kind === 'retouch' && !change.trim()) throw Error('바꿀 부분을 적어 주세요.')
  return [
    base + actions[kind],
    '고정할 요소 · ' + preserve,
    change.trim() ? '변경할 부분 · ' + change.trim() : '',
  ]
    .filter(Boolean)
    .join('\n')
}
