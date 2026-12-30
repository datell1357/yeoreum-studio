import { advance } from './frames.ts'
import type { Query } from './session.ts'
import {
  draftOnly,
  playable,
  runTimeline,
  type Assembly,
  type Clip,
  type Motion,
  type Overlay,
  type Source,
} from './timeline.ts'

export const maxKeys = 32
export const maxOverlays = 32
export const placement = [
  { key: 'x', label: '위치 X', min: -100, max: 100 },
  { key: 'y', label: '위치 Y', min: -100, max: 100 },
  { key: 'scale', label: '배율', min: 10, max: 300 },
  { key: 'opacity', label: '불투명도', min: 0, max: 100 },
] as const
export const motionFields = [
  ...placement,
  { key: 'rotation', label: '회전', min: -360, max: 360 },
  { key: 'speed', label: '상대 속도', min: 25, max: 400 },
] as const

const within = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max

// at is a local output frame, independent of the source trim and the video speed curve.
export function motionAt(keys: Motion[], at: number): Motion {
  if (!keys.length) return { at, x: 0, y: 0, scale: 100, opacity: 100, rotation: 0, speed: 100 }
  const right = keys.findIndex((k) => k.at >= at)
  if (right < 0) return { ...keys[keys.length - 1], at }
  const b = keys[right]
  if (right === 0 || b.at === at) return { ...b, at }
  const a = keys[right - 1]
  const t = (at - a.at) / (b.at - a.at)
  const value = { ...a, at }
  for (const { key } of motionFields) value[key] = Math.round(a[key] + (b[key] - a[key]) * t)
  return value
}

// Only an explicit edit of an existing key may replace it. A move never overwrites a neighbour.
export function putMotion(clip: Clip, value: Motion, from?: number) {
  const keys = clip.motion ?? []
  if (!within(value.at, 0, clip.end - clip.start - 1)) return null
  if (!motionFields.every(({ key, min, max }) => within(value[key], min, max))) return null
  if (from === undefined ? keys.length >= maxKeys : !keys.some((k) => k.at === from)) return null
  if (keys.some((k) => k.at !== from && k.at === value.at)) return null
  return [...keys.filter((k) => k.at !== from), value].sort((a, b) => a.at - b.at)
}

export function keyframeShortcut(e: KeyboardEvent, at: number, length: number) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.isComposing) return
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const by = e.key === 'ArrowLeft' ? -1 : 1
    return { to: advance(at, length, by, !e.altKey && e.shiftKey), move: e.altKey }
  }
  if (e.altKey || e.repeat) return
  if (e.key === 'Home' || e.key === 'End') return { to: e.key === 'Home' ? 0 : length - 1, move: false }
  if (e.code === 'KeyK' || e.key === 'k') return 'add'
  if (e.key === 'Delete' || e.key === 'Backspace') return 'remove'
}

const pairedFade = { fadeIn: 'fadeOut', fadeOut: 'fadeIn', audioIn: 'audioOut', audioOut: 'audioIn' } as const
export function fadeLimit(clip: Clip, field: keyof typeof pairedFade) {
  return Math.max(0, clip.end - clip.start - (clip[pairedFade[field]] ?? 0))
}

export const overlayEnd = (v: Overlay) => v.at + v.end - v.start

export function newOverlay(source: Source, at: number, frames: number, layers: Overlay[]): Overlay {
  const until = layers.reduce((end, v) => (v.at > at ? Math.min(end, v.at) : end), frames)
  return {
    take: source.id,
    at,
    start: source.first,
    end: Math.min(source.frames, source.first + until - at),
    x: 0,
    y: 0,
    scale: 50,
    opacity: 100,
  }
}

// Return the entire change for one undo step, or the reason the draft cannot be applied.
export function planOverlay(assembly: Assembly, source: Source | undefined, value: Overlay, index = -1) {
  const layers = assembly.overlays ?? []
  if (!source || source.id !== value.take || !playable(source)) return '사용 범위를 확인한 원본을 선택하세요.'
  if (index !== -1 && !layers[index]) return '수정할 겹침 영상을 다시 선택하세요.'
  if (index === -1 && layers.length >= maxOverlays) return '겹침 영상은 최대 32개입니다.'
  if (
    !within(value.start, source.first, source.frames - 1) ||
    !within(value.end, value.start + 1, source.frames)
  )
    return '원본의 사용 가능 구간 안에서 시작과 끝을 확인하세요.'
  const frames = assembly.clips.reduce((total, c) => total + c.end - c.start, 0)
  if (!within(value.at, 0, frames - 1) || overlayEnd(value) > frames)
    return '전체 영상의 끝을 넘습니다. 출력 시작을 앞당기거나 원본 구간을 줄이세요.'
  if (!placement.every(({ key, min, max }) => within(value[key], min, max)))
    return '겹침 영상의 위치, 배율과 불투명도를 확인하세요.'
  const other = layers.filter((_, i) => i !== index)
  if (other.some((v) => v.at < overlayEnd(value) && value.at < overlayEnd(v)))
    return '다른 겹침 영상과 시간이 겹칩니다. 한 번에 하나만 배치할 수 있습니다.'
  return {
    overlays: [...other, value].sort((a, b) => a.at - b.at),
    size: draftOnly(source.model) ? (480 as const) : assembly.size,
  }
}

export async function loadWaveform(query: Query, clip: Pick<Clip, 'take' | 'start' | 'end'>) {
  const { peaks, silent } = await runTimeline<{ peaks: number[]; silent: boolean }>(query, 'waveform', {
    id: clip.take,
    start: clip.start,
    end: clip.end,
  })
  if (silent === true) return []
  if (
    silent !== false ||
    !Array.isArray(peaks) ||
    !peaks.length ||
    !peaks.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
  )
    throw Error('원본 파형을 지원하지 않습니다.')
  return peaks
}
