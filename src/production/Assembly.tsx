import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  FileArchive,
  Film,
  Layers3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ScanLine,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Busy, Empty, IconButton } from '../ui'
import { useStudio } from '../workbench'
import { errorText } from '../model'
import { pad, stamp, secs } from './production'
import { advance } from './frames'
import { useSession } from './session'
import {
  splitAt,
  editProblem,
  anchoredFrame,
  assemble,
  draftOnly,
  emptyAssembly,
  makeClip,
  playable,
  point,
  runTimeline,
  spans,
  actions,
  type Assembly as Edit,
  type Catalog,
  type Delivery,
  type Product,
  type Source,
} from './timeline'
import { AssemblyPanel, type Panel } from './AssemblyPanel'
import { revisionFrame } from './revision'
import { Picture, Tracks, RenderedStill } from './Tracks'
import { CameraSource } from './CameraSource'
import { CameraRelink } from './CameraRelink'
import { PortableReview } from './PortableReview'
import { ExchangeReview } from './ExchangeReview'
import './assembly.css'

const ReceiveEdit = lazy(() => import('./ReceiveEdit'))
const localLabel = (s: Source) => s.received ? '인계 영상' : '촬영 원본'
const references = (s: Source) =>
  s.camera
    ? s.label + ' · ' + localLabel(s) + ' ' + s.first + '~' + s.frames + ' f'
    : s.label + ' · ' + s.code + ' · v' + pad(s.version) + (s.first ? ' · 앞 0.5초 제외' : '')
const bounded = (frame: number, frames: number) => Math.max(0, Math.min(frame, frames - 1))

export default function Assembly() {
  const { state, active, notice, modal, fail, send, update } = useStudio()
  const {
    body,
    shot,
    edit,
    busy,
    job,
    delivery,
    setDelivery,
    deliverNow,
    reviewDock,
    revisionOrigin,
    setRevisionOrigin,
    query,
    save,
    saveNow,
    dirty,
    rev: savedRev,
    showPanel,
    move: go,
  } = useSession()
  const [catalog, setCatalog] = useState<Catalog>(),
    [failure, problem] = useState(''),
    [attempt, refresh] = useState(0)
  const [chosen, choose] = useState(''),
    [panel, tab] = useState<Panel>('편집')
  const [playing, setPlaying] = useState(false),
    [muted, mute] = useState(true),
    [guide, toggleGuide] = useState(true)
  const [mode, view] = useState<'preview' | 'final' | 'source'>(
    delivery.final ? 'final' : delivery.preview ? 'preview' : 'source'
  )
  const [review, showReview] = useState<'exchange' | 'portable' | 'receive' | null>(null)
  const returnTo = useRef<'chat' | typeof review>(null)
  const [running, mark] = useState<Product>()
  const video = useRef<HTMLVideoElement>(null),
    auto = useRef(false)
  const [playError, setPlayError] = useState('')
  const assembly = useMemo(() => body.timeline ?? emptyAssembly(shot.aspect), [body.timeline, shot.aspect])
  const { entries, frames } = useMemo(() => spans(assembly.clips), [assembly])
  const vacant = !entries.length && !assembly.cues?.length && !assembly.overlays?.length
  const [position, head] = useState(() => revisionFrame(entries, revisionOrigin))
  useEffect(() => {
    if (revisionOrigin) setRevisionOrigin(null)
  }, [revisionOrigin, setRevisionOrigin])
  const frame = bounded(position, frames)
  const hit = point(entries, frame)
  const sources = useMemo(() => new Map(catalog?.list.map((s) => [s.id, s])), [catalog])
  const source = hit && sources.get(hit.clip.take)
  const selected = sources.get(chosen) ?? catalog?.list.find(playable)
  const { missing, offline, rangeError } = useMemo(() => {
    const missing = catalog?.missing ?? []
    const missingIds = new Set(missing.map((s) => s.id))
    const offline = new Set<string>()
    let rangeError = false
    if (catalog) {
      for (const c of [...assembly.clips, ...(assembly.overlays ?? [])]) {
        const s = sources.get(c.take)
        if (missingIds.has(c.take)) offline.add(c.take)
        else if (!s || c.start < s.first || c.end > s.frames) rangeError = true
      }
    }
    return { missing, offline, rangeError }
  }, [assembly, catalog, sources])
  const invalid = (catalog?.invalid ?? 0) - missing.length
  const outside = offline.size > 0 || rangeError
  const movie = outside || mode === 'source' ? undefined : delivery[mode]
  const url = movie
    ? 'studio-video://localhost/' + state.profile.id + '/' + active!.id + '/' + mode + '/' + movie.hash
    : ''
  const mutedByDefault = muted || !movie
  const enabled = !!movie && !playError
  const prefs = state.profile.prefs
  useEffect(() => {
    let current = true
    problem('')
    runTimeline<Catalog>(query, 'catalog')
      .then((c) => {
        if (current) setCatalog(c)
      })
      .catch((e) => {
        if (current) problem(errorText(e))
      })
    return () => {
      current = false
    }
  }, [query, attempt, state.revision, prefs.whisper_model, prefs.bins.whisper])
  useEffect(() => {
    setPlayError('')
    setPlaying(false)
  }, [url])
  useEffect(() => {
    if (!playing) return
    let id = 0
    const update = () => {
      const v = video.current
      if (!v) return
      head(bounded(Math.floor(v.currentTime * 24 + 0.0001), frames))
      id = requestAnimationFrame(update)
    }
    update()
    return () => cancelAnimationFrame(id)
  }, [playing, frames])
  function panelOpen(next: Panel) {
    tab(next)
    showPanel()
  }
  function pause() {
    auto.current = false
    if (video.current && !video.current.paused) video.current.pause()
    setPlaying(false)
  }
  async function linked() {
    setDelivery({})
    setPlayError('')
    refresh((n) => n + 1)
    notice('촬영 원본을 다시 연결했습니다.')
    setDelivery(await runTimeline<Delivery>(query, 'latest'))
  }
  function seek(n: number) {
    pause()
    const next = bounded(n, frames)
    head(next)
    if (video.current?.readyState) video.current.currentTime = (next + 0.1) / 24
  }
  function play(v: HTMLVideoElement) {
    if (frame >= frames - 1) {
      head(0)
      v.currentTime = 0
    }
    v.muted = muted
    v.play().catch((e) => {
      if (e.name !== 'AbortError') notice('재생 버튼을 눌러 영상을 시작하세요.', true)
    })
  }
  function toggle() {
    if (!frames || busy) return
    if (playing) {
      if (video.current) head(bounded(Math.floor(video.current.currentTime * 24 + 0.0001), frames))
      pause()
    } else if (video.current && enabled) play(video.current)
    else produce('preview', true)
  }
  useLayoutEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        !frames ||
        busy ||
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.isComposing ||
        (e.code === 'Space' &&
          e.target instanceof Element &&
          e.target.closest('.revision-plan button, [data-relink]')) ||
        document.querySelector('dialog[open], [data-handoff]') ||
        (e.target instanceof Element && e.target.closest('textarea,input,select,[contenteditable=true]'))
      )
        return
      if (e.code === 'KeyS' && !e.repeat) {
        e.preventDefault()
        split()
      }
      if (hit && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
        e.preventDefault()
        seek(
          e.code === 'BracketLeft'
            ? frame === hit.start
              ? (entries[hit.index - 1]?.start ?? 0)
              : hit.start
            : hit.end
        )
      }
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault()
        toggle()
      }
      if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        seek(advance(frame, frames, e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey))
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  function split() {
    if (change((v) => splitAt(v, frame))) head(frame)
  }
  function change(builder: (v: Edit) => void, group = '') {
    if (busy) return
    const next = structuredClone(assembly)
    try {
      builder(next)
    } catch (e) {
      notice(errorText(e), true)
      return
    }
    const layout = spans(next.clips)
    const warning = editProblem(next)
    if (warning) {
      notice(warning, true)
      return
    }
    if ([...next.clips, ...(next.overlays ?? [])].some((c) => draftOnly(sources.get(c.take)?.model ?? '')))
      next.size = 480
    pause()
    view('source')
    edit((_, p) => {
      p.timeline = next
    }, group)
    head(anchoredFrame(hit, layout.entries))
    return true
  }
  function add(all: boolean) {
    if (!catalog || !selected) return
    const next = all ? assemble(catalog.list) : [makeClip(selected)]
    const apply = () => {
      if (
        !next.length ||
        !change((v) => {
          if (all) {
            delete v.overlays
            delete v.cues
          }
          v.clips = all ? next : [...v.clips, ...next]
        })
      )
        return
      head(all ? 0 : frames)
      panelOpen('편집')
    }
    if (all && frames)
      modal({
        kind: 'confirm',
        title: '씬 순서로 다시 조립할까요?',
        note:
          '각 씬에서 가장 최근에 잠근 영상으로 ' +
          next.length +
          '컷을 조립합니다. 기존 트림, 소리, 효과, 겹침 영상과 자막을 초기화합니다. 실행 취소로 되돌릴 수 있습니다.',
        action: '다시 조립',
        run: apply,
      })
    else apply()
  }
  function move(from: number, to: number, operation?: 'remove' | 'copy') {
    if (busy || from < 0 || to < 0 || from >= entries.length || to > entries.length) return
    const clips = assembly.clips.slice()
    const c = operation === 'copy' ? structuredClone(clips[from]) : clips.splice(from, 1)[0]
    if (operation !== 'remove') clips.splice(to, 0, c)
    if (
      !change((v) => {
        v.clips = clips
      })
    )
      return
    head(spans(clips).entries[Math.min(to, clips.length - 1)]?.start ?? 0)
  }
  function replace(s: Source) {
    if (!hit) return
    modal({
      kind: 'confirm',
      title: pad(hit.index + 1) + '번 컷을 교체할까요?',
      note:
        references(s) +
        '\n이 컷의 트림, 효과, 소리와 컷 자막을 초기화합니다. 독립 자막과 겹침 영상의 시각은 유지합니다.',
      action: '테이크 교체',
      run: () => {
        if (!change((v) => (v.clips[hit.index] = makeClip(s)))) return
        head(hit.start)
      },
    })
  }
  useLayoutEffect(() => {
    if (review || !returnTo.current) return
    if (returnTo.current === 'receive') {
      if (busy || (!catalog && !failure)) return
      const target = document.querySelector<HTMLElement>(
        frames
          ? '.assembly .video-track[aria-pressed="true"]'
          : '[data-receive="open"]:enabled, [data-receive="save"]:enabled'
      )
      returnTo.current = null
      target?.focus({ preventScroll: true })
      return
    }
    const chat = returnTo.current === 'chat' && document.querySelector<HTMLElement>('.chat textarea')
    const origin = chat && chat.getClientRects().length
      ? chat
      : document.querySelector<HTMLElement>(
          returnTo.current === 'portable' ? '[data-produce="portable"]' : '[data-produce="exchange"]'
        )
    returnTo.current = null
    origin?.focus({ preventScroll: true })
  }, [review, busy, catalog, failure, frames])
  function closeReview() {
    showReview(null)
  }
  function received(id: string) {
    closeReview()
    monitor('source')
    head(0)
    choose(id)
    // 새 원본이 없는 이전 목록으로 가져온 컷을 판정하지 않는다.
    setCatalog(undefined)
    problem('')
    refresh((n) => n + 1)
    panelOpen('편집')
  }
  function produce(key: Product, autoplay = false, checked?: string, fromChat = false) {
    if (!frames || busy) return
    pause()
    if (offline.size) {
      notice('누락된 촬영 원본을 먼저 다시 연결하세요.', true)
      return
    }
    if (rangeError) {
      problem('원본이나 확인 범위를 벗어난 컷이 있습니다. 05에서 확인하거나 06에서 구간을 줄이세요.')
      return
    }
    const inspect = key === 'exchange' || key === 'portable'
    if (inspect) {
      if (dirty) {
        notice('편집 내용을 저장한 뒤 인계 점검을 열어 주세요.', true)
        return
      }
      if (!checked) {
        returnTo.current = fromChat ? 'chat' : key
        panelOpen('출력')
        showReview(key)
        return
      }
    }
    mark(key)
    problem('')
    void job(actions[key] + ' 처리 중', async () => {
      try {
        const rev = inspect ? savedRev : await saveNow()
        const data = await runTimeline<Delivery>(query, 'produce', {
          rev,
          action: key,
          approved: true,
          hash: key === 'verify' ? delivery.final?.hash : checked,
        })
        setDelivery(data)
        if (key === 'preview' || key === 'final') {
          view(key)
          setPlayError('')
          auto.current = autoplay
        }
        if (key !== 'preview') panelOpen('출력')
        notice(
          key === 'verify'
            ? data.verify?.matched
              ? '실제 전사와 대본이 일치합니다.'
              : '대본과 다른 부분이 있습니다.'
            : actions[key] + ' 저장 완료 · ' + (data[key]?.file ?? '')
        )
        if (key === 'final')
          void send<import('../model').Studio>({ type: 'snapshot' }).then(update).catch(fail)
      } catch (e) {
        problem(errorText(e))
        auto.current = false
      }
    }).finally(() => mark(undefined))
  }
  function monitor(key: typeof mode) {
    pause()
    setPlayError('')
    view(key)
  }
  useLayoutEffect(() => {
    deliverNow.current = catalog ? (key) => produce(key, false, undefined, true) : null
    return () => {
      deliverNow.current = null
    }
  })
  if (!catalog && !failure)
    return (
      <div className="empty">
        <Busy>확정 영상 불러오는 중</Busy>
      </div>
    )
  const width = assembly.aspect === '9:16' ? 9 / 16 : assembly.aspect === '16:9' ? 16 / 9 : 1
  return (
    <div className="assembly" data-frames={frames}>
      {review === 'receive' && (
        <Suspense fallback={<Busy>인계 창 준비 중</Busy>}>
          <ReceiveEdit close={closeReview} done={received} />
        </Suspense>
      )}
      {review === 'portable' && (
        <PortableReview
          close={closeReview}
          confirm={(token) => {
            closeReview()
            produce('portable', false, token)
          }}
        />
      )}
      {review === 'exchange' && (
        <ExchangeReview
          close={closeReview}
          seek={seek}
          confirm={(token) => {
            closeReview()
            produce('exchange', false, token)
          }}
        />
      )}
      <div className="source-row">
        <select
          aria-label="확정 영상"
          value={selected?.id ?? ''}
          disabled={!!busy || !selected}
          onChange={(e) => choose(e.target.value)}
        >
          {!selected && <option value="">추가할 확정 영상이 없습니다.</option>}
          {catalog?.list.map((s) => (
            <option key={s.id} value={s.id} disabled={!playable(s)}>
              {references(s)}
              {!playable(s) ? ' · 길이 부족' : ''}
            </option>
          ))}
        </select>
        <CameraSource
          disabled={!!busy || entries.length >= 512}
          add={(c, s) => {
            setCatalog(c)
            choose(s.id)
            if (change((v) => v.clips.push(makeClip(s)))) {
              head(frames)
              panelOpen('편집')
            }
          }}
        />
        <IconButton label="확정 영상 새로고침" disabled={!!busy} onClick={() => refresh((v) => v + 1)}>
          <RefreshCw />
        </IconButton>
        <button
          className="btn"
          disabled={!!busy || !selected || entries.length >= 512}
          onClick={() => add(false)}
        >
          <Plus size={15} />컷 추가
        </button>
        <button
          className="btn"
          disabled={!!busy || !catalog?.list.some((s) => !s.camera && playable(s))}
          onClick={() => add(true)}
        >
          <Layers3 size={15} />씬 순서로 조립
        </button>
        <span className="p-end" />
        {running ? (
          <button className="btn" onClick={() => runTimeline(query, 'stop').catch(fail)}>
            <Square size={13} />
            중단
          </button>
        ) : (
          <button
            className="btn primary"
            data-produce="preview"
            disabled={!!busy || !frames}
            onClick={() => produce('preview')}
          >
            <Film size={15} />
            가편집 렌더
          </button>
        )}
      </div>
      {missing.length > 0 && (
        <CameraRelink missing={missing} current={hit?.clip.take} pause={pause} linked={linked} />
      )}
      {failure || rangeError || invalid || catalog?.list.some((v) => !playable(v)) ? (
        <div className="assembly-alert" role="alert">
          {failure ||
            (rangeError && '확인 범위를 벗어난 영상입니다. 05에서 확인하거나 원본 트림을 줄여 주세요.') ||
            (invalid
              ? '원본이나 판정 기록을 확인할 수 없는 테이크 ' + invalid + '개를 제외했습니다.'
              : '참조 12프레임 뒤에 영상이 없는 테이크를 제외했습니다.')}
          {failure && (
            <IconButton label="알림 닫기" onClick={() => (catalog ? problem('') : refresh((v) => v + 1))}>
              <Square size={12} />
            </IconButton>
          )}
        </div>
      ) : null}
      {!hit ? (
        <Empty
          icon={<Clapperboard />}
          title={selected ? '첫 컷을 놓아 보세요' : '확정한 영상으로 편집을 시작하세요'}
        >
          <p>
            {selected
              ? '위에서 컷 하나를 추가하거나 씬마다 최근 확정한 영상을 한 번에 조립할 수 있습니다.'
              : '촬영 원본을 불러오거나 05 검수에서 영상을 채택하고 잠그세요.'}
          </p>
          <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
            {selected?.camera ? (
              <button className="btn primary" onClick={() => add(false)}>
                {localLabel(selected)} 추가
              </button>
            ) : selected ? (
              <button className="btn primary" onClick={() => add(true)}>
                확정 영상 {assemble(catalog!.list).length}컷 조립
              </button>
            ) : (
              <button className="btn" onClick={() => go(5)}>
                검수로 이동
              </button>
            )}
            {vacant && (
              <button
                className="btn"
                data-receive="open"
                aria-haspopup="dialog"
                disabled={!!busy || !!review || !savedRev || dirty}
                onClick={() => {
                  returnTo.current = 'receive'
                  showReview('receive')
                }}
              >
                <FileArchive size={16} aria-hidden="true" />인계본 열기
              </button>
            )}
          </div>
          {vacant && (!savedRev || dirty) && (
            <>
              <p>{dirty ? '저장하지 않은 변경 사항이 있습니다.' : '인계본을 열기 전에 이 회차의 작업판을 저장하세요.'}</p>
              <button
                className="btn"
                data-receive="save"
                disabled={!!busy}
                onClick={() => {
                  returnTo.current = 'receive'
                  void save()
                }}
              >
                {dirty ? '변경 사항 먼저 저장' : '작업판 먼저 저장'}
              </button>
            </>
          )}
        </Empty>
      ) : (
        <>
          <div className="program">
            <div className="monitor-head">
              <span className="mono">
                {pad(hit.index + 1)} / {pad(entries.length)}
              </span>
              <span className="truncate">{source?.label ?? '원본 확인'}</span>
              {source?.camera ? (
                <small>{localLabel(source)}</small>
              ) : source?.first ? (
                <small>앞 0.5초 제외</small>
              ) : null}
              <span className="p-end" />
              {assembly.aspect === '9:16' && (
                <button aria-pressed={guide} onClick={() => toggleGuide(!guide)}>
                  <ScanLine size={14} />
                  안전선
                </button>
              )}
              <div className="p-tabs" role="group" aria-label="모니터 영상">
                <button onClick={() => monitor('source')} aria-pressed={!movie}>
                  원본
                </button>
                <button
                  disabled={outside || !delivery.preview}
                  onClick={() => monitor('preview')}
                  aria-pressed={!!movie && mode === 'preview'}
                >
                  가편집
                </button>
                <button
                  disabled={outside || !delivery.final}
                  onClick={() => monitor('final')}
                  aria-pressed={!!movie && mode === 'final'}
                >
                  최종
                </button>
              </div>
            </div>
            <div className="monitor">
              <div
                className="output-frame"
                style={{ aspectRatio: String(width), width: 'min(100cqw, ' + width * 100 + 'cqh)' }}
              >
                {movie && !playError ? (
                  <video
                    key={url + '/' + movie.time}
                    src={url}
                    ref={video}
                    playsInline
                    muted={mutedByDefault}
                    // A paused long edit already has a verified still. WebKit's auto preload
                    // requests the whole file before the editor can respond to a seek.
                    preload={movie.videoSec >= 60 && !auto.current ? 'metadata' : 'auto'}
                    onPlaying={(e) => setPlaying(!e.currentTarget.paused)}
                    onTimeUpdate={(e) => {
                      // WKWebView can suspend animation callbacks when the window is covered.
                      const v = e.currentTarget
                      if (!v.paused && !v.seeking)
                        head(bounded(Math.floor(v.currentTime * 24 + 0.0001), frames))
                    }}
                    onPause={() => setPlaying(false)}
                    onEnded={() => {
                      setPlaying(false)
                      head(frames - 1)
                    }}
                    onLoadedMetadata={(e) => {
                      if (frame) e.currentTarget.currentTime = (frame + 0.1) / 24
                    }}
                    onCanPlay={(e) => {
                      if (auto.current) {
                        auto.current = false
                        play(e.currentTarget)
                      }
                    }}
                    onError={(e) => {
                      setPlaying(false)
                      setPlayError(
                        '재생 오류 ' +
                          (e.currentTarget.error?.code || '') +
                          ' · 파일을 확인하고 다시 렌더하세요.'
                      )
                    }}
                  />
                ) : offline.has(hit.clip.take) ? (
                  <span className="big-picture">
                    <span>촬영 원본 누락</span>
                  </span>
                ) : (
                  <Picture id={hit.clip.take} index={hit.source} />
                )}
                {movie && !playing && !playError && (
                  <RenderedStill
                    key={url + '/' + frame}
                    name={mode === 'final' ? 'final' : 'preview'}
                    hash={movie.hash}
                    index={frame}
                  />
                )}
                {assembly.aspect === '9:16' && guide && (
                  <div className="safe-guide">
                    <span>1500</span>
                  </div>
                )}
              </div>
              {playError && (
                <div className="play-error" role="alert">
                  {playError}
                </div>
              )}
            </div>
          </div>
          <div className="cut-transport">
            <span className="mono">
              <b>{stamp(frame)}</b> / {stamp(frames)}
            </span>
            <div className="row">
              <IconButton label="처음으로" onClick={() => seek(0)}>
                <SkipBack />
              </IconButton>
              <IconButton label="한 프레임 전" onClick={() => seek(frame - 1)}>
                <ChevronLeft />
              </IconButton>
              <IconButton
                className="play-cut"
                label={playing ? '일시정지' : enabled ? '영상 재생' : '가편집 후 재생'}
                onClick={toggle}
                disabled={!!busy}
              >
                {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
              </IconButton>
              <IconButton label="한 프레임 뒤" onClick={() => seek(frame + 1)}>
                <ChevronRight />
              </IconButton>
              <IconButton label="마지막으로" onClick={() => seek(frames - 1)}>
                <SkipForward />
              </IconButton>
            </div>
            <div className="row">
              <span className="mono">
                {frame + 1} / {frames} f
              </span>
              <IconButton
                label={muted ? '재생 소리 켜기' : '재생 소리 끄기'}
                disabled={!enabled}
                onClick={() => {
                  if (video.current) video.current.muted = !muted
                  mute(!muted)
                }}
              >
                {mutedByDefault ? <VolumeX /> : <Volume2 />}
              </IconButton>
            </div>
          </div>
          <input
            type="range"
            className="program-position"
            aria-label="타임라인 프레임"
            min={0}
            max={frames - 1}
            value={frame}
            onChange={(e) => seek(Number(e.target.value))}
          />
          <div className="track-info">
            <b>타임라인</b>
            <span>
              {entries.length}컷 · {secs(frames)}초 · 24fps
            </span>
            <span className="p-end" />
            <button onClick={() => panelOpen('출력')}>
              {assembly.aspect} · {assembly.size}p · {assembly.burn ? '자막 포함' : '자막 분리'}
              <ChevronRight size={13} />
            </button>
          </div>
          <Tracks
            key={[...offline].join('/')}
            entries={entries}
            frames={frames}
            sources={sources}
            seek={seek}
            frame={frame}
            index={hit.index}
            move={move}
            panel={panelOpen}
          />
        </>
      )}
      {reviewDock &&
        catalog &&
        createPortal(
          <AssemblyPanel
            {...{ catalog, assembly, hit, source, panel, change, split, move, replace, produce, seek }}
            setPanel={tab}
            onDelivered={() => {
              monitor('final')
              void send<import('../model').Studio>({ type: 'snapshot' }).then(update).catch(fail)
            }}
          />,
          reviewDock
        )}
    </div>
  )
}
