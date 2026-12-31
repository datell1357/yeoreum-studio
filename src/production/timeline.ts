import type { Aspect } from './scene-types.ts'
import type { Query } from './session.ts'

export type Speech = { script: string; reading: string }
export type Source = {
  camera?: boolean
  received?: boolean
  id: string
  scene: string
  label: string
  code: string
  model: string
  version: number
  first: number
  frames: number
  width: number
  height: number
  proof: string
  speech?: Speech | null
}
export type MissingFootage = Pick<Source, 'id' | 'first' | 'frames' | 'proof'> & {
  name: string
  hash: string
  linkRev: number
}
export type Catalog = {
  list: Source[]
  invalid: number
  missing: MissingFootage[]
  voice: { installed: boolean; model: string | null }
}
export type Sound = { rel: string; hash: string }
export type Patch = { start: number; end: number; word: string; reading: string; sound: Sound | null }
export type Cue = { lang: 'ko' | 'en' | 'ja'; start: number; end: number; text: string }
export type Motion = {
  at: number
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
  speed: number
}
export type Overlay = Omit<Motion, 'speed' | 'rotation'> & { take: string; start: number; end: number }
export type Clip = {
  motion?: Motion[]
  fadeIn?: number
  fadeOut?: number
  audioIn?: number
  audioOut?: number
  take: string
  start: number
  end: number
  script: string
  captions: [string, string, string]
  volume: number
  sound: Sound | null
  level: number
  patches: Patch[]
}
export type Assembly = {
  aspect: Aspect
  size: 480 | 720 | 1080
  burn: boolean
  clips: Clip[]
  cues?: Cue[]
  overlays?: Overlay[]
}
export type Receipt = {
  file: string
  hash: string
  time: number
  rev: number
  frames: number
  count: number
  captions: string[]
  notes: string[]
  manifest: { hash: string; count: number }
  maxSilence: number
}
export type Movie = Receipt & {
  width: number
  height: number
  videoSec: number
  audioSec: number
  origin?: { id: number; rev: number; hash: string }
  retained?: { mode: 'master' | 'video'; source: string; sha256: string; archive: string }
}
export type RetainMode = NonNullable<Movie['retained']>['mode'] | 'render'
export type Comparison = Receipt & {
  script: string
  transcript: string
  matched: boolean
  expected: string
  heard: string
  start: number
  characters: number
  recognized: number
}
export function portableSize(bytes: number) {
  if (bytes < 1_000) return bytes.toLocaleString('ko-KR') + ' B'
  const mb = bytes >= 1_000_000
  return (bytes / (mb ? 1_000_000 : 1_000)).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) +
    (mb ? ' MB' : ' KB')
}

export type Delivery = {
  preview?: Movie
  final?: Movie
  verify?: Comparison
  exchange?: Receipt & { handoff?: { screen: { id: number } | null } }
  portable?: Receipt & {
    bundle: {
      version: 1
      final: { id: number; rev: number; hash: string }
      languages: Cue['lang'][]
      bytes: number
    }
  }
  evidence?: Receipt
  listen?: { movie: string; time: number }
}
export const actions = {
  preview: '가편집',
  final: '최종 영상',
  exchange: '외부 편집본',
  portable: '발행본.otioz',
  verify: '대본 대조',
  evidence: '소명자료',
}
export type Product = keyof typeof actions
export const languages = ['한국어', '영어', '일본어'] as const
export const runTimeline = <T>(query: Query, kind: string, params: object = {}) =>
  query<T>({ op: 'timeline', request: { kind, ...params } })

export function retainPlan(edit: Assembly, sources: Source[]): { mode: RetainMode; reason: string } | undefined {
  const { clips, overlays, size, aspect } = edit
  if (!clips.length) return
  const used = new Set(clips.map((c) => c.take))
  for (const layer of overlays ?? []) used.add(layer.take)
  const source = sources.find((s) => s.camera && s.received && used.has(s.id))
  if (!source) return

  const render = (reason: string) => ({ mode: 'render' as const, reason })
  if (edit.burn) return render('자막 입히기가 켜져 있습니다.')
  if (overlays?.length) return render('겹침 영상이 있습니다.')
  if (used.size > 1) return render('인계 영상 외에 다른 원본도 사용합니다.')
  if (source.first !== 0) return render('인계 영상의 일부 구간만 확인했습니다.')

  // 최종 출력은 긴 변을 가장 가까운 짝수 픽셀로 맞춘다.
  const long = Math.round((size * 8) / 9) * 2
  const width = aspect === '16:9' ? long : size
  const height = aspect === '9:16' ? long : size
  if (source.width !== width || source.height !== height)
    return render('출력 크기나 화면비가 인계 영상과 다릅니다.')

  let end = 0
  let audio = ''
  for (const [i, c] of clips.entries()) {
    if (c.start !== end || !Number.isInteger(c.end) || c.end <= c.start)
      return render(`${i + 1}번 컷이 원본 순서대로 이어지지 않습니다.`)
    if (c.motion?.length) return render(`${i + 1}번 컷에 화면 키프레임이 있습니다.`)
    if (c.fadeIn || c.fadeOut) return render(`${i + 1}번 컷에 화면 페이드가 있습니다.`)
    if (!audio) {
      const cut = `${i + 1}번 컷`
      if (c.volume !== 100) audio = cut + '의 원음 크기를 바꿨습니다.'
      else if (c.sound) audio = cut + '에 소리를 추가했습니다.'
      else if (c.patches.length) audio = cut + '의 음성을 일부 교체했습니다.'
      else if (c.audioIn || c.audioOut) audio = cut + '에 음향 페이드가 있습니다.'
    }
    end = c.end
  }
  if (end !== source.frames) return render('마지막 컷의 끝이 인계 영상과 다릅니다.')

  if (audio) return { mode: 'video', reason: audio }
  return { mode: 'master', reason: '전체 구간을 순서대로 쓰고 원음도 유지합니다.' }
}

export function retainResult(final: Movie | undefined, hasReceived: boolean): RetainMode | undefined {
  if (!final || final.origin) return
  return final.retained?.mode ?? (hasReceived ? 'render' : undefined)
}

export const emptyAssembly = (aspect: Aspect): Assembly => ({ aspect, size: 480, burn: true, clips: [] })
export const playable = (source: Source) => source.frames > source.first
export function makeClip(s: Source): Clip {
  if (!playable(s)) throw Error('첫 12프레임 뒤에 남는 영상이 없습니다.')
  const script = s.speech?.script || ''
  return {
    take: s.id,
    start: s.first,
    end: s.frames,
    script,
    captions: [script.length <= 160 ? script : '', '', ''],
    volume: 100,
    sound: null,
    level: 100,
    patches: [],
  }
}
// Sources are ordered by block, scene, then most recent lock. Never cut the same reference twice.
export function assemble(list: Source[]) {
  const seen = new Set<string>()
  return list
    .filter((s) => {
      if (s.camera || seen.has(s.scene) || !playable(s)) return false
      seen.add(s.scene)
      return true
    })
    .map(makeClip)
}
export function spans(clips: Clip[]) {
  let offset = 0
  const entries = clips.map((clip, index) => {
    const length = clip.end - clip.start
    const start = offset
    offset += length
    return { clip, index, start, length, end: offset }
  })
  return { entries, frames: offset }
}
export type Span = ReturnType<typeof spans>['entries'][number]
export function point(entries: Span[], frame: number) {
  const pos = Math.max(0, Math.min(frame, (entries.at(-1)?.end ?? 1) - 1))
  const hit = entries.find((e) => e.end > pos)
  return hit && { ...hit, frame: pos, source: hit.clip.start + pos - hit.start }
}
// Trimming either end keeps the same source frame selected whenever it survives.
export function anchoredFrame(hit: ReturnType<typeof point>, entries: Span[]) {
  if (!hit) return 0
  const entry = entries[hit.index]
  if (!entry || entry.clip.take !== hit.clip.take)
    return Math.max(0, Math.min(hit.frame, (entries.at(-1)?.end ?? 1) - 1))
  return entry.start + Math.max(0, Math.min(entry.length - 1, hit.source - entry.clip.start))
}
export const draftOnly = (model: string) =>
  /seedance|[시씨]드?댄스/i.test(model.normalize('NFC').replace(/[ ._-]/g, ''))
export function trimRange(clip: Clip, s: Source) {
  return {
    min: s.first,
    max: s.frames,
    latestStart: clip.patches[0]?.start ?? clip.end - 1,
    earliestEnd: clip.patches.at(-1)?.end ?? clip.start + 1,
  }
}
export function checkPatch(clip: Clip, part: Patch) {
  if (!part.word.trim() || !clip.script.includes(part.word)) return '대본에서 바꿀 말을 고르세요.'
  if (
    part.start < clip.start ||
    part.end > clip.end ||
    part.start >= part.end ||
    ![part.start, part.end].every(Number.isInteger)
  )
    return '교체 구간의 시작과 끝을 확인하세요.'
  if (clip.patches.some((p) => p.start < part.end && p.end > part.start)) return '이미 바꾼 구간과 겹칩니다.'
  if (
    !part.sound &&
    (!/[\p{Letter}\p{Number}]/u.test(part.reading) ||
      /[^\p{Letter}\p{Number} .,?!·…'’“”]/u.test(part.reading))
  )
    return '읽을 말을 입력하거나 녹음 파일을 연결하세요.'
  if (clip.patches.length >= 16) return '한 클립에 최대 16개 구간을 바꿀 수 있습니다.'
  return ''
}
export function readingOf(line: string) {
  // Only suggest common sound changes. A person decides what goes into a prompt or a voice.
  const samples: Record<string, string> = {
    국물: '궁물',
    같이: '가치',
    좋다: '조타',
    꽃이: '꼬치',
    읽는: '잉는',
    좋습니다: '조씀니다',
    합니까: '함니까',
    감사합니다: '감사함니다',
    합니다: '함니다',
    입니다: '임니다',
    먹는: '멍는',
    학교: '학꾜',
    신라: '실라',
    설날: '설랄',
    놓고: '노코',
    닫는: '단는',
    끝이: '끄치',
    밥만: '밤만',
    맞는: '만는',
    법률: '범뉼',
    있는: '인는',
  }
  return line.normalize('NFC').replace(new RegExp(Object.keys(samples).join('|'), 'gu'), (v) => samples[v])
}

export function editProblem(edit: Assembly) {
  const { frames } = spans(edit.clips)
  if (edit.clips.length > 512 || frames > 86400) return '타임라인은 512컷, 60분까지 편집할 수 있습니다.'
  if (edit.cues?.some((c) => c.end > frames))
    return '영상보다 뒤에 남는 자막이 있습니다. 자막 구간을 먼저 조정하세요.'
  if (edit.overlays?.some((c) => c.at + c.end - c.start > frames)) return '겹침 영상의 끝을 먼저 줄여 주세요.'
  for (const clip of edit.clips) {
    const length = clip.end - clip.start
    if (length <= 0 || clip.patches.some((p) => p.start < clip.start || p.end > clip.end))
      return '트림과 음성 교체 구간을 확인하세요.'
    if (clip.motion?.some((m) => m.at >= length)) return '컷 범위 밖에 남는 키프레임을 먼저 옮겨 주세요.'
    if (
      (clip.fadeIn ?? 0) + (clip.fadeOut ?? 0) > length ||
      (clip.audioIn ?? 0) + (clip.audioOut ?? 0) > length
    )
      return '영상과 소리의 페이드 길이를 먼저 줄여 주세요.'
  }
  return ''
}

// A split leaves absolute captions and overlay positions untouched. Source intervals stay half-open.
export function splitAt(edit: Assembly, frame: number) {
  const hit = point(spans(edit.clips).entries, frame)
  if (!hit || hit.frame !== frame || frame === hit.start || !Number.isInteger(frame))
    throw Error('컷 경계 안으로 재생 위치를 옮기세요.')
  if (edit.clips.length >= 512) throw Error('한 편에 최대 512컷을 사용할 수 있습니다.')
  const { clip, source } = hit
  if (clip.sound || clip.motion?.length)
    throw Error('소리를 추가하거나 키프레임을 지정하기 전에 컷을 나누세요.')
  if (
    clip.patches.some((p) => p.start < source && p.end > source) ||
    (clip.patches.some((p) => p.start < source) && clip.patches.some((p) => p.start >= source))
  )
    throw Error('교체한 발음이 한쪽에 남도록 위치를 옮기세요.')
  if (
    Math.max(clip.fadeIn ?? 0, clip.audioIn ?? 0) > source - clip.start ||
    Math.max(clip.fadeOut ?? 0, clip.audioOut ?? 0) > clip.end - source
  )
    throw Error('페이드 구간 밖에서 나누세요.')
  const right = structuredClone(clip)
  right.start = source
  clip.end = source
  delete clip.fadeOut
  delete clip.audioOut
  delete right.fadeIn
  delete right.audioIn
  if (clip.patches.some((p) => p.start >= source)) {
    clip.patches = []
    clip.script = ''
  } else {
    right.patches = []
    right.script = ''
  }
  edit.clips.splice(hit.index + 1, 0, right)
}
