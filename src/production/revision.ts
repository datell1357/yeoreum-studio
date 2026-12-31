import { listScenes, type Production, type Version } from './production.ts'
import type { Clip, Source, Span } from './timeline.ts'

export type RevisionHit = Span & { source: number }
export type RevisionOrigin = { take: string; scene: string; index: number; source: number }

// The source picker, current storyboard scene and most recent lock may all differ from this cut.
export function revisionTarget(body: Production, versions: Version[], source: Source) {
  if (source.camera) return
  const row = listScenes(body).find(({ shot }) => shot.id === source.scene)
  const version = versions.find((v) => v.scene === source.scene && v.number === source.version)
  const take = version?.results.find((t) => t.id === source.id)
  if (!row || !version || !take?.locked || take.status !== 'passed' || take.kind !== 'video') return
  if (!take.scores || !source.proof || !('proof' in take.scores) || take.scores.proof !== source.proof) return
  return { code: row.code, version, take }
}

export function revisionRoute(body: Production, versions: Version[], hit: RevisionHit, source: Source) {
  if (body.timeline?.clips[hit.index] !== hit.clip || hit.clip.take !== source.id) return
  const target = revisionTarget(body, versions, source)
  if (!target) return
  const scene = target.version.scene
  return {
    body: body.current === scene ? body : { ...body, current: scene },
    origin: { scene, take: target.take.id, index: hit.index, source: hit.source },
  }
}

export function revisionFrame(entries: Span[], origin: RevisionOrigin | null) {
  if (!origin) return 0
  const entry = entries[origin.index]
  if (!entry || entry.clip.take !== origin.take) return 0
  const local = origin.source - entry.clip.start
  return local >= 0 && local < entry.length ? entry.start + local : 0
}

// Speech uses source frames. Never suggest a replacement across a previously applied patch.
export function speechWindow(clip: Clip, position: number) {
  const start = Math.max(clip.start, Math.min(position, clip.end - 1))
  const next = clip.patches.find((p) => p.end > start)
  if (next && next.start <= start) return { start: next.start, end: next.end, existing: true }
  return { start, end: next?.start ?? clip.end, existing: false }
}
