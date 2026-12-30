const added = 32
const removed = 64
const oneSided = added | removed
const fixedFilters = [
  { key: 'all', label: '전체', bit: 31 | oneSided },
  { key: 'video', label: '영상', bit: 1 },
  { key: 'audio', label: '소리', bit: 2 },
  { key: 'ko', label: '한국어 자막', bit: 4 },
  { key: 'en', label: '영어 자막', bit: 8 },
  { key: 'ja', label: '일본어 자막', bit: 16 },
] as const

export const filters = [
  ...fixedFilters,
  { key: 'added', label: '현재만', bit: added },
  { key: 'removed', label: '기준만', bit: removed },
] as const
export const filtersFor = (aligned: boolean) => aligned ? filters : fixedFilters

export type Filter = (typeof filters)[number]['key']
type Position = { current: number | null; prior: number | null }
type Span = Position & { length: number }
type Subtitles = Record<'ko' | 'en' | 'ja', string>
export type Pair = {
  current: string | null
  prior: string | null
  captions: { current: Subtitles | null; prior: Subtitles | null }
}
export type Report = { frames: number; masks: number[]; spans?: Span[]; repeated?: boolean }
type Output = { id: number; hash: string; frames: number }
// 편집 컷과 달리 대조 화면에서는 끝 프레임도 포함한다.
type Interval = { start: number; end: number }

export function comparisonRequest(rev: number, current: Output, prior: Output, bySource: boolean) {
  const identify = ({ id, hash }: Output) => ({ id, hash })
  const aligned = bySource || current.frames !== prior.frames
  return { rev, current: identify(current), prior: identify(prior), ...(aligned && { aligned: true }) }
}

function checkLength(report: Report, frames: number) {
  if (
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    report?.frames !== frames ||
    !Array.isArray(report.masks) ||
    report.masks.length !== frames
  )
    throw Error('전체 프레임을 확인하지 못했습니다. 출력본 목록을 다시 읽으세요.')
}

export function checkedMasks(report: Report, frames: number) {
  checkLength(report, frames)
  if (report.spans !== undefined || report.repeated !== undefined)
    throw Error('대조 방식이 다릅니다. 다시 검사하세요.')
  for (const mask of report.masks) {
    if (!Number.isInteger(mask) || mask < 0 || mask > 31)
      throw Error('판독할 수 없는 항목이 있습니다. 다시 검사하세요.')
  }
  return report.masks
}

export function checkedAlignment(report: Report, current: number, prior: number) {
  checkLength(report, report?.frames)
  const { frames, masks, spans, repeated } = report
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
      const mask = masks[index]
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
