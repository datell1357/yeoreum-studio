import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Aperture,
  Camera,
  ChevronFirst,
  ChevronLast,
  Focus,
  Grid3X3,
  Layers,
  Maximize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Video,
  Volume2,
} from 'lucide-react'
import { Busy, IconButton } from '../ui'
import { useStudio } from '../workbench'
import { useSession, type Panel } from './session'
import { useFrame } from './clock'
import { chips, cutAt, pad, secs, stamp, timeline, total, type Output } from './production'
import { Stage3D } from './stage3d'
import type { Aspect, RenderParams, View } from './scene-types'
import './direct.css'

const views: Record<View, string> = { camera: '촬영', free: '자유 시점', top: '탑뷰' }
const tracks: [Panel, string, typeof Camera][] = [
  ['카메라', '카메라', Camera],
  ['컷', '구도', Maximize],
  ['카메라', '렌즈', Aperture],
  ['컷', '편집', Layers],
  ['조명', '빛', Focus],
  ['컷', '소리', Volume2],
]
async function decode(str: string): Promise<ArrayBuffer> {
  const bytes = atob(str),
    a = new Uint8Array(bytes.length)
  for (let i = 0; i < a.length; i++) a[i] = bytes.charCodeAt(i)
  return a.buffer
}
function Tracks() {
  const { shot, time, setPanel, showPanel, busy } = useSession()
  const { frame, playing } = useFrame(time)
  const rows = useMemo(() => timeline(shot.cuts), [shot.cuts])
  const { i, at, cut } = cutAt(shot.cuts, frame)
  const count = total(shot.cuts)
  const rail = useRef<HTMLDivElement>(null)
  const cursor = useRef<HTMLDivElement>(null)
  const ticks = useMemo(() => {
    const unit = count > 576 ? Math.ceil(count / 576) * 24 : count > 160 ? 24 : 12
    return Array.from({ length: Math.ceil(count / unit) }, (_, i) => i * unit)
  }, [count])
  useEffect(() => {
    const scroller = rail.current,
      playhead = cursor.current
    if (!scroller || !playhead) return
    const x = playhead.offsetLeft
    if (x < scroller.scrollLeft || x > scroller.scrollLeft + scroller.clientWidth - 4)
      scroller.scrollLeft = Math.max(0, x - scroller.clientWidth * 0.35)
  }, [frame])
  const back = () => time.seek(frame > at ? at : rows[Math.max(0, i - 1)].at)
  const forward = () => time.seek(rows[i + 1]?.at ?? count - 1)
  const grid = rows.map((r) => 'minmax(0,' + r.cut.frames + 'fr)').join(' ')
  const minWidth = Math.max(0, Math.min(18000, Math.max(...rows.map((r) => (count / r.cut.frames) * 108))))
  return (
    <div className="timeline" aria-label="컷 타임라인">
      <div className="transport">
        <span className="counter" aria-label="현재 타임코드">
          {stamp(frame)}
        </span>
        <span className="mono t-length">/ {stamp(count)}</span>
        <div className="t-play">
          <IconButton disabled={!!busy} label="처음" onClick={() => time.seek(0)}>
            <ChevronFirst />
          </IconButton>
          <IconButton disabled={!!busy} label="이전 컷" onClick={back}>
            <SkipBack size={14} />
          </IconButton>
          <IconButton
            disabled={!!busy}
            className="t-toggle"
            label={playing ? '일시 정지' : '재생'}
            onClick={() => time.toggle(count)}
          >
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </IconButton>
          <IconButton disabled={!!busy} label="다음 컷" onClick={forward}>
            <SkipForward size={14} />
          </IconButton>
          <IconButton disabled={!!busy} label="마지막 프레임" onClick={() => time.seek(count - 1)}>
            <ChevronLast />
          </IconButton>
        </div>
        <span className="p-end" />
        <span className="t-info">
          컷 {pad(i + 1)} · {secs(cut.frames)}초
        </span>
        <span className="t-info mono">24 fps</span>
      </div>
      <div className="t-table">
        <div className="t-labels">
          <span>시간</span>
          <b>컷</b>
          {tracks.map(([p, t, Icon]) => (
            <button
              key={t}
              onClick={() => {
                showPanel()
                setPanel(p)
              }}
            >
              <Icon size={13} />
              {t}
            </button>
          ))}
        </div>
        <div className="t-scroll" ref={rail}>
          <div className="t-surface" style={{ minWidth }}>
            <div className="t-ruler">
              {ticks.map((n) => (
                <span key={n} style={{ left: (n / count) * 100 + '%' }}>
                  {secs(n)}s
                </span>
              ))}
              <input
                type="range"
                disabled={!!busy}
                aria-label="프레임 이동"
                min={0}
                max={count - 1}
                step={1}
                value={frame}
                onChange={(e) => time.seek(+e.target.value)}
              />
            </div>
            <div className="t-cuts" style={{ gridTemplateColumns: grid }}>
              {rows.map((r) => (
                <div className={'cut-strip' + (r.i === i ? ' current' : '')} key={r.cut.id}>
                  <button
                    className="t-cut"
                    disabled={!!busy}
                    aria-pressed={r.i === i}
                    title={r.cut.title}
                    onClick={() => time.seek(r.at)}
                  >
                    <b>{pad(r.i + 1)}</b>
                    <span className="truncate">{r.cut.title}</span>
                    <small>{r.cut.frames}f</small>
                  </button>
                  {chips(r.cut).map((v, j) => (
                    <button
                      key={j}
                      disabled={!!busy}
                      title={tracks[j][1] + ' · ' + v}
                      onClick={() => {
                        time.seek(r.at)
                        setPanel(tracks[j][0])
                        showPanel()
                      }}
                    >
                      <span className="truncate">{v || '입력 전'}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div
              className="playhead"
              ref={cursor}
              style={{ left: Math.min(99.93, (100 * frame) / count) + '%' }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
export default function Direct() {
  const { notice } = useStudio()
  const { time, shot, pick, view, setView, edit, selected, job, saveNow, query, record, busy, renderNow } =
    useSession()
  const { frame } = useFrame(time)
  const { cut, i, local } = cutAt(shot.cuts, frame)
  const [guides, setGuides] = useState(true)
  const [error, report] = useState('')
  const [prepared, prepare] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ current: number; count: number } | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const engine = useRef<Stage3D | null>(null)
  const cancel = useRef(false),
    choose = useRef(pick)
  choose.current = pick
  const params: RenderParams = { cut, frame: local, view, aspect: shot.aspect, guides, selected }
  const latest = useRef(params)
  latest.current = params
  const exporting = useRef(false)
  const models = useMemo(
    () => JSON.stringify(shot.cuts.flatMap((c) => c.props.map((p) => p.model).filter(Boolean)).sort()),
    [shot.cuts]
  )
  const ready = prepared === models
  useLayoutEffect(() => {
    if (!host.current) return
    try {
      const stage = new Stage3D(
        host.current,
        async (hash) => decode(await query<string>({ op: 'model', hash })),
        (id) => choose.current(id),
        report
      )
      engine.current = stage
      return () => {
        cancel.current = true
        stage.dispose()
        engine.current = null
      }
    } catch {
      report('WebGL 2 화면을 열 수 없습니다. Mac의 그래픽 가속 상태를 확인하세요.')
    }
  }, [query])
  useLayoutEffect(() => {
    let live = true
    const stage = engine.current
    if (!stage) return
    prepare(null)
    report('')
    stage
      .prepare(shot.cuts)
      .then(() => {
        if (live) {
          report('')
          stage.show(latest.current)
          prepare(models)
        }
      })
      .catch((e) => {
        if (live) report(String(e))
      })
    return () => {
      live = false
    }
  }, [models, query])
  useLayoutEffect(() => {
    if (ready && !exporting.current && engine.current)
      try {
        engine.current.show(latest.current)
      } catch (e) {
        report(String(e))
      }
  }, [cut, local, view, shot.aspect, guides, selected, ready])
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.ctrlKey ||
        busy ||
        document.querySelector('dialog[open]')
      )
        return
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('input,textarea,select,[contenteditable],.chat')
      )
        return
      const count = total(shot.cuts)
      if (e.metaKey && e.code === 'Digit0') engine.current?.fit()
      else if (e.metaKey) return
      else if (e.code === 'Space') time.toggle(count)
      else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight')
        time.seek(
          Math.min(count - 1, time.current() + (e.shiftKey ? 2 : 1) * (e.code === 'ArrowLeft' ? -1 : 1))
        )
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [busy, shot.cuts, time])
  function render() {
    return job('출력 중', async () => {
      const stage = engine.current
      if (!stage || !ready || error) throw Error('3D 소품을 확인하세요.')
      const rev = await saveNow()
      await stage.prepare(shot.cuts)
      const start = await query<{ job: string; keys: number[]; frames: number }>({ op: 'begin', rev })
      cancel.current = false
      exporting.current = true
      const keys = new Set(start.keys)
      let sent = 0
      try {
        setProgress({ current: 0, count: start.frames })
        for (const c of shot.cuts) {
          for (let f = 0; f < c.frames; f++) {
            if (cancel.current) throw Error('출력을 취소했습니다. 이전 결과를 유지합니다.')
            const color = stage.capture(c, f, shot.aspect, false)
            const depth = keys.has(sent) ? stage.capture(c, f, shot.aspect, true) : null
            await query({ op: 'frame', job: start.job, index: sent, color, depth })
            sent++
            setProgress({ current: sent, count: start.frames })
          }
        }
        if (cancel.current) throw Error('출력을 취소했습니다.')
        const output = await query<Output>({ op: 'finish', job: start.job })
        record(output)
        notice(output.frames + '프레임 · 24fps 영상과 스틸, 뎁스맵을 저장했습니다.')
      } catch (e) {
        await query({ op: 'cancel', job: start.job }).catch(() => {})
        throw e
      } finally {
        exporting.current = false
        setProgress(null)
        if (engine.current === stage) stage.show(latest.current)
      }
    })
  }
  useLayoutEffect(() => {
    renderNow.current = ready && !busy && !error ? render : null
    return () => {
      renderNow.current = null
    }
  })
  return (
    <div className="direct-surface">
      <div className="direct-view">
        <div className="direct-toolbar">
          <div className="p-tabs" role="group" aria-label="카메라 시점">
            {(Object.keys(views) as View[]).map((k) => (
              <button key={k} aria-pressed={view === k} onClick={() => setView(k)} disabled={!!busy}>
                {k === 'camera' && <Camera size={14} />}
                {views[k]}
              </button>
            ))}
          </div>
          <select
            aria-label="화면 비율"
            value={shot.aspect}
            disabled={!!busy}
            onChange={(e) =>
              edit((s) => {
                s.aspect = e.target.value as Aspect
              })
            }
          >
            {['16:9', '9:16', '1:1'].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <IconButton label="안내선 전환" aria-pressed={guides} onClick={() => setGuides(!guides)}>
            <Grid3X3 />
          </IconButton>
          <IconButton label="화면 맞춤 ⌘0" onClick={() => engine.current?.fit()}>
            <Maximize />
          </IconButton>
          <div className="p-end" />
          <button className="btn primary" disabled={!!busy || !ready || !!error} onClick={render}>
            <Video size={16} />
            프리비즈 출력
          </button>
        </div>
        <div className="viewport" data-view={view} data-frame={frame}>
          <div ref={host} className="gl-host" aria-label="3D 촬영 화면" />
          {error ? (
            <div className="stage-message" role="alert">
              {error}
            </div>
          ) : !ready ? (
            <div className="stage-message">
              <Busy>소품과 조명 준비 중</Busy>
            </div>
          ) : progress ? (
            <div className="stage-message render-progress">
              <Busy>{progress.current === progress.count ? '영상 길이 검증 중' : '프레임 출력 중'}</Busy>
              <progress max={progress.count} value={progress.current} />
              <span className="mono">
                {progress.current} / {progress.count}
              </span>
              <button
                className="btn"
                disabled={progress.current === progress.count}
                onClick={() => {
                  cancel.current = true
                }}
              >
                <Square size={12} />
                취소
              </button>
            </div>
          ) : (
            <>
              <div className="camera-readout">
                <i />C{pad(i + 1)}{' '}
                <span>
                  {pad(local + 1)} / {cut.frames}f
                </span>
              </div>
              <div className="technique">
                {chips(cut)
                  .filter((_, n) => n < 3)
                  .map((v, n) => (
                    <span key={n}>{v}</span>
                  ))}
              </div>
            </>
          )}
        </div>
      </div>
      <Tracks />
    </div>
  )
}
