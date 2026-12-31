import { stamp, type Lineage, type Scores, type Shot, type Take, type Version, rawKey } from './production.ts'
import type { Aspect, Cut } from './scene-types.ts'
import type { Query } from './session.ts'
export type ReviewDraft = {
  scores: Scores
  note: string
  anchor: number | null
  failure: string
  refund: string
  status: Take['status']
}
export type Scan = { samples: number; flat: number; still: number; all_flat: boolean; notes: Scores['notes'] }
export type Proof = {
  scan: Scan
  id: string
  hash: string
  proof: string
  count: number
  left: number
  right: number
  fps: number
  folder: string
  blocking: { aspect: Aspect; cuts: Cut[] } | null
}
export type Pair = { index: number; left: string | null; right: string }
export type Feedback = {
  id: string
  kind: string
  code: string
  text: string
  label: string
  targets: string[]
  take: string
  time: number
}
export type Subject = { version: Version; take: Take }
export function takeQuery<T>(query: Query, kind: string, extra: object = {}) {
  return query<T>({ op: 'take', request: { kind, ...extra } })
}
export function samples(count: number, full: boolean) {
  const frames: number[] = []
  for (let n = 0; ; n++) {
    const i = full ? n : Math.round((n * 24) / 10)
    if (i >= count) break
    frames.push(i)
  }
  return frames
}
export function advance(current: number, count: number, by: number, tenth = false) {
  const frame = tenth ? Math.round(((Math.round((current * 10) / 24) + by) * 24) / 10) : current + by
  return Math.max(0, Math.min(count - 1, frame))
}

export function sourceVersion({ version, take }: Subject, kind: Lineage, versions: Version[]) {
  if (kind !== 'fresh_root') return version
  const seen = new Set<string>()
  let { parent } = take
  while (parent) {
    if (seen.has(parent)) throw Error('테이크의 부모 기록이 순환합니다.')
    seen.add(parent)
    const id = parent
    const previous = versions.find((v) => v.scene === version.scene && v.results.some((t) => t.id === id))
    const item = previous?.results.find((t) => t.id === id)
    if (!previous || !item) throw Error('최초 발행판을 찾을 수 없습니다.')
    version = previous
    parent = item.parent
  }
  return version
}
export function branchDraft(s: Shot, { version, take }: Subject, kind: Lineage, scores: Scores, basis: Shot) {
  if (basis.id !== s.id || version.scene !== s.id) throw Error('같은 씬의 발행판을 선택하세요.')
  s.cuts = structuredClone(basis.cuts)
  s.aspect = basis.aspect
  if (version.speech) s.speech = structuredClone(version.speech)
  else delete s.speech
  s.guide = basis.guide
  s.focus = basis.focus

  s.branch = { take: take.id, hash: take.hash, kind }
  s.fields = structuredClone(version.fields)
  s.refs = structuredClone(version.refs)
  s.web = version.web ?? false
  s.platform = version.platform
  s.model = version.model
  s.mode = 'raw'
  const reason =
    kind === 'incremental_edit'
      ? '직전 결과의 다른 부분은 유지한다.'
      : kind === 'upscale_promote'
        ? '채택한 원본의 구도와 연기를 유지한다.'
        : '마스터 시트와 촬영 기준에서 다시 시작한다.'
  const changes = scores.notes.map((n) => stamp(n.frame) + ' · ' + n.text)
  s.originals[rawKey(s)] = [version.raw, '', reason, ...changes, scores.comment.trim()].join('\n').trim()
}
export const branchNames = { incremental_edit: '작은 수정', fresh_root: '큰 변경', upscale_promote: '승격' }
export const failures = {
  none: '해당 없음',
  censorship: '검열',
  copyright: '저작권',
  duration: '길이',
  quota: '한도',
  network: '연결',
  other: '기타',
}
export const scoreLabels = {
  consistency: '일관성',
  reality_coherence: '현실 정합성',
  controllability: '통제성',
}
export const checks = [
  '음소거해도 시선과 의도가 읽힘',
  '핵심 포즈 3장의 실루엣이 명확함',
  '체중 이동과 관성이 자연스러움',
  '여백과 가속의 대비가 살아 있음',
  '화풍과 색채가 장면의 감정을 살림',
]
export function loadPairs(query: Query, meta: Proof, frames: number[], strip: boolean) {
  return takeQuery<Pair[]>(query, 'images', { id: meta.id, proof: meta.proof, frames, strip })
}
export function startScores(t: Take, animation: boolean): Scores {
  const s = t.scores
  return {
    consistency: s?.consistency ?? 0,
    reality_coherence: s?.reality_coherence ?? 0,
    controllability: s?.controllability ?? 0,
    notes: s?.notes ?? [],
    comment: s?.comment ?? '',
    animation: s?.animation ?? (animation ? checks.map(() => false) : undefined),
  }
}
