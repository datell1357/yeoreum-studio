export const filters = [
  { key: 'all', label: '전체', bit: 31 },
  { key: 'video', label: '영상', bit: 1 },
  { key: 'audio', label: '소리', bit: 2 },
  { key: 'ko', label: '한국어 자막', bit: 4 },
  { key: 'en', label: '영어 자막', bit: 8 },
  { key: 'ja', label: '일본어 자막', bit: 16 },
] as const

export type Filter = (typeof filters)[number]['key']
export type Report = { frames: number; masks: number[] }
// 편집 컷과 달리 대조 화면에서는 끝 프레임도 포함한다.
type Interval = { start: number; end: number }

export function checkedMasks(report: Report, frames: number) {
  if (
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    report?.frames !== frames ||
    !Array.isArray(report.masks) ||
    report.masks.length !== frames
  )
    throw Error('전체 프레임을 확인하지 못했습니다. 출력본 목록을 다시 읽으세요.')
  for (const mask of report.masks) {
    if (!Number.isInteger(mask) || mask < 0 || mask > 31)
      throw Error('판독할 수 없는 항목이 있습니다. 다시 검사하세요.')
  }
  return report.masks
}

export function editRange(first: string, last: string, frames: number): Interval | null {
  if (!/^\d+$/.test(first) || !/^\d+$/.test(last)) return null
  const start = Number(first)
  const end = Number(last)
  return start <= end && end < frames ? { start, end } : null
}

export function groupChanges(masks: readonly number[], filter: Filter, exclude?: Interval) {
  const counts = { all: 0, video: 0, audio: 0, ko: 0, en: 0, ja: 0 }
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
    if (previous && previous.end + 1 === i) previous.end = i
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
