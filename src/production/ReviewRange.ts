import type { Proof } from './frames'
import type { Take } from './production'

export type Choice = 'include' | 'exclude'
type SavedRange = {
  id: string
  choice: Choice | 'common' | 'standalone'
  common: number
  right: number
  end: number
  proof: string
  hash: string
  version: string
  last?: { frame: number; hash: string }
}

export type ReviewProof = Proof & { needsReview?: boolean }

export function savedRange(take: Take, version: string, meta: ReviewProof | null) {
  const scores = take.scores as { proof?: string; range?: SavedRange } | null
  const range = scores?.range
  const standalone = take.kind === 'video' && meta?.left === 0
  if (
    !range?.id ||
    !meta ||
    meta.needsReview ||
    take.id !== meta.id ||
    take.status !== 'passed' ||
    scores?.proof !== meta.proof ||
    range.proof !== meta.proof ||
    range.hash !== take.hash ||
    range.hash !== meta.hash ||
    range.version !== version ||
    range.common !== (standalone ? 0 : meta.count) ||
    range.right !== meta.right ||
    (standalone
      ? range.choice !== 'standalone' || meta.count !== meta.right
      : meta.right === meta.count
        ? range.choice !== 'common'
        : range.choice !== 'include' && range.choice !== 'exclude') ||
    ((standalone || range.choice === 'include') &&
      (range.last?.frame !== meta.right - 1 || !/^[0-9a-f]{64}$/.test(range.last.hash))) ||
    range.end !== (range.choice === 'include' ? meta.right : meta.count)
  )
    return null
  return range
}

export function tailRequest(meta: Proof, choice: Choice | null, receipt: string | null) {
  if (meta.left === 0) {
    return meta.right === meta.count && !choice && receipt
      ? { choice: 'standalone', frame: meta.right - 1, receipt }
      : null
  }
  if (meta.right <= meta.count) return null
  if (choice === 'exclude') return { choice }
  if (choice === 'include' && receipt) return { choice, frame: meta.right - 1, receipt }
  return null
}

// Display only. All seeks, notes, verdicts and locks use the untrimmed source grid.
export function firstUsable(model: string) {
  return /(?:^|[^a-z0-9])(?:kling|클링)(?:[\s_-]*(?:ai|video|v))*[\s_-]*4[._-]5(?:$|[^0-9])/i.test(model)
    ? 12
    : 0
}

export function usage(first: number, end: number) {
  return end <= first ? '사용 구간 없음' : first + '~' + (end - 1) + '번 · ' + (end - first) + '프레임'
}

// Never prefetch the unpaired last frame. It must be the actual playback or seek target.
export function readLimit(meta: Proof, target: number) {
  if (target === meta.right - 1) return meta.right
  if (meta.left === 0) return meta.right - 1
  if (meta.right === meta.count) return meta.right
  return target < meta.count ? meta.count : meta.right - 1
}
