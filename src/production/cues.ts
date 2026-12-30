import { FPS } from './production.ts'
import { languages, spans, type Clip, type Cue, type Span } from './timeline.ts'

export const cueLanguages = ['ko', 'en', 'ja'] as const
export const cueLabel = (lang: Cue['lang']) => languages[cueLanguages.indexOf(lang)]
export const cueLength = (text: string) => Array.from(text).length
export const containsFrame = (cue: Cue, frame: number) => cue.start <= frame && frame < cue.end
export function selectedCue(cues: Cue[], frame: number, index: number) {
  return index >= 0
    ? index
    : Math.max(
        0,
        cues.findIndex((cue) => containsFrame(cue, frame))
      )
}

// Legacy captions cover the entire trimmed clip on the output clock.
export function cutCues(clips: Clip[]): Cue[] {
  const cues: Cue[] = []
  for (const { clip, start, end } of spans(clips).entries) {
    clip.captions.forEach((text, i) => {
      if (text.trim()) cues.push({ lang: cueLanguages[i], start, end, text })
    })
  }
  return cues
}

export function newCue(cues: Cue[], lang: Cue['lang'], start: number, frames: number): Cue {
  let end = Math.min(start + FPS, frames)
  for (const next of cues) {
    if (next.lang === lang && next.start > start) end = Math.min(end, next.start)
  }
  return { lang, start, end, text: '' }
}

export function moveCue(cue: Cue, start: number): Cue {
  return { ...cue, start, end: start + (cue.end - cue.start) }
}

// Keep the same character and range checks as the timeline writer, including the line break.
export function cueProblem(cues: Cue[], cue: Cue, frames: number, index = -1): string {
  const { start, end, lang, text } = cue
  if (!cueLanguages.includes(lang)) return '자막 언어를 선택하세요.'
  if (index < 0 && cues.length >= 4096) return '한 편에 자막은 4,096개까지 추가할 수 있습니다.'
  if (![start, end].every(Number.isInteger)) return '시작과 끝을 정수 프레임으로 입력하세요.'
  if (start >= end) return '끝 프레임은 시작 프레임보다 커야 합니다.'
  if (start < 0 || end > frames) return `영상 범위(0~${frames}f)를 벗어났습니다.`
  const conflict = cues.find(
    (other, i) => i !== index && other.lang === lang && other.start < end && start < other.end
  )
  if (conflict) return `${cueLabel(lang)} 자막 ${conflict.start}~${conflict.end - 1}f와 겹칩니다.`
  if (!text.trim()) return '자막 문구를 입력하세요.'
  if (cueLength(text) > 160) return '줄바꿈을 포함해 160자까지 입력하세요.'
  const lines = text.split('\n')
  if (lines.length > 2) return '자막은 두 줄까지 입력하세요.'
  if (lines.some((line) => !line.trim())) return '빈 줄을 지워 주세요.'
  if (text.includes('-->') || lines.some((line) => /\p{Cc}/u.test(line)))
    return '시간 표시 기호(-->)와 제어 문자는 사용할 수 없습니다.'
  return ''
}

// Ignore spacing and punctuation. Count composed syllables even for decomposed macOS input.
function readingFrames(text: string) {
  let units = 0
  for (const c of text.normalize('NFC')) {
    if (/[\p{L}\p{N}]/u.test(c)) units += /[\p{Script=Latin}\d]/u.test(c) ? 4 : 15
  }
  // 4 CJK characters or 15 Latin letters per second. Round only once, at the frame boundary.
  return Math.ceil((units * FPS) / 60)
}

export function readingTime(cue: Cue) {
  const minimum = readingFrames(cue.text)
  const duration = cue.end - cue.start
  const missingMs = Math.round((Math.max(0, minimum - duration) * 1000) / FPS)
  return { minimum, duration, missingMs }
}

export const corrections = ['늘리기', '줄 나누기', '문구 단축'] as const
export type Correction = (typeof corrections)[number]

// Suggestions are previews. The editor validates the chosen result again before committing it.
export function suggestCue(cue: Cue, action: Correction): Cue | null {
  const { minimum, duration } = readingTime(cue)
  if (action === '늘리기') {
    return minimum > duration ? { ...cue, end: cue.start + minimum } : null
  }
  const text = cue.text.trim()
  const chars = Array.from(new Intl.Segmenter(cue.lang).segment(text), (part) => part.segment)
  if (chars.length < 2) return null
  if (action === '줄 나누기') {
    if (text.includes('\n')) return null
    const middle = Math.ceil(chars.length / 2)
    const spaces = chars.flatMap((ch, i) => (ch.trim() ? [] : [i]))
    const at = spaces.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0] ?? middle
    const first = chars.slice(0, at).join('').trimEnd()
    const last = chars.slice(at).join('').trimStart()
    return { ...cue, text: first + '\n' + last }
  }
  // Prefer a complete word. The proposed wording can be edited before it replaces the original.
  let shortened = ''
  let word = ''
  for (let i = 0; i < chars.length - 1; i++) {
    const next = shortened + chars[i]
    if (readingFrames(next) > duration && shortened) break
    shortened = next
    if (!chars[i + 1].trim()) word = shortened
  }
  const result = (cue.lang === 'en' && word ? word : shortened).trimEnd()
  return result ? { ...cue, text: result } : null
}

type Focus = {
  index: number
  draft?: Cue
  adding?: boolean
  preview?: { action: Correction; cue: Cue }
}

// Tracks and the inspector are separate React branches. Keep selection and previews
// local to this revision, outside saved data. Opening the inspector never creates cues.
const selections = new WeakMap<Cue[], ReturnType<typeof createSelection>>()
export function cueSelection(cues: Cue[]) {
  let selection = selections.get(cues)
  if (!selection) {
    selection = createSelection()
    selections.set(cues, selection)
  }
  return selection
}

function createSelection() {
  let focus: Focus = { index: -1 }
  const listeners = new Set<() => void>()
  function set(next: Focus) {
    focus = next
    listeners.forEach((notify) => notify())
  }
  return {
    current: () => focus,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    select: (index: number) => set({ index }),
    begin: (index: number, draft: Cue) => set({ index, adding: true, draft }),
    edit: (index: number, draft: Cue) => set({ index, adding: focus.adding, draft }),
    preview: (index: number, action: Correction, cue: Cue) =>
      set({ ...focus, index, preview: { action, cue } }),
    cancel: () => set(focus.preview ? { ...focus, preview: undefined } : { index: focus.index }),
  }
}

// Commit only a validated replacement, insertion (-1) or deletion (null).
// Retain the index of the edited cue even when it moves past another language.
export function reviseCues(cues: Cue[], frames: number, index: number, cue: Cue | null): Cue[] {
  if ((index !== -1 || !cue) && !cues[index]) throw Error('자막을 다시 선택하세요.')
  if (cue) {
    const problem = cueProblem(cues, cue, frames, index)
    if (problem) throw Error(problem)
  }
  const next = cues.slice()
  if (index === -1) index = cues.length
  if (cue) next[index] = cue
  else next.splice(index, 1)
  cueSelection(next).select(Math.min(index, next.length - 1))
  return next
}

// Distribute the filmstrip budget across the visible part of the output clock.
export function thumbnailCounts(entries: Span[], from: number, to: number) {
  const counts = new Map<number, number>()
  if (to <= from) return counts
  const visible = entries.filter((e) => e.start < to && e.end > from)
  const slots = Math.min(16, visible.length)
  for (let n = 0; n < slots; n++) {
    // Keep both ends visible even when a dense stretch has more clips than slots.
    const at = slots === visible.length ? n : Math.round((n * (visible.length - 1)) / (slots - 1))
    const { index, length } = visible[at]
    const ideal = Math.max(1, Math.floor((8 * length) / (to - from)))
    counts.set(index, Math.min(length, 9, ideal, Math.max(1, Math.floor(16 / visible.length))))
  }
  return counts
}

// Remove superseded work before starting it. The monitor gets its own queue.
export function thumbnailQueue(limit = 2) {
  const pending = new Set<() => Promise<void>>()
  let running = 0
  function pump() {
    const job = pending.values().next().value
    if (!job || running >= limit) return
    pending.delete(job)
    running++
    void job().finally(() => {
      running--
      pump()
    })
  }
  return (job: () => Promise<void>) => {
    pending.add(job)
    pump()
    return () => pending.delete(job)
  }
}

type Thumbnail = (image: string, error: string) => void
const enqueueThumbnail = thumbnailQueue()

// Share only requests currently in flight for this mounted timeline. Once
// the last subscriber leaves, the next view must ask the backend again.
export function filmstripRequests(load: (id: string, index: number) => Promise<string>) {
  type Request = { listeners: Set<Thumbnail>; cancel?: () => void }
  const pending = new Map<string, Request>()
  return (id: string, index: number, receive: Thumbnail) => {
    const key = id + '/' + index
    const current = pending.get(key)
    const request: Request = current ?? { listeners: new Set() }
    request.listeners.add(receive)
    if (!current) {
      pending.set(key, request)
      request.cancel = enqueueThumbnail(async () => {
        try {
          const image = await load(id, index)
          request.listeners.forEach((notify) => notify(image, ''))
        } catch (error) {
          request.listeners.forEach((notify) => notify('', String(error)))
        } finally {
          if (pending.get(key) === request) pending.delete(key)
        }
      })
    }
    return () => {
      request.listeners.delete(receive)
      if (!request.listeners.size && pending.get(key) === request) {
        request.cancel?.()
        pending.delete(key)
      }
    }
  }
}
