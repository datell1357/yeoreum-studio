import {
  lazy,
  Suspense,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  useImperativeHandle,
  useMemo,
  type PointerEvent,
  type Ref,
} from 'react'
import {
  Navigation2,
  Grid3X3,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  MapPin,
  PersonStanding,
  Pin,
  AlertTriangle,
} from 'lucide-react'
import { flushSync } from 'react-dom'
import { Busy, IconButton, Modal } from '../ui'
import { useSession } from './session'
import { useStudio } from '../workbench'
import { SheetImage } from './Sheets'
import { cutAt, stamp, pad, roles, type Scores } from './production'
import { advance, loadPairs, samples, type Proof, type Pair, type Subject } from './frames'
import { readLimit } from './ReviewRange'
import type { Selection } from './ReviewChanges'
import type { Cut } from './scene-types'
import { Segments } from './controls'
const Silhouette = lazy(() => import('./ReviewOverlay'))
export type Controller = { position: () => number; seek: (i: number) => void; pause: () => void }
type Decoded = { index: number; left: HTMLImageElement | null; right: HTMLImageElement; endReceipt?: string }
async function decode(pair: Pair & { endReceipt?: string }) {
  async function ready(src: string, alt: string) {
    const img = new Image()
    img.alt = alt
    img.className = 'compare-source'
    img.dataset.index = String(pair.index)
    img.src = src
    await img.decode()
    return img
  }
  const [left, right] = await Promise.all([
    pair.left ? ready(pair.left, '프리비즈 프레임') : null,
    ready(pair.right, '테이크 프레임'),
  ])
  return { index: pair.index, left, right, endReceipt: pair.endReceipt }
}

function Source({ image }: { image: HTMLImageElement }) {
  const host = useRef<HTMLSpanElement>(null)
  // Reuse both decoded nodes during a single layout commit, before either side can paint.
  useLayoutEffect(() => {
    host.current?.replaceChildren(image)
  }, [image])
  return <span ref={host} />
}

// A prepared pair is the unit of display. Late I/O holds both views on the previous frame.
function usePair(meta: Proof) {
  const { query, revisionOrigin } = useSession()
  const firstFrame = revisionOrigin?.take === meta.id ? Math.min(meta.right - 1, revisionOrigin.source) : 0
  const [pair, show] = useState<Decoded | null>(null)
  const [playing, play] = useState(false),
    [error, fail] = useState('')
  const source = useRef<{
    seek: (frame: number, auto: boolean) => void
    current: number
    target: number
    playing: boolean
  }>({ seek: () => {}, current: 0, target: 0, playing: false })
  useEffect(() => {
    let active = true,
      fetching = false,
      timer = 0,
      nextDue = 0
    const cache = new Map<number, Decoded>()
    const state = source.current
    state.current = state.target = firstFrame
    state.playing = false
    function display() {
      if (!active) return
      const frame = cache.get(state.target)
      if (!frame) return
      state.current = frame.index
      // A suspended WebView can coalesce timer callbacks. Commit each decoded
      // pair before advancing its clock, including the very last pair.
      if (!state.playing) {
        show(frame)
        return
      }
      flushSync(() => show(frame))
      if (state.current === meta.count - 1 || state.current === meta.right - 1) {
        state.playing = false
        play(false)
        return
      }
      nextDue = Math.max(nextDue + 1000 / 24, performance.now() + 16)
      clearTimeout(timer)
      timer = window.setTimeout(
        () => {
          if (!active || !state.playing) return
          state.target = state.current + 1
          display()
          void fill()
        },
        Math.max(1, nextDue - performance.now())
      )
    }
    async function fill() {
      if (fetching || !active) return
      fetching = true
      try {
        while (active) {
          const first = state.target
          const indices: number[] = []
          const limit = Math.min(readLimit(meta, first), first + 24)
          for (let i = first; i < limit && indices.length < 5; i++) if (!cache.has(i)) indices.push(i)
          if (!indices.length || (indices.length < 5 && indices[0] - first >= 16)) break
          const items = await loadPairs(query, meta, indices, false)
          const decoded = await Promise.all(items.map(decode))
          if (!active) return
          for (const item of decoded) cache.set(item.index, item)
          for (const i of cache.keys()) if (i < state.target - 8 || i > state.target + 32) cache.delete(i)
          if (indices.includes(state.target)) display()
        }
      } catch (e) {
        if (active) {
          state.playing = false
          play(false)
          fail(String(e))
        }
      } finally {
        fetching = false
      }
    }
    state.seek = (frame, auto) => {
      clearTimeout(timer)
      state.target = Math.min(meta.right - 1, Math.max(0, frame))
      state.playing = auto
      play(auto)
      nextDue = performance.now()
      display()
      void fill()
    }
    void fill()
    return () => {
      active = false
      clearTimeout(timer)
      cache.clear()
    }
  }, [meta, query, firstFrame])
  function seek(i: number) {
    source.current.seek(i, false)
  }
  function pause() {
    seek(source.current.current)
  }
  function toggle() {
    const s = source.current
    if (s.playing) pause()
    else if (s.current === meta.right - 1) s.seek(meta.right > meta.count ? meta.count : 0, true)
    else s.seek(s.current === meta.count - 1 ? meta.count : s.current, true)
  }
  function step(by: number, tenth = false) {
    seek(advance(source.current.target, meta.right, by, tenth))
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        document.querySelector('dialog[open]') ||
        (e.target instanceof Element && e.target.closest('textarea,input,select,[contenteditable=true]'))
      )
        return
      if (e.key === 'End' || e.key === 'Home') {
        e.preventDefault()
        seek(e.key === 'End' ? meta.right - 1 : 0)
      } else if (e.code === 'Space' && !e.repeat) {
        if (e.target instanceof Element && e.target.closest('button:focus-visible')) return
        e.preventDefault()
        toggle()
      } else if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        step(e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  return {
    pair,
    playing,
    error,
    seek,
    pause,
    step,
    toggle,
    playTail: () => source.current.seek(meta.count, true),
  }
}

function Strip({
  meta,
  index,
  full,
  seek,
  notes,
}: {
  meta: Proof
  index: number
  full: boolean
  seek: (i: number) => void
  notes: Scores['notes']
}) {
  const { query } = useSession()
  const { fail } = useStudio()
  const ref = useRef<HTMLDivElement>(null)
  const frames = useMemo(() => samples(meta.right, full), [meta, full])
  const [page, scroll] = useState(0),
    [images, set] = useState<Map<number, string>>(new Map())
  let current = Math.min(frames.length - 1, full ? index : Math.round((index * 10) / 24))
  // Keep the nearest tenth-second sample on the displayed side of the boundary.
  if (index < meta.count && frames[current] >= meta.count) current--
  else if (index >= meta.count && frames[current] < meta.count) current++
  const pitch = 104
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (current * pitch < el.scrollLeft || (current + 1) * pitch > el.scrollLeft + el.clientWidth)
      el.scrollLeft = Math.max(0, current * pitch - el.clientWidth / 2)
  }, [current, full])
  const start = Math.max(0, Math.floor(page / 12) * 12 - 12)
  const slice = useMemo(() => frames.slice(start, start + 48), [frames, start])
  useEffect(() => {
    let active = true
    const missing = slice.filter((i) => !images.has(i))
    if (missing.length)
      loadPairs(query, meta, missing, true)
        .then((rows) => {
          if (active)
            set((old) => {
              const next = new Map([...old].filter(([i]) => slice.includes(i)))
              for (const row of rows) next.set(row.index, row.right)
              return next
            })
        })
        .catch((e) => {
          if (active) fail(e)
        })
    return () => {
      active = false
    }
  }, [query, meta, slice, fail])
  return (
    <div
      className="proof-strip"
      ref={ref}
      onScroll={(e) => scroll(Math.floor(e.currentTarget.scrollLeft / pitch))}
      aria-label="검수 프레임"
      data-count={frames.length}
    >
      <div style={{ width: frames.length * pitch }}>
        {slice.map((n, i) => (
          <button
            key={n}
            className="proof-sample mono"
            data-index={n}
            data-tail={n >= meta.count}
            style={{ left: (i + start) * pitch }}
            aria-current={current === i + start}
            aria-label={(n >= meta.count ? '미대조 ' : '') + stamp(n) + ' 이동'}
            onClick={() => seek(n)}
          >
            <span>
              {images.has(n) && <img src={images.get(n)} alt="" />}
              {notes.some((a) => a.frame === n) && <i />}
            </span>
            {full ? stamp(n) : ((i + start) / 10).toFixed(1) + '초'}
          </button>
        ))}
      </div>
    </div>
  )
}

function MapView({ cut, local }: { cut: Cut; local: number }) {
  const mix = local / Math.max(1, cut.frames - 1)
  const { from, to, target, aim } = cut.camera
  const interpolate = (a: number[], b: number[], i: number) => a[i] + (b[i] - a[i]) * mix
  const x = interpolate(from, to, 0),
    z = interpolate(from, to, 2)
  const heading = Math.atan2(interpolate(target, aim, 0) - x, z - interpolate(target, aim, 2))
  const pct = (n: number) => Math.max(10, Math.min(90, 50 + 100 * n)) + '%'
  const place = (x: number, z: number) => ({ left: pct(x / cut.set.width), top: pct(z / cut.set.depth) })
  return (
    <div
      className="blocking-map"
      aria-label="세트 위치도"
      style={{ aspectRatio: Math.max(1.1, Math.min(2, cut.set.width / cut.set.depth)) }}
    >
      {cut.actors.map((a, i) => (
        <span
          key={a.id}
          style={{
            ...place(interpolate(a.from, a.to, 0), interpolate(a.from, a.to, 2)),
            background: a.color,
          }}
          title={a.name}
        >
          {i + 1}
        </span>
      ))}
      <Navigation2
        size={13}
        aria-label="촬영 방향"
        style={{ ...place(x, z), transform: 'translate(-50%, -50%) rotate(' + heading + 'rad)' }}
      />
    </div>
  )
}
function Master({ subject }: { subject: Subject }) {
  const { version } = subject
  const [current, select] = useState(0),
    [large, zoom] = useState(false)
  const item = version.refs[current]
  return (
    <div className="master-track">
      <div className="master-label">
        <strong>
          <Pin size={13} />
          마스터 시트
        </strong>
        <small>
          v{pad(version.number)} · 원본 {version.refs.length}개
        </small>
      </div>
      {item ? (
        <>
          <button className="pinned-sheet" onClick={() => zoom(true)} title="고정한 원본 확대">
            <SheetImage item={item} />
          </button>
          <div className="master-description">
            <b className="truncate">{item.name}</b>
            <small>
              {roles[item.role]} · {item.hash.slice(0, 10)}
            </small>
          </div>
          <div className="master-list">
            {version.refs.map((r, i) => (
              <button
                key={r.id}
                onClick={() => select(i)}
                aria-label={r.name + ' 대조'}
                aria-pressed={i === current}
              >
                <SheetImage item={r} />
              </button>
            ))}
          </div>
          {large && (
            <Modal title={item.name} close={() => zoom(false)} wide>
              <div className="master-large">
                <SheetImage item={item} large />
              </div>
            </Modal>
          )}
        </>
      ) : (
        <p>이 발행판에는 승인한 시트가 없습니다.</p>
      )}
    </div>
  )
}
function RegionPicker({ selection, pause }: { selection: Selection; pause: () => void }) {
  const start = useRef<[number, number] | null>(null)
  const [x, y, width, height] = selection.region
  const valid = x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 100 && y + height <= 100
  function point(e: PointerEvent<HTMLDivElement>): [number, number] {
    const box = e.currentTarget.getBoundingClientRect()
    const percent = (n: number) => Math.max(0, Math.min(100, Math.round(n * 100)))
    return [percent((e.clientX - box.left) / box.width), percent((e.clientY - box.top) / box.height)]
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (!start.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const [a, b] = start.current
    const [u, v] = point(e)
    if (a !== u && b !== v)
      selection.change([Math.min(a, u), Math.min(b, v), Math.abs(a - u), Math.abs(b - v)])
  }
  return (
    <div
      className="change-picker"
      title="드래그해 검사 영역 지정"
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        pause()
        start.current = point(e)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={drag}
      onPointerUp={drag}
      onLostPointerCapture={() => {
        start.current = null
      }}
    >
      {valid && <span style={{ left: x + '%', top: y + '%', width: width + '%', height: height + '%' }} />}
    </div>
  )
}

export function ReviewPlayer({
  meta,
  subject,
  control,
  notes,
  reload,
  onEndFrame,
  selection,
}: {
  meta: Proof
  subject: Subject
  control: Ref<Controller>
  notes: Scores['notes']
  reload: () => void
  onEndFrame: (receipt: string | null) => void
  selection?: Selection | null
}) {
  const { pair, error, playing, pause, seek, step, toggle, playTail } = usePair(meta)
  const [grid, setGrid] = useState(false),
    [map, setMap] = useState(false),
    [ghost, setGhost] = useState(false)
  const [rate, setRate] = useState<'0.1초' | '24fps'>('0.1초')
  const frame = pair?.index ?? 0
  const inTail = frame >= meta.count
  const tail = meta.right - meta.count
  // Only count a decoded result node after Source has committed it to the monitor.
  useEffect(() => {
    if (error) {
      onEndFrame(null)
    } else if (
      pair?.endReceipt &&
      !pair.left &&
      (inTail || meta.left === 0) &&
      pair.index === meta.right - 1 &&
      pair.right.isConnected &&
      pair.right.complete &&
      pair.right.naturalWidth > 0
    ) {
      onEndFrame(pair.endReceipt)
    }
  }, [pair, inTail, meta.left, meta.right, error, onEndFrame])
  useImperativeHandle(control, () => ({ position: () => frame, pause, seek }))
  const { take, version } = subject
  const block = meta.blocking,
    row = block && !inTail && pair?.left ? cutAt(block.cuts, frame) : null
  const ratio = version.preview ? version.preview.width / version.preview.height : take.width / take.height
  const video = take.kind === 'video'
  const resultLabel = !video
    ? '결과 시트'
    : take.adapter === 'local_comfyui'
      ? '로컬 보정본'
      : take.adapter === 'manual_import'
        ? '외부 영상'
        : take.adapter === 'web_bridge'
          ? '웹 수령본'
          : '생성 영상'
  const diff = meta.left > 0 && meta.left !== meta.right
  if (error)
    return (
      <div className="empty">
        <AlertTriangle />
        <p>{error}</p>
        <button className="btn" onClick={reload}>
          {take.locked ? '다시 확인' : '다시 추출'}
        </button>
      </div>
    )
  if (!pair)
    return (
      <div className="empty">
        <Busy>{meta.left ? '같은 시각의 화면을 맞추는 중' : '원본을 불러오는 중'}</Busy>
      </div>
    )
  return (
    <div className="proof-player" data-playing={playing} data-common={meta.left ? meta.count : 0} data-right={meta.right}>
      <div className="proof-tools">
        <strong>
          {inTail ? '결과만 보기' : meta.left ? '동기 비교' : video ? '단독 검수' : '시트 검수'}
        </strong>
        <span className="p-sub">
          {video ? '24fps · ' : ''}
          {inTail
            ? '미대조 ' + meta.count + '~' + (meta.right - 1) + '번'
            : (diff ? '공통 ' : '') + meta.count + '프레임'}
        </span>
        <div className="p-end" />
        <button className="guide" disabled={!row} aria-pressed={!!row && map} onClick={() => setMap(!map)}>
          <MapPin />
          위치도
        </button>
        <button className="guide" aria-pressed={grid} onClick={() => setGrid(!grid)}>
          <Grid3X3 />
          삼분할
        </button>
        <button
          className="guide"
          disabled={!row}
          aria-pressed={!!row && ghost}
          onClick={() => setGhost(!ghost)}
        >
          <PersonStanding />
          실루엣
        </button>
      </div>
      <div className="proof-pair" data-frame={frame} data-paired={!!pair.left} data-tail={inTail}>
        {(['left', 'right'] as const).map((side) => {
          const left = side === 'left',
            src = pair[side]
          if (!src) return null
          const r = left ? ratio : take.width / take.height
          return (
            <figure key={side}>
              <figcaption>
                <b>
                  {left
                    ? '3D 프리비즈'
                    : take.code + ' · ' + (inTail ? '미대조 구간 · ' + frame + '번' : resultLabel)}
                </b>
                <span>
                  {left ? version.preview?.width : take.width} ×{' '}
                  {left ? version.preview?.height : take.height}
                </span>
              </figcaption>
              <div className="proof-matte">
                <div
                  className="proof-picture"
                  style={{ aspectRatio: r, width: 'min(100cqw, ' + 100 * r + 'cqh)' }}
                >
                  <Source image={src} />
                  {ghost && row && !left && (
                    <Suspense fallback={null}>
                      <Silhouette cut={row.cut} frame={row.local} ratio={ratio} />
                    </Suspense>
                  )}
                  {grid && <div className="thirds-lines" />}
                  {map && row && <MapView cut={row.cut} local={row.local} />}
                  {!left && selection && <RegionPicker selection={selection} pause={pause} />}
                </div>
              </div>
            </figure>
          )
        })}
      </div>
      {video && (
        <>
          <div className="proof-transport">
            <div className="mono">
              <b>{stamp(frame)}</b> / {stamp(meta.right - 1)}
            </div>
            <div className="row">
              <IconButton label="처음으로" onClick={() => seek(0)}>
                <SkipBack />
              </IconButton>
              <IconButton label="이전 프레임" onClick={() => step(-1)}>
                <StepBack />
              </IconButton>
              <IconButton
                label={playing ? '검수 일시정지' : '검수 재생'}
                onClick={toggle}
                className="proof-play"
              >
                {playing ? <Pause /> : <Play />}
              </IconButton>
              <IconButton label="다음 프레임" onClick={() => step(1)}>
                <StepForward />
              </IconButton>
              <IconButton label="마지막으로" onClick={() => seek(meta.right - 1)}>
                <SkipForward />
              </IconButton>
            </div>
            <span>
              {diff
                ? '프리비즈 ' + meta.left + ' · 결과 ' + meta.right
                : frame + 1 + ' / ' + meta.count + ' f'}
            </span>
          </div>
          <input
            className="proof-seek"
            type="range"
            min={0}
            max={meta.right - 1}
            value={frame}
            aria-valuetext={frame + '번' + (inTail ? ' 미대조' : '')}
            onChange={(e) => seek(Number(e.target.value))}
            onKeyDown={(e) => {
              if (
                e.shiftKey &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey &&
                ['ArrowLeft', 'ArrowRight'].includes(e.key)
              ) {
                e.preventDefault()
                step(e.key === 'ArrowLeft' ? -1 : 1, true)
              }
            }}
            aria-label="검수 위치"
          />
          <div className="proof-tools strip-head">
            {tail > 0 ? (
              <div className="tail-transport">
                <strong>미대조 {tail}프레임</strong>
                <button onClick={() => seek(meta.count - 1)}>공통 끝</button>
                <button onClick={playTail} aria-label="끝부분 재생">
                  <Play size={13} /> 끝부분 재생
                </button>
                <button onClick={() => seek(meta.right - 1)}>결과 끝 보기</button>
              </div>
            ) : (
              <>
                <strong>프레임 스트립</strong>
                <span className="p-sub">← → 한 프레임 · ⇧ + ← → 0.1초</span>
              </>
            )}
            <div className="p-end" />
            <Segments label="표본 간격" value={rate} options={['0.1초', '24fps'] as const} choose={setRate} />
          </div>
          <Strip key={rate} meta={meta} index={frame} full={rate === '24fps'} seek={seek} notes={notes} />
        </>
      )}
      <Master subject={subject} />
    </div>
  )
}
