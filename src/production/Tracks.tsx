import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { Captions, Film, Layers3, Mic, Volume2, ZoomIn, ZoomOut } from 'lucide-react'
import { IconButton } from '../ui'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { pad, secs, stamp } from './production'
import { editProblem, runTimeline, type Cue, type Source, type Span } from './timeline'
import {
  containsFrame,
  cueLabel,
  cueLanguages,
  cueProblem,
  cueSelection,
  filmstripRequests,
  moveCue,
  reviseCues,
  selectedCue,
  thumbnailCounts,
  thumbnailQueue,
} from './cues'
import { basename } from '../model'
import './cues.css'

const enqueueMonitor = thumbnailQueue(1)

// WebKit may suspend its video layer when the view is covered. Resolve only a still
// from the current render receipt, using its exact timebase, never a file supplied by the webview.
export function RenderedStill({
  name,
  hash,
  index,
  board = false,
}: {
  name: 'preview' | 'final'
  hash: string
  index: number
  board?: boolean
}) {
  const { query, delivery } = useSession()
  const request = useMemo(
    () => () => runTimeline<string>(query, 'still', { key: name, hash, index, small: board }),
    [query, delivery[name], name, hash, index, board]
  )
  const [result, set] = useState<{ request: typeof request; image: string }>()
  const image = result?.request === request ? result.image : ''
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    let live = true
    const prepare = async () => {
      try {
        const value = await request()
        if (live) set({ request, image: value })
      } catch {
        if (live) set({ request, image: 'failed' })
      }
    }
    if (!board) {
      const cancel = enqueueMonitor(prepare)
      return () => {
        live = false
        cancel()
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (live && entry.isIntersecting) {
        observer.disconnect()
        void prepare()
      }
    })
    if (ref.current) observer.observe(ref.current)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [request, board])
  if (board && (!image || image === 'failed'))
    return (
      <span className="thumb" ref={ref}>
        {image ? '영상 확인 필요' : '불러오는 중'}
      </span>
    )
  const picture = image && image !== 'failed' ? (
    <img
      className={board ? undefined : 'paused-frame'}
      data-frame={index}
      alt={board ? (name === 'preview' ? '가편집 영상' : '회차 최종 영상') : '렌더 영상 정지 프레임'}
      src={image}
      draggable={false}
    />
  ) : null
  if (board) return picture
  // Cover the native video during both the seek and JPEG decode. A late
  // response or a failed check must never expose the preceding video frame.
  return (
    <span
      className="big-picture"
      style={{ position: 'absolute', inset: 0, background: '#000', pointerEvents: 'none' }}
      aria-busy={!image}
    >
      {image === 'failed' ? <span role="alert">정지 화면을 확인할 수 없습니다.</span> : picture}
    </span>
  )
}

export const Picture = memo(function Picture({
  id,
  index,
  strip,
}: {
  id: string
  index: number
  strip?: ReturnType<typeof filmstripRequests>
}) {
  const { query } = useSession()
  const small = !!strip
  const request = useMemo(() => ({ query, id, index, strip }), [query, id, index, strip])
  const [result, show] = useState<{ request: typeof request; image: string; error: string }>()
  const { image, error } = result?.request === request ? result : { image: '', error: '' }
  useEffect(() => {
    const { query, id, index, strip } = request
    if (strip) return strip(id, index, (image, error) => show({ request, image, error }))
    let live = true
    const cancel = enqueueMonitor(async () => {
      try {
        const image = await runTimeline<string>(query, 'frame', { id, index, strip: false })
        if (live) show({ request, image, error: '' })
      } catch (e) {
        if (live) show({ request, image: '', error: String(e) })
      }
    })
    return () => {
      live = false
      cancel()
    }
  }, [request])
  return (
    <span className={small ? 'small-picture' : 'big-picture'} title={error}>
      {error ? (
        <span role="alert">{small ? '확인' : error}</span>
      ) : (
        image && (
          <img data-frame={index} alt={small ? '' : '확정 영상 원본 프레임'} draggable={false} src={image} />
        )
      )}
    </span>
  )
})

type Props = {
  entries: Span[]
  sources: Map<string, Source>
  frames: number
  frame: number
  index: number
  seek: (n: number) => void
  move: (from: number, to: number) => void
  panel: (id: '편집' | '대사' | '자막' | '효과') => void
}
const lanes = [
  ['겹침 영상', Layers3, '효과'],
  ['영상', Film, '편집'],
  ['원음', Volume2, '대사'],
  ['추가 음향', Mic, '편집'],
  ['KO', Captions, '자막'],
  ['EN', Captions, '자막'],
  ['JA', Captions, '자막'],
] as const

function CueLanes({
  cues,
  frames,
  frame,
  seek,
  panel,
}: Pick<Props, 'frames' | 'frame' | 'seek' | 'panel'> & { cues: Cue[] }) {
  const { edit, busy, latest } = useSession()
  const { notice } = useStudio()
  const selection = cueSelection(cues)
  const focus = useSyncExternalStore(selection.subscribe, selection.current, selection.current)
  const selected = selectedCue(cues, frame, focus.index)
  const pending = !!(focus.draft || focus.preview)
  const drag = useRef<{ id: number; origin: number; width: number; cue: Cue } | null>(null)
  const [ghost, preview] = useState<{ index: number; cue: Cue } | null>(null)
  const rows = useMemo(() => {
    const ordered = cues.map((cue, i) => ({ cue, i })).sort((a, b) => a.cue.start - b.cue.start)
    return cueLanguages.map((lang) => ordered.filter(({ cue }) => cue.lang === lang))
  }, [cues])

  function pick(i: number) {
    panel('자막')
    if (pending) {
      notice('수정 중인 자막을 적용하거나 취소하세요.', true)
      return false
    }
    selection.select(i)
    return true
  }
  function relocate(i: number, cue: Cue, keyboard = false) {
    const timeline = latest.current.timeline
    if (busy || timeline?.cues !== cues || !pick(i)) return
    const problem = cueProblem(cues, cue, frames, i)
    if (problem) return notice(problem, true)
    if (cues[i].start === cue.start) return
    const next = reviseCues(cues, frames, i, cue)
    const warning = editProblem({ ...timeline, cues: next })
    if (warning) return notice(warning, true)
    seek(frame)
    edit(
      (_, p) => {
        if (p.timeline) p.timeline.cues = next
      },
      keyboard ? 'cue/move/' + i : ''
    )
  }
  function cancel() {
    drag.current = null
    preview(null)
  }
  function position(e: PointerEvent<HTMLButtonElement>, cue: Cue) {
    const start = drag.current
    if (!start || start.id !== e.pointerId || start.cue !== cue) return
    return moveCue(cue, cue.start + Math.round(((e.clientX - start.origin) * frames) / start.width))
  }
  return rows.map((row, n) => (
    <div key={n} className="cue-lane" data-lang={cueLanguages[n]} style={{ gridRow: 4 + n }}>
      {row.map(({ cue, i }) => {
        const moving = ghost?.index === i
        const placed = moving ? ghost.cue : cue
        const label = `${cueLabel(cue.lang)} 자막 ${placed.start}~${placed.end - 1}f · ${cue.text}`
        return (
          <button
            key={i}
            className="caption-track cue-track"
            aria-label={label}
            title={label + ' · 두 번 클릭해 시작으로 이동 · 드래그 또는 ⌥←·→로 자막 이동'}
            aria-pressed={i === selected && !focus.adding}
            aria-keyshortcuts="Enter Alt+ArrowLeft Alt+ArrowRight"
            data-cue={i}
            data-start={cue.start}
            data-end={cue.end}
            data-active={containsFrame(cue, frame)}
            data-moving={moving}
            data-invalid={moving ? !!cueProblem(cues, placed, frames, i) : cue.end > frames}
            style={{
              left: (placed.start / frames) * 100 + '%',
              width: ((placed.end - placed.start) / frames) * 100 + '%',
            }}
            onClick={() => pick(i)}
            onDoubleClick={() => seek(cue.start)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape' && drag.current) {
                e.preventDefault()
                cancel()
              }
              if (e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                e.preventDefault()
                relocate(i, moveCue(cue, cue.start + (e.key === 'ArrowLeft' ? -1 : 1)), true)
              }
            }}
            onPointerDown={(e) => {
              if (busy || pending || e.button !== 0 || !e.isPrimary) return
              const el = e.currentTarget
              el.focus({ preventScroll: true })
              el.setPointerCapture(e.pointerId)
              drag.current = {
                id: e.pointerId,
                origin: e.clientX,
                width: el.parentElement!.getBoundingClientRect().width,
                cue,
              }
            }}
            onPointerMove={(e) => {
              const next = position(e, cue)
              if (next) preview({ index: i, cue: next })
            }}
            onPointerUp={(e) => {
              const next = position(e, cue)
              cancel()
              if (next && next.start !== cue.start) relocate(i, next)
            }}
            onPointerCancel={cancel}
            onLostPointerCapture={cancel}
          >
            <span className="truncate">
              {moving ? placed.start + 'f · ' : ''}
              {cue.text}
            </span>
          </button>
        )
      })}
    </div>
  ))
}

export function Tracks({ entries, sources, frames, frame, index, seek, move, panel }: Props) {
  const { body, query } = useSession()
  const { cues, overlays } = body.timeline ?? {}
  const strip = useMemo(
    () => filmstripRequests((id, index) => runTimeline<string>(query, 'frame', { id, index, strip: true })),
    [query, sources]
  )
  const content = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null)
  const [zoom, scale] = useState(1),
    [over, highlight] = useState(-1)
  const drag = useRef(-1)
  const [thumbs, setThumbs] = useState(new Map<number, number>())
  const [narrowBelow, setNarrowBelow] = useState(0)
  const [ticks, setTicks] = useState<number[]>([])
  useLayoutEffect(() => {
    const el = viewport.current,
      inner = content.current
    if (!el || !inner) return
    const x = (frame / frames) * inner.clientWidth
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 2) el.scrollLeft = x - el.clientWidth * 0.33
  }, [frame, frames, zoom])
  useLayoutEffect(() => {
    const el = viewport.current,
      inner = content.current
    if (!el || !inner) return
    let timer = 0
    function measure() {
      if (!el || !inner || !inner.clientWidth) return
      const ratio = frames / inner.clientWidth
      // One measurement for the strip, including 2px of column padding.
      setNarrowBelow(44 * ratio)
      const start = el.scrollLeft * ratio
      const span = el.clientWidth * ratio
      setThumbs(thumbnailCounts(entries, start, start + span))
      // Measure ticks on the actual track, keeping one screen of marks on each side.
      const step =
        [1, 2, 3, 6, 12, 24, 48, 72, 120, 240, 480, 720, 1440, 2880, 7200, 14400].find(
          (n) => n >= 84 * ratio
        ) ?? 14400
      const marks: number[] = []
      const first = Math.max(0, Math.floor((start - span) / step)) * step
      const last = Math.min(start + 2 * span, frames - 64 * ratio)
      for (let n = first; n <= last; n += step) marks.push(n)
      setTicks(marks)
    }
    function schedule() {
      clearTimeout(timer)
      timer = window.setTimeout(measure, 80)
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(el)
    el.addEventListener('scroll', schedule)
    measure()
    return () => {
      clearTimeout(timer)
      resize.disconnect()
      el.removeEventListener('scroll', schedule)
    }
  }, [entries, frames, zoom])
  function locate(clientX: number) {
    const box = content.current!.getBoundingClientRect()
    seek(Math.max(0, Math.min(frames - 1, Math.floor(((clientX - box.left) * frames) / box.width))))
  }
  function select(e: MouseEvent<HTMLButtonElement>, n: number) {
    if (e.detail === 0) seek(n)
    else locate(e.clientX)
  }
  // Assembly recreates callbacks on every frame. Dispatch to the latest
  // committed edit without invalidating the entire strip during playback.
  const actions = useRef({ move, panel, select })
  useLayoutEffect(() => {
    actions.current = { move, panel, select }
  })
  return (
    <section className="assembly-tracks" aria-label="편집 트랙">
      <div className="track-labels">
        <div className="zoom-tools">
          <IconButton label="트랙 축소" disabled={zoom <= 1} onClick={() => scale((z) => z / 2)}>
            <ZoomOut size={15} />
          </IconButton>
          <IconButton label="트랙 확대" disabled={zoom >= 32} onClick={() => scale((z) => z * 2)}>
            <ZoomIn size={15} />
          </IconButton>
        </div>
        {lanes.map(([label, Icon, tab]) => (
          <button key={label} onClick={() => panel(tab)}>
            <Icon size={13} />
            {label}
          </button>
        ))}
      </div>
      <div className="tracks-window" ref={viewport}>
        <div
          className="tracks-content"
          ref={content}
          style={{ width: zoom * 100 + '%', minWidth: entries.length * 112 * zoom }}
        >
          <div
            className="time-ruler"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              locate(e.clientX)
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) locate(e.clientX)
            }}
          >
            {ticks.map((n) => (
              <span key={n} style={{ left: (100 * n) / frames + '%' }}>
                {stamp(n)}
              </span>
            ))}
          </div>
          <div
            className="overlay-lane"
            onClick={(e) => {
              if (e.target === e.currentTarget) panel('효과')
            }}
          >
            {overlays?.map(({ take, at, start, end, opacity }, i) => {
              const label = `겹침 영상 ${i + 1} · ${sources.get(take)?.label ?? '원본 확인'} · ${at}~${at + end - start - 1}f · ${opacity}%`
              return (
                <button
                  key={i}
                  className="overlay-track"
                  aria-label={label}
                  title={label}
                  data-active={at <= frame && frame < at + end - start}
                  style={{ left: (100 * at) / frames + '%', width: (100 * (end - start)) / frames + '%' }}
                  onClick={(e) => {
                    select(e, at)
                    panel('효과')
                  }}
                >
                  <span className="truncate">
                    {sources.get(take)?.label ?? '원본 확인'} · {opacity}%
                  </span>
                </button>
              )
            })}
          </div>
          <div className="track-rows">
            <div className="track-blocks">
              {entries.map((entry) => (
                <ClipColumn
                  key={entry.index}
                  entry={entry}
                  source={sources.get(entry.clip.take)}
                  frames={frames}
                  narrow={entry.length < narrowBelow}
                  selected={index === entry.index}
                  dropping={over === entry.index}
                  captions={cues === undefined}
                  count={thumbs.get(entry.index) ?? 0}
                  strip={strip}
                  actions={actions}
                  drag={drag}
                  highlight={highlight}
                />
              ))}
            </div>
            {cues !== undefined && <CueLanes {...{ cues, frame, frames, seek, panel }} />}
          </div>
          <div className="track-head" style={{ left: (100 * frame) / frames + '%' }} />
        </div>
      </div>
    </section>
  )
}

// Keep every button mounted for keyboard navigation and drag targets. Only
// selection, drag feedback or changed clip/thumbnail props redraw a column.
const ClipColumn = memo(function ClipColumn({
  entry,
  source: s,
  frames,
  selected,
  narrow,
  dropping,
  captions,
  count,
  strip,
  actions,
  drag,
  highlight,
}: {
  entry: Span
  source: Source | undefined
  frames: number
  selected: boolean
  narrow: boolean
  dropping: boolean
  captions: boolean
  count: number
  strip: ReturnType<typeof filmstripRequests>
  actions: RefObject<
    Pick<Props, 'move' | 'panel'> & {
      select: (e: MouseEvent<HTMLButtonElement>, start: number) => void
    }
  >
  drag: RefObject<number>
  highlight: (i: number) => void
}) {
  const { clip, index: i, start, length } = entry
  return (
    <div
      className="clip-column"
      data-at={i}
      data-narrow={narrow}
      data-selected={selected}
      data-drop={dropping}
      style={{ width: (100 * length) / frames + '%' }}
      onDragOver={(e) => {
        if (drag.current >= 0) {
          e.stopPropagation()
          e.preventDefault()
          highlight(i)
        }
      }}
      onDrop={(e) => {
        if (drag.current >= 0) {
          e.preventDefault()
          e.stopPropagation()
          actions.current.move(drag.current, i)
          drag.current = -1
          highlight(-1)
        }
      }}
    >
      <button
        className="video-track"
        aria-pressed={selected}
        draggable
        aria-label={pad(i + 1) + '번 컷 선택'}
        title={s?.label + ' · ' + secs(length) + '초 · 드래그로 순서 이동'}
        onDragStart={(e) => {
          drag.current = i
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(i))
        }}
        onDragEnd={() => {
          drag.current = -1
          highlight(-1)
        }}
        onClick={(e) => actions.current.select(e, start)}
      >
        <span className="filmstrip">
          {Array.from({ length: count }, (_, j) => (
            <Picture
              key={j}
              strip={strip}
              id={clip.take}
              index={clip.start + Math.floor((j * length) / count)}
            />
          ))}
        </span>
        <span className="clip-name truncate">
          {pad(i + 1)} · {s?.label ?? '원본 확인'} {s?.code}
          {s && !s.camera && s.first > 0 ? ' · −0.5초' : ''}
        </span>
      </button>
      <button
        className="audio-track"
        onClick={(e) => {
          actions.current.select(e, start)
          actions.current.panel('대사')
        }}
        data-empty={!clip.volume && !clip.patches.length}
      >
        <span className="truncate">
          {clip.volume ? clip.volume + '%' : '음소거'}
          {clip.patches.length ? ' · 교체 ' + clip.patches.length : ''}
        </span>
        {clip.patches.map((p) => (
          <i
            key={p.start}
            style={{
              left: (100 * (p.start - clip.start)) / length + '%',
              width: (100 * (p.end - p.start)) / length + '%',
            }}
          />
        ))}
      </button>
      <button
        className="sound-track"
        data-empty={!clip.sound}
        onClick={(e) => {
          actions.current.select(e, start)
          actions.current.panel('편집')
        }}
      >
        <span className="truncate">
          {clip.sound ? basename(clip.sound.rel) + ' · ' + clip.level + '%' : '소리 추가'}
        </span>
      </button>
      {captions &&
        clip.captions.map((line, n) => (
          <button
            className="caption-track"
            key={n}
            data-empty={!line.trim()}
            onClick={(e) => {
              actions.current.select(e, start)
              actions.current.panel('자막')
            }}
          >
            <span className="truncate">{line || '자막 추가'}</span>
          </button>
        ))}
    </div>
  )
})
