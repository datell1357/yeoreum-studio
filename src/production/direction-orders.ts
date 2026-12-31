import { parseOrders, type Change, type Rail } from './parse-orders.ts'
import {
  describe, fields, listScenes, moves, poses, rawOf, secs, stamp, total, type Production,
} from './production.ts'
import type { Cut, V3 } from './scene-types.ts'
import { revisionTarget } from './revision.ts'
import type { Session } from './session.ts'
import { draftOnly, editProblem, runTimeline, spans, type Assembly, type Catalog } from './timeline.ts'

type Difference = { target: string; field: string; before: string; after: string }
const duration = (n: number) => secs(n) + '초 · ' + n + 'f'
const movement = (c: Cut['camera']) =>
  moves[c.move] + ' · 도착 (' + c.to.join(', ') + ') · 주시 (' + c.aim.join(', ') + ')'

// 연출 패널의 이동 프리셋처럼 출발점과 최초 주시점은 보존한다.
function moveCamera(c: Cut['camera'], value: Rail) {
  c.to = [...c.from]
  c.aim = [...c.target]
  switch (value) {
    case '고정':
      c.move = 'fixed'
      break
    case '전진':
    case '후진': {
      const delta = c.target.map((v, i) => v - c.from[i])
      const distance = Math.hypot(...delta)
      if (!distance) throw Error('카메라의 출발점과 주시점을 먼저 구분하세요.')
      const amount = Math.min(1.6, distance * 0.52) * (value === '후진' ? -1 : 1)
      c.move = 'dolly'
      c.to = c.from.map((v, i) => Number((v + amount * delta[i] / distance).toFixed(2))) as V3
      if (c.to.every((v, i) => v === c.from[i]) || c.to.every((v, i) => v === c.target[i]))
        throw Error('카메라와 주시점 사이의 거리가 너무 짧습니다.')
      break
    }
    case '횡이동':
      c.move = 'truck'
      c.to[0] += 1.5
      c.aim[0] += 1.5
      break
    case '상승':
      c.move = 'crane'
      c.to[1] += 1.4
  }
  if ([...c.to, ...c.aim].some((v) => !Number.isFinite(v) || Math.abs(v) > 100))
    throw Error('카메라 이동이 촬영 좌표 범위를 벗어납니다.')
}

function direct(cut: Cut, change: Exclude<Change, { key: 'volume' }>, target: string): Difference {
  const diff = (field: string, before: string, after: string) => ({ target, field, before, after })
  switch (change.key) {
    case 'lens': {
      const before = cut.camera.lens
      cut.camera.lens = change.value
      return diff('렌즈', before + 'mm', cut.camera.lens + 'mm')
    }
    case 'rail': {
      const before = movement(cut.camera)
      moveCamera(cut.camera, change.value)
      return diff('카메라', before, movement(cut.camera))
    }
    case 'light': {
      const before = cut.light.intensity
      cut.light.intensity = change.value
      return diff('조명 강도', String(before), String(cut.light.intensity))
    }
    case 'composition': {
      const before = cut.composition
      cut.composition = change.value
      return diff('구도', before, cut.composition)
    }
    case 'pose': {
      if (change.actor === undefined && cut.actors.length !== 1)
        throw Error(target + '의 배우 수를 확인하고 배우 번호를 적어 주세요.')
      const n = change.actor ?? 1
      const actor = cut.actors[n - 1]
      if (!actor) throw Error(target + '에 ' + n + '번 배우가 없습니다.')
      const before = actor.pose
      actor.pose = change.value
      return diff(n + '번 배우 · ' + actor.name, poses[before], poses[actor.pose])
    }
    case 'frames': {
      const before = cut.frames
      const frames = change.relative ? before + change.direction * change.value : change.value
      if (frames < 1 || frames > 1440) throw Error(target + ' 길이는 1~1,440프레임이어야 합니다.')
      if (change.direction && change.direction * (frames - before) < 0)
        throw Error(target + '의 현재 길이와 늘리거나 줄일 방향이 맞지 않습니다.')
      cut.frames = frames
      return diff('길이', duration(before), duration(frames))
    }
  }
}

// 제안용 복제본에서만 연출과 편집을 계산한다. 실패한 지시는 세션 이력에 들어가지 않는다.
export function planOrders(text: string, body: Production, genre: string) {
  const orders = parseOrders(text, body)
  const next = structuredClone(body)
  const original = listScenes(body)
  const rows = listScenes(next)
  const entries = spans(next.timeline?.clips ?? []).entries
  const changes: Difference[] = []
  const requested = new Set<string>()
  const scenes = new Set<number>()
  const clips = new Set<number>()
  const updated = new Set<string>()
  let automatic = 0
  function compare(d: Difference) {
    const key = d.target + '/' + d.field
    if (requested.has(key)) throw Error(d.target + '의 ' + d.field + ' 값을 한 번만 지정하세요.')
    requested.add(key)
    if (d.before === d.after) return false
    changes.push(d)
    return true
  }
  for (const { target, change } of orders) {
    for (const index of target.indices) {
      if (change.key === 'volume') {
        const { clip, start, end } = entries[index]
        const label = '편집 ' + (index + 1) + '번 컷 · ' + stamp(start) + ' ~ ' + stamp(end)
        if (!change.original && (clip.patches.length || (clip.sound && clip.level)))
          throw Error(label + '에 별도 음향이 있습니다. 원본 소리만 바꾸려면 ‘원음’을 적어 주세요.')
        const before = clip.volume
        clip.volume = change.value === 'unmute' ? before || 100 : change.value
        if (compare({ target: label, field: '원음', before: before + '%', after: clip.volume + '%' }))
          clips.add(index)
        continue
      }
      const { shot, code } = rows[index]
      const label = (index + 1) + '번 씬 · ' + code + ' ' + shot.title
      if (!shot.cuts.length) throw Error(label + '에 촬영 컷이 없습니다.')
      if (change.key === 'frames' && shot.cuts.length > 1 && target.cut === undefined)
        throw Error(label + '에 촬영 컷이 여러 개입니다. ‘각 컷’이나 ‘첫 컷’처럼 범위를 정해 주세요.')
      const n = target.cut === 'last' ? shot.cuts.length : target.cut
      if (typeof n === 'number' && !shot.cuts[n - 1]) throw Error(label + '에 ' + n + '번 컷이 없습니다.')
      for (const [j, cut] of shot.cuts.entries()) {
        if (typeof n === 'number' && n !== j + 1) continue
        if (compare(direct(cut, change, label + ' · ' + (j + 1) + '컷'))) {
          scenes.add(index)
          updated.add(index + '/' + j)
        }
      }
    }
  }
  if (!changes.length) throw Error('이미 지정한 값과 같습니다. 바꿀 항목을 확인하세요.')
  for (const i of scenes) {
    const { shot, code } = rows[i]
    const old = original[i].shot
    if (total(shot.cuts) > 14400) throw Error(code + '의 전체 길이가 10분을 넘습니다.')
    // 세션의 현재 씬 자동 갱신 규칙을 나머지 씬에도 적용한다. 직접 쓴 블록은 보존한다.
    const before = describe(old, genre)
    const after = describe(shot, genre)
    for (const k of fields) {
      if (old.fields[k] === before[k] && before[k] !== after[k]) {
        shot.fields[k] = after[k]
        automatic++
      }
    }
    if (old.mode === 'raw' && rawOf(old) !== rawOf(shot))
      throw Error(code + '의 원문을 먼저 확인하세요. 원문을 자동으로 바꾸지 않습니다.')
  }
  if (clips.size && next.timeline) {
    const problem = editProblem(next.timeline)
    if (problem) throw Error(problem)
  }
  const report = {
    changes, automatic, same: requested.size - changes.length,
    scenes: scenes.size, cuts: updated.size, clips: clips.size,
    keptScenes: rows.length - scenes.size, keptClips: entries.length - clips.size,
  }
  return { next, report }
}

export type OrderContext = {
  profile: string
  project: string
  genre: string
  revision: number
  session: Pick<Session, 'phase' | 'ready' | 'busy' | 'flags' | 'rev' | 'body' | 'latest' |
    'query' | 'edit' | 'allVersions' | 'delivery' | 'undo' | 'historyMove'>
}
type Live = () => OrderContext | null
const stale = '작품이나 편집 상태가 달라졌습니다. 다시 비교하세요.'
function ready(live: Live) {
  const ctx = live()
  if (!ctx?.project || !ctx.profile) throw Error(stale)
  const s = ctx.session
  if (!s.ready || s.busy || s.flags.current.busy || s.body !== s.latest.current) throw Error(stale)
  return ctx
}

// 타임라인 저장 때 검증하는 모든 영상 구간을 조회한다. 원본을 연결하거나 저장하지 않는다.
async function sourceProof(s: OrderContext['session'], edit: Assembly) {
  const { list } = await runTimeline<Catalog>(s.query, 'catalog')
  const sources = new Map(list.map((v) => [v.id, v]))
  if (sources.size !== list.length) throw Error('06에서 중복된 원본 번호를 확인하세요.')
  const used = new Set<string>()
  for (const c of [...edit.clips, ...(edit.overlays ?? [])]) {
    const v = sources.get(c.take)
    if (!v || !v.proof || ![c.start, c.end, v.first, v.frames].every(Number.isSafeInteger) ||
        v.first < 0 || c.start < v.first || c.end > v.frames || c.start >= c.end)
      throw Error('06에서 연결된 원본과 확인한 구간을 점검하세요.')
    if (used.has(c.take)) continue
    if (!v.camera && !revisionTarget(s.body, s.allVersions, v)) throw Error('테이크의 잠금과 검수 기록을 확인하세요.')
    if (draftOnly(v.model) && edit.size !== 480) throw Error('06에서 출력 크기를 480p로 맞춰 주세요.')
    used.add(c.take)
  }
  return JSON.stringify([...used].map((id) => sources.get(id)))
}

function snapshot({ profile, project, genre, revision, session: s }: OrderContext) {
  return JSON.stringify([profile, project, genre, revision, s.phase, s.rev, s.body, s.allVersions, s.delivery])
}

// 확인 대기 중에는 제안용 문서를 외부에 노출하지 않는다. 취소·창 닫기는 live를 무효화한다.
export async function previewOrders(text: string, live: Live) {
  const ctx = ready(live)
  const { body, query } = ctx.session
  const pin = snapshot(ctx)
  const { next, report } = planOrders(text, body, ctx.genre)
  const edit = report.clips ? next.timeline : undefined
  const proof = edit && await sourceProof(ctx.session, edit)
  function recheck() {
    const now = ready(live)
    if (now.session.body !== body || now.session.query !== query || snapshot(now) !== pin) throw Error(stale)
    return now.session
  }
  recheck()
  let used = false
  async function apply() {
    const initial = recheck()
    if (edit && await sourceProof(initial, edit) !== proof) throw Error(stale)
    const s = edit ? recheck() : initial
    if (used) throw Error(stale)
    used = true
    s.edit((_, draft) => {
      if (report.scenes) draft.blocks = next.blocks
      if (edit) draft.timeline = edit
    })
    const applied = s.latest.current
    if (applied === body) throw Error(stale)
    return function undo() {
      const now = ready(live)
      const current = now.session
      if (now.project !== ctx.project || now.profile !== ctx.profile || current.query !== query ||
          current.latest.current !== applied || !current.undo || current.rev !== ctx.session.rev)
        throw Error('뒤이은 작업이 있어 이 지시만 되돌릴 수 없습니다. 편집 이력을 확인하세요.')
      current.historyMove()
      if (current.latest.current !== body) throw Error('실행 취소 결과를 확인하세요.')
    }
  }
  return { report, apply }
}
export type Proposal = Awaited<ReturnType<typeof previewOrders>>
