const added = 32
const removed = 64
const oneSided = added | removed
const captionFilters = [
  { key: 'ko', label: '한국어 자막', bit: 4 },
  { key: 'en', label: '영어 자막', bit: 8 },
  { key: 'ja', label: '일본어 자막', bit: 16 },
] as const
const fixedFilters = [
  { key: 'all', label: '전체', bit: 31 | oneSided },
  { key: 'video', label: '영상', bit: 1 },
  { key: 'audio', label: '소리', bit: 2 },
  ...captionFilters,
] as const

export const filters = [
  ...fixedFilters,
  { key: 'added', label: '현재만', bit: added },
  { key: 'removed', label: '기준만', bit: removed },
] as const
export const filtersFor = (aligned: boolean) => aligned ? filters : fixedFilters

export type Filter = (typeof filters)[number]['key']
export type Inspection = 'compare_edits' | 'compare_outputs'
type View = 'edits' | 'output' | 'only'
type Position = { current: number | null; prior: number | null }
type Span = Position & { length: number }
type Subtitles = Record<'ko' | 'en' | 'ja', string>
export type Pair = {
  current: string | null
  prior: string | null
  captions: { current: Subtitles | null; prior: Subtitles | null }
}
export type Report = {
  frames: number
  masks?: number[]
  spans?: Span[]
  repeated?: boolean
  edits?: number[]
  reasons?: number[]
}
type Comparison = {
  frames: number
  alignment?: ReturnType<typeof checkedAlignment>
  edits?: number[]
  reasons?: number[]
  views: { key: View; values: number[] }[]
}
type Output = { id: number; hash: string; frames: number }
// 편집 컷과 달리 대조 화면에서는 끝 프레임도 포함한다.
type Interval = { start: number; end: number }

export function comparisonRequest(
  rev: number, current: Output, prior: Output, bySource: boolean, kind: Inspection = 'compare_outputs'
) {
  const identify = ({ id, hash }: Output) => ({ id, hash })
  const aligned = kind === 'compare_edits' || bySource || current.frames !== prior.frames
  return { rev, current: identify(current), prior: identify(prior), ...(aligned && { aligned: true }) }
}

function checkedValues(values: number[] | undefined, frames: number) {
  if (
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    !Array.isArray(values) ||
    values.length !== frames
  )
    throw Error('전체 프레임을 확인하지 못했습니다. 출력본 목록을 다시 읽으세요.')
  return values
}

export function checkedMasks(report: Report, frames: number) {
  const masks = checkedValues(report?.masks, frames)
  if (report.frames !== frames) throw Error('출력본의 프레임 수가 다릅니다. 목록을 다시 읽으세요.')
  if (
    report.spans !== undefined || report.repeated !== undefined ||
    report.edits !== undefined || report.reasons !== undefined
  )
    throw Error('대조 방식이 다릅니다. 다시 검사하세요.')
  for (const mask of masks) {
    if (!Number.isInteger(mask) || mask < 0 || mask > 31)
      throw Error('판독할 수 없는 항목이 있습니다. 다시 검사하세요.')
  }
  return masks
}

export function checkedAlignment(report: Report, current: number, prior: number) {
  const values = checkedValues(report?.masks ?? report?.edits, report?.frames)
  const { frames, spans, repeated } = report
  const invalid = '두 출력본의 대조 위치를 확인할 수 없습니다. 다시 검사하세요.'
  if (
    !Number.isSafeInteger(current) || current < 1 || !Number.isSafeInteger(prior) || prior < 1 ||
    frames < Math.max(current, prior) || frames > current + prior ||
    !Array.isArray(spans) || typeof repeated !== 'boolean'
  ) throw Error(invalid)

  // 각 판의 번호는 건너뛰거나 반복할 수 없다. 한쪽이 없을 때만 해당 번호가 멈춘다.
  let left = 0
  let right = 0
  let index = 0
  let matched = 0
  for (const span of spans) {
    if (
      !span || !Number.isSafeInteger(span.length) || span.length < 1 || span.length > frames - index ||
      (span.current === null && span.prior === null) ||
      (span.current !== null && span.current !== left) ||
      (span.prior !== null && span.prior !== right)
    ) throw Error(invalid)
    const only = span.current === null ? removed : span.prior === null ? added : 0
    const end = index + span.length
    for (; index < end; index++) {
      const mask = values[index]
      if (only ? mask !== only : !Number.isInteger(mask) || mask < 0 || mask > 31)
        throw Error(invalid)
    }
    if (span.current !== null) left += span.length
    if (span.prior !== null) right += span.length
    if (!only) matched += span.length
  }
  if (index !== frames || left !== current || right !== prior) throw Error(invalid)
  return { spans, repeated, matched, added: current - matched, removed: prior - matched }
}

export function checkedReport(
  report: Report, current: number, prior: number, aligned: boolean, kind: Inspection
): Comparison {
  const quick = kind === 'compare_edits'
  if (!aligned) {
    if (quick || current !== prior) throw Error('원본 기준으로 다시 비교하세요.')
    return { frames: current, views: [{ key: 'output', values: checkedMasks(report, current) }] }
  }
  if (quick && report?.masks !== undefined) throw Error('편집 기록 비교 응답을 확인할 수 없습니다.')
  const alignment = checkedAlignment(report, current, prior)
  const { frames } = report
  const output = quick ? undefined : checkedValues(report.masks, frames)
  const edits = checkedValues(report.edits, frames)
  const reasons = checkedValues(report.reasons, frames)
  for (let i = 0; i < frames; i++) {
    const reason = reasons[i]
    const mask = output ? output[i] : edits[i]
    if (!Number.isInteger(reason) || reason < 0 || reason > 255)
      throw Error('편집 사유를 판독할 수 없습니다. 다시 검사하세요.')
    // 두 판의 SRT와 한쪽 부재는 공통이다. 화소·소리의 차이는 편집 설정과 별개다.
    if (mask & oneSided) {
      if (edits[i] !== mask || reason !== 0) throw Error('한쪽에만 있는 위치의 편집 기록이 잘못됐습니다.')
    } else {
      const video = reason & 0x0f ? 1 : 0
      const audio = reason & 0xf0 ? 2 : 0
      const captions = mask & (4 | 8 | 16)
      if (edits[i] !== (captions | video | audio))
        throw Error('편집 항목과 사유 또는 자막이 일치하지 않습니다. 다시 검사하세요.')
    }
  }
  const views: Comparison['views'] = [{ key: 'edits', values: edits }]
  if (output) {
    views.unshift({ key: 'output', values: output })
    // 다른 항목이라도 같은 위치에 편집 변경이 있으면 출력만 보기에서 제외한다.
    views.push({ key: 'only', values: output.map((mask, i) => edits[i] === 0 ? mask : 0) })
  }
  return { frames, alignment, edits, reasons, views }
}

const reasonLabels = [
  '화면 키프레임', '화면 페이드', '겹침 영상', '새긴 자막',
  '원음 음량', '교체 음성', '추가 음원', '소리 페이드',
]

export function editReason(edit: number, reason: number) {
  const labels = reasonLabels.filter((_, i) => reason & (1 << i))
  for (const { bit, label } of captionFilters) if (edit & bit) labels.push(label)
  return labels.join(' · ')
}

export function framesAt(spans: readonly Span[] | undefined, index: number): Position {
  if (!spans) return { current: index, prior: index }
  for (const span of spans) {
    if (index < span.length && index >= 0) {
      return {
        current: span.current === null ? null : span.current + index,
        prior: span.prior === null ? null : span.prior + index,
      }
    }
    index -= span.length
  }
  throw Error('대조 위치가 범위를 벗어났습니다.')
}

// 필터에 맞는 변경이 없으면 편집기의 현재 프레임에 해당하는 대조 위치를 보여 준다.
export function positionOf(spans: readonly Span[] | undefined, frame: number) {
  if (!spans) return frame
  let start = 0
  for (const span of spans) {
    if (span.current !== null && frame >= span.current && frame < span.current + span.length)
      return start + frame - span.current
    start += span.length
  }
  throw Error('현재 프레임이 대조 범위를 벗어났습니다.')
}

export function checkedPair(pair: Pair, position: Position) {
  for (const side of ['current', 'prior'] as const) {
    const image = pair?.[side]
    const cue = pair?.captions?.[side]
    if (position[side] === null) {
      if (image !== null || cue !== null) throw Error('없는 위치에 화면이나 자막이 있습니다.')
      continue
    }
    if (typeof image !== 'string' || !image.startsWith('data:image/'))
      throw Error('출력본의 화면을 읽을 수 없습니다.')
    if (!cue || [cue.ko, cue.en, cue.ja].some((v) => typeof v !== 'string'))
      throw Error('자막 내용을 확인할 수 없습니다.')
  }
  return pair
}

export function editRange(first: string, last: string, frames: number): Interval | null {
  if (!/^\d+$/.test(first) || !/^\d+$/.test(last)) return null
  const start = Number(first)
  const end = Number(last)
  return start <= end && end < frames ? { start, end } : null
}

export function groupChanges(masks: readonly number[], filter: Filter, exclude?: Interval) {
  const counts = { all: 0, video: 0, audio: 0, ko: 0, en: 0, ja: 0, added: 0, removed: 0 }
  const bit = filters.find((item) => item.key === filter)!.bit
  const ranges: Interval[] = []
  for (let i = 0; i < masks.length; i++) {
    const mask = masks[i]
    if (!mask || (exclude && i >= exclude.start && i <= exclude.end)) continue
    for (const item of filters) {
      if (mask & item.bit) counts[item.key]++
    }
    if (!(mask & bit)) continue
    const previous = ranges.at(-1)
    if (previous && previous.end + 1 === i && (masks[previous.end] & oneSided) === (mask & oneSided))
      previous.end = i
    else ranges.push({ start: i, end: i })
  }
  return { counts, count: counts[filter], ranges }
}

export function locateChange(ranges: readonly Interval[], index: number) {
  const at = ranges.findIndex((range) => range.end >= index)
  const next = at < 0 ? ranges.length : at
  const inside = at >= 0 && ranges[at].start <= index
  return {
    current: inside ? at : -1,
    prev: ranges[next - 1]?.start,
    next: ranges[inside ? at + 1 : next]?.start,
  }
}
