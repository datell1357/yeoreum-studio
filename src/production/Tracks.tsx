import { memo, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Captions, Film, Mic, Volume2, ZoomIn, ZoomOut } from 'lucide-react'
import { IconButton } from '../ui'
import { useSession } from './session'
import { pad, secs, stamp } from './production'
import { runTimeline, type Source, type Span } from './timeline'
import { basename } from '../model'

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
  const { query } = useSession()
  const [image, set] = useState('')
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let live = true
    let timer: number | undefined
    const prepare = () => {
      timer = window.setTimeout(
        () => {
          runTimeline<string>(query, 'still', { key: name, hash, index, small: board })
            .then((value) => {
              if (live) set(value)
            })
            .catch(() => {
              if (live) set('failed')
            })
        },
        board ? 0 : 90
      )
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect()
        prepare()
      }
    })
    if (board && ref.current) observer.observe(ref.current)
    else prepare()
    return () => {
      live = false
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [name, hash, index, query, board])
  if (!image || image === 'failed')
    return board ? (
      <span className="thumb" ref={ref}>
        {image ? '영상 확인 필요' : '불러오는 중'}
      </span>
    ) : null
  return (
    <img
      className={board ? undefined : 'paused-frame'}
      alt={board ? (name === 'preview' ? '가편집 영상' : '회차 최종 영상') : '렌더 영상 정지 프레임'}
      src={image}
      draggable={false}
    />
  )
}

export const Picture = memo(function Picture({
  id,
  index,
  small = false,
}: {
  id: string
  index: number
  small?: boolean
}) {
  const { query } = useSession()
  const host = useRef<HTMLSpanElement>(null)
  const [image, show] = useState(''),
    [error, fail] = useState('')
  useEffect(() => {
    let current = true,
      started = false
    const fetch = () => {
      if (started) return
      started = true
      runTimeline<string>(query, 'frame', { id, index, strip: small })
        .then((s) => {
          if (current) show(s)
        })
        .catch((e) => {
          if (current) {
            show('')
            fail(String(e))
          }
        })
    }
    fail('')
    if (!small) {
      fetch()
      return () => {
        current = false
      }
    }
    const watch = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        fetch()
        watch.disconnect()
      }
    })
    watch.observe(host.current!)
    return () => {
      current = false
      watch.disconnect()
    }
  }, [id, index, small, query])
  return (
    <span ref={host} className={small ? 'small-picture' : 'big-picture'} title={error}>
      {error ? (
        <span role="alert">{small ? '확인' : error}</span>
      ) : (
        image && <img alt={small ? '' : '확정 영상 원본 프레임'} draggable={false} src={image} />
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
  panel: (id: '편집' | '대사' | '자막') => void
}
const lanes = ['영상', '원음', '추가 음향', 'KO', 'EN', 'JA']
export function Tracks({ entries, sources, frames, frame, index, seek, move, panel }: Props) {
  const content = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null)
  const [zoom, scale] = useState(1),
    [over, highlight] = useState(-1)
  const drag = useRef(-1)
  const tick = Math.max(
    1,
    [1, 2, 3, 6, 12, 24, 48, 72, 120, 240, 480, 720, 1440, 2880, 7200, 14400].find(
      (n) => frames / n <= 8 * zoom
    ) ?? 14400
  )
  useEffect(() => {
    const el = viewport.current,
      inner = content.current
    if (!el || !inner) return
    const x = (frame / frames) * inner.clientWidth
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 2) el.scrollLeft = x - el.clientWidth * 0.33
  }, [frame, frames, zoom])
  function locate(clientX: number) {
    const box = content.current!.getBoundingClientRect()
    seek(Math.max(0, Math.min(frames - 1, Math.floor(((clientX - box.left) * frames) / box.width))))
  }
  function select(e: MouseEvent<HTMLButtonElement>, n: number) {
    if (e.detail === 0) seek(n)
    else locate(e.clientX)
  }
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
        {lanes.map((v, i) => {
          const Icon = [Film, Volume2, Mic, Captions][Math.min(i, 3)]
          return (
            <button key={v} onClick={() => panel(i > 2 ? '자막' : i === 1 ? '대사' : '편집')}>
              <Icon size={13} />
              {v}
            </button>
          )
        })}
      </div>
      <div className="tracks-window" ref={viewport}>
        <div
          className="tracks-content"
          ref={content}
          style={{ width: zoom * 100 + '%', minWidth: Math.min(entries.length * 80, 5000) }}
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
            {Array.from({ length: Math.ceil(frames / tick) }, (_, i) => (
              <span key={i} style={{ left: (100 * i * tick) / frames + '%' }}>
                {stamp(i * tick)}
              </span>
            ))}
          </div>
          <div className="track-blocks">
            {entries.map(({ clip, index: i, start, length }) => {
              const s = sources.get(clip.take)
              const count = Math.max(1, Math.min(9, Math.floor((length * 8 * zoom) / frames)))
              return (
                <div
                  key={i}
                  className="clip-column"
                  data-at={i}
                  data-selected={index === i}
                  data-drop={over === i}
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
                      move(drag.current, i)
                      drag.current = -1
                      highlight(-1)
                    }
                  }}
                >
                  <button
                    className="video-track"
                    aria-pressed={i === index}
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
                    onClick={(e) => select(e, start)}
                  >
                    <span className="filmstrip">
                      {Array.from({ length: count }, (_, j) => (
                        <Picture
                          key={j}
                          small
                          id={clip.take}
                          index={clip.start + Math.floor((j * length) / count)}
                        />
                      ))}
                    </span>
                    <span className="clip-name truncate">
                      {pad(i + 1)} · {s?.label ?? '원본 확인'} {s?.code} {s?.first ? ' · −0.5초' : ''}
                    </span>
                  </button>
                  <button
                    className="audio-track"
                    onClick={(e) => {
                      select(e, start)
                      panel('대사')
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
                      select(e, start)
                      panel('편집')
                    }}
                  >
                    <span className="truncate">
                      {clip.sound ? basename(clip.sound.rel) + ' · ' + clip.level + '%' : '소리 추가'}
                    </span>
                  </button>
                  {clip.captions.map((line, n) => (
                    <button
                      className="caption-track"
                      key={n}
                      data-empty={!line.trim()}
                      onClick={(e) => {
                        select(e, start)
                        panel('자막')
                      }}
                    >
                      <span className="truncate">{line || '자막 추가'}</span>
                    </button>
                  ))}
                </div>
              )
            })}
          </div>
          <div className="track-head" style={{ left: (100 * frame) / frames + '%' }} />
        </div>
      </div>
    </section>
  )
}
