import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  History,
  RefreshCw,
  ScanLine,
  SkipBack,
  SkipForward,
  Square,
  X,
} from 'lucide-react'
import { errorText } from '../model'
import { Busy, IconButton } from '../ui'
import {
  checkedPair, checkedReport, comparisonRequest, editRange, editReason, filtersFor, framesAt,
  groupChanges, locateChange, positionOf, type Filter, type Inspection, type Pair, type Report,
} from './changes.ts'
import { Numeric } from './controls'
import { advance } from './frames'
import { stamp } from './production'
import { useSession, type Query } from './session'
import { runTimeline, type Receipt } from './timeline'
import './changes.css'

type Props = { frame: number; seek: (frame: number) => void }
type Row = Pick<Receipt, 'rev' | 'time' | 'hash' | 'frames' | 'file'> & { id: number }
type Candidates = { current: Row; choices: Row[] }
type List = { query: Query; rev: number; data?: Candidates; error?: string }
type Scan = ReturnType<typeof checkedReport> & {
  request: ReturnType<typeof comparisonRequest>
}
type Scope = { start: string; end: string; outside: boolean }
const viewLabels = { output: '출력 차이', edits: '편집 기록', only: '출력만' }
const emptyLabels = {
  output: '영상·소리·자막 모두 일치',
  edits: '편집 기록에 변경 없음',
  only: '출력에서만 달라진 위치 없음',
}
const published = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'medium' })
const number = (n: number) => n.toLocaleString('ko-KR')
const describe = (row: Row) =>
  row.rev + '판 · ' + number(row.frames) + '프레임 · ' + published.format(row.time) + ' · 기록 #' + row.id

function checkCandidates({ current, choices }: Candidates) {
  if (!current) throw Error('현재 편집판으로 최종 영상을 먼저 출력하세요.')
  if (!Array.isArray(choices)) throw Error('기준 출력본 목록을 확인할 수 없습니다.')
  const seen = new Set<number>()
  for (const row of [current, ...choices]) {
    if (
      !row || !Number.isSafeInteger(row.id) || seen.has(row.id) ||
      !Number.isSafeInteger(row.rev) || !Number.isSafeInteger(row.frames) ||
      row.frames < 1 ||
      !Number.isFinite(new Date(row.time).getTime()) || !row.hash || typeof row.hash !== 'string'
    )
      throw Error('출력본 기록이나 길이를 확인할 수 없습니다. 목록을 다시 읽으세요.')
    seen.add(row.id)
  }
  return { current, choices }
}

function usePair(scan: Scan, index: number, fail: (error: string) => void) {
  const { query } = useSession()
  const target = useMemo(() => ({ ...scan.request, index }), [scan, index])
  const frames = useMemo(() => framesAt(scan.alignment?.spans, index), [scan, index])
  const pending = useRef(Promise.resolve())
  const [images, setImages] = useState<{ target: typeof target; pair: Pair; loaded: number }>()

  useLayoutEffect(() => {
    let live = true
    const timer = window.setTimeout(() => {
      pending.current = pending.current.then(async () => {
        if (!live) return
        try {
          const pair = await runTimeline<Pair>(query, 'compare_frame', target)
          if (live) setImages({ target, pair: checkedPair(pair, frames), loaded: 0 })
        } catch (e) {
          if (live) fail('프레임 확인 실패 · ' + errorText(e))
        }
      })
    }, 80)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [query, target, frames, fail])

  // 같은 위치로 되돌아와도 이전 요청의 이미지나 로드 이벤트를 재사용하지 않는다.
  const shown = images?.target === target ? images : undefined
  function loaded(bit: number) {
    setImages((v) => v?.target === target ? { ...v, loaded: v.loaded | bit } : v)
  }
  const expected = (frames.current === null ? 0 : 1) | (frames.prior === null ? 0 : 2)
  return { frames, pair: shown?.pair, ready: shown?.loaded === expected, loaded }
}

function Results({ scan, frame, seek, fail, scope, setScope }: Props & {
  scan: Scan
  fail: (error: string) => void
  scope: Scope
  setScope: (scope: Scope) => void
}) {
  const { views, alignment } = scan
  const [viewIndex, setViewIndex] = useState(0)
  const view = views[viewIndex]
  const quick = views[0].key === 'edits'
  const masks = view.values
  const filters = filtersFor(!!alignment)
  const last = masks.length - 1
  const [filter, setFilter] = useState<Filter>('all')
  const { start, end, outside } = scope
  const [position, move] = useState<number>()
  const range = useMemo(() => editRange(start, end, scan.frames), [start, end, scan.frames])
  const exclude = outside ? range : undefined
  const result = useMemo(
    () => exclude === null ? null : groupChanges(masks, filter, exclude),
    [masks, filter, exclude]
  )
  const ranges = result?.ranges ?? []
  const lastCurrent = last - (alignment?.removed ?? 0)
  const index = position ?? ranges[0]?.start ?? positionOf(alignment?.spans, Math.min(lastCurrent, Math.max(0, frame)))
  const { current, prev, next } = locateChange(ranges, index)
  const hit = ranges[current]
  const { frames, pair, ready, loaded } = usePair(scan, index, fail)
  const only = frames.current === null ? 'removed' : frames.prior === null ? 'added' : undefined
  const items = filters.slice(1).filter(({ bit }) => masks[index] & bit).map(({ label }) => label)
  const reason = scan.edits && scan.reasons ? editReason(scan.edits[index], scan.reasons[index]) : ''
  const lang = filter === 'ko' || filter === 'en' || filter === 'ja' ? filter : null
  const slider = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => slider.current?.focus({ preventScroll: true }), [])

  function selectView(next: number) {
    if (viewIndex === next) return
    setViewIndex(next)
    move(undefined)
  }

  function selectFilter(key: Filter) {
    setFilter(key)
    move(undefined)
  }

  function keys(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.target instanceof Element && e.target.closest('input[type=number], select')) return
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      move(e.key === 'Home' ? 0 : last)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const step = e.key === 'ArrowLeft' ? -1 : 1
      if (e.target instanceof Element && e.target.closest('.changes-views')) {
        const nextView = (viewIndex + step + views.length) % views.length
        selectView(nextView)
        e.currentTarget.querySelector<HTMLButtonElement>('[data-changes="view-' + views[nextView].key + '"]')?.focus()
      } else move(advance(index, masks.length, step, e.shiftKey))
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      const at = e.key === 'PageUp' ? prev : next
      if (at != null) move(at)
    } else if (result && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const step = e.key === 'ArrowUp' ? -1 : 1
      const i = filters.findIndex((item) => item.key === filter)
      const { key } = filters[(i + step + filters.length) % filters.length]
      selectFilter(key)
      if (e.target instanceof Element && e.target.closest('.changes-filters'))
        e.currentTarget.querySelector<HTMLButtonElement>('[data-changes="' + key + '"]')?.focus()
    }
  }

  return (
    <section className="changes-results" aria-label="출력본 대조 결과" onKeyDown={keys}>
      <div className="row changes-summary">
        {views.length > 1 && (
          <div className="row changes-views" role="group" aria-label="결과 보기, 좌우 방향키로 전환">
            {views.map((item, i) => (
              <button
                key={item.key}
                className="btn"
                data-changes={'view-' + item.key}
                aria-pressed={i === viewIndex}
                tabIndex={i === viewIndex ? 0 : -1}
                onClick={() => selectView(i)}
              >
                {viewLabels[item.key]}
              </button>
            ))}
          </div>
        )}
        {quick ? (
          <>
            <strong>편집 기록 비교 완료</strong>
            <span className="warning">영상 화소·소리 전수 검사 전</span>
          </>
        ) : (
          <>
            <strong>출력 전수 검사 완료</strong>
            <span className="muted">
              {view.key === 'only' ? '편집 기록이 같고 출력이 다른 위치만 표시합니다.'
                : view.key === 'edits' ? '발행 당시의 편집 설정과 자막을 비교합니다.'
                  : '영상 화소·소리·세 언어 자막을 비교했습니다.'}
            </span>
          </>
        )}
      </div>
      <div
        className="changes-pair"
        aria-busy={!ready}
        data-changes={ready ? 'pair' : undefined}
        data-index={ready ? index : undefined}
        data-current={ready ? frames.current ?? '' : undefined}
        data-prior={ready ? frames.prior ?? '' : undefined}
        key={index}
      >
        {(['current', 'prior'] as const).map((side) => {
          const label = side === 'current' ? '현재' : '기준'
          const actual = frames[side]
          const image = pair?.[side]
          const cue = lang ? pair?.captions[side]?.[lang] : undefined
          if (actual === null) return (
            <div key={side} className="changes-screen changes-missing">
              <strong>{label} 화면 없음</strong>
              <span>{side === 'current'
                ? '기준판에만 있는 위치라 편집으로 이동할 수 없습니다.'
                : '현재판에만 있는 위치입니다.'}</span>
            </div>
          )
          return (
            <div key={side} className={lang ? 'changes-screen with-cue' : 'changes-screen'}>
              <div className="row between changes-position" data-only={only}>
                <strong>{label} {actual}번 프레임{only && ' · ' + label + '만'}</strong>
                <span className="mono">{stamp(actual)}</span>
              </div>
              {image && (
                <img
                  src={image}
                  alt={label + ' 출력본 ' + actual + '번 프레임'}
                  data-changes={ready ? side : undefined}
                  hidden={!ready}
                  onLoad={() => loaded(side === 'current' ? 1 : 2)}
                  onError={(e) => {
                    if (e.currentTarget.isConnected) fail(label + ' 화면을 표시할 수 없습니다. 다시 검사하세요.')
                  }}
                />
              )}
              {!ready && <Busy>{label} 화면 준비 중</Busy>}
              {lang && ready && (
                <div className="changes-caption">
                  <span className="mono">{lang.toUpperCase()} SRT</span>
                  <span data-changes={side + '-cue'} lang={lang} title={cue}>
                    {cue || '자막 없음'}
                  </span>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="changes-transport">
        {alignment ? (
          <span className="mono">대조 <b>{index}번</b> / 끝 {last}번</span>
        ) : (
          <span className="mono" title="분:초:프레임">
            <b>{stamp(index)}</b> / {stamp(masks.length)}
          </span>
        )}
        <div className="row">
          <IconButton label={alignment ? '첫 대조 위치' : '첫 프레임'} disabled={!index} onClick={() => move(0)}><SkipBack /></IconButton>
          <IconButton label={alignment ? '이전 대조 위치' : '이전 프레임'} disabled={!index} onClick={() => move(index - 1)}><ChevronLeft /></IconButton>
          <IconButton label={alignment ? '다음 대조 위치' : '다음 프레임'} disabled={index === last} onClick={() => move(index + 1)}><ChevronRight /></IconButton>
          <IconButton label={alignment ? '마지막 대조 위치' : '마지막 프레임'} disabled={index === last} onClick={() => move(last)}><SkipForward /></IconButton>
        </div>
        <input
          ref={slider}
          type="range"
          data-changes="seek"
          min={0}
          max={last}
          step={1}
          value={index}
          aria-label={alignment ? '대조 위치 탐색' : '비교 시점'}
          aria-describedby="changes-detail"
          aria-valuetext={alignment ? '대조 위치 ' + index + '번' : index + '번 · ' + stamp(index)}
          onChange={(e) => move(e.currentTarget.valueAsNumber)}
        />
        <Numeric label={alignment ? '대조 위치' : '프레임'} min={0} max={last} value={index} change={move} />
      </div>
      <div className="row changes-detail" id="changes-detail">
        {view.key !== 'edits' && (
          <span data-only={only}>
            {viewLabels[view.key]} · {items.join(', ') || (view.key === 'only' ? '해당 없음' : '없음')}
          </span>
        )}
        {reason ? (
          <span data-changes="reason">편집 기록 · {reason}</span>
        ) : view.key === 'edits' && (
          <span data-only={only}>편집 기록 · {items.join(', ') || '변경 없음'}</span>
        )}
      </div>
      <div className="row changes-scope">
        <strong>수정 범위{alignment && ' (대조 위치)'}</strong>
        {(['start', 'end'] as const).map((key) => (
          <label key={key} className="row">
            {key === 'start' ? '시작' : '끝'}
            <input
              data-changes={key}
              type="number"
              min={0}
              max={last}
              step={1}
              value={scope[key]}
              aria-invalid={!range}
              aria-describedby="changes-bounds"
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setScope({ ...scope, [key]: e.currentTarget.value })
                if (outside) move(undefined)
              }}
            />
          </label>
        ))}
        <button
          className="btn"
          data-changes="outside"
          aria-pressed={outside}
          disabled={!range && !outside}
          onClick={() => {
            setScope({ ...scope, outside: !outside })
            move(undefined)
          }}
        >
          범위 밖만 보기
        </button>
        {range ? (
          <span className="muted" id="changes-bounds">
            양 끝 포함 · {number(range.end - range.start + 1)}{alignment ? '개' : '프레임'}
          </span>
        ) : (
          <span className="error" id="changes-bounds" data-changes="error" role="alert">
            0~{last} 사이에서 시작이 끝보다 크지 않게 정수로 입력하세요.
          </span>
        )}
        <span className="muted changes-shortcuts">←→ 위치 · ↑↓ 항목 · PgUp/PgDn 구간 · Home/End 처음과 끝</span>
      </div>
      <div className={alignment ? 'changes-filters aligned' : 'changes-filters'} role="group" aria-label="변경 항목">
        {filters.map(({ key, label }) => (
          <button
            key={key}
            data-changes={key}
            disabled={!result}
            aria-pressed={filter === key}
            onClick={() => selectFilter(key)}
          >
            {label}
            <b>{result && number(result.counts[key])}</b>
          </button>
        ))}
      </div>
      <div className="row changes-navigation">
        {result ? (
          <div className="row grow" role="status" data-changes="result" data-view={view.key} data-count={result.count} data-ranges={ranges.length}>
            <strong>{outside && '범위 밖 '}{viewLabels[view.key]} {number(result.count)}{alignment ? '곳' : '프레임'} · {number(ranges.length)}구간</strong>
            <span className="muted">
              {hit
                ? number(current + 1) + '번째 구간 · ' + (hit.start === hit.end ? hit.start : hit.start + '~' + hit.end) + '번'
                : result.count ? '현재 위치는 구간 밖' : outside || filter !== 'all' ? '이 조건에서 차이 없음' : emptyLabels[view.key]}
            </span>
          </div>
        ) : <span className="grow muted">수정 범위를 확인하세요.</span>}
        <button className="btn" data-changes="prev" aria-keyshortcuts="PageUp" disabled={prev == null} onClick={() => move(prev)}>
          <ChevronLeft size={16} />이전 구간
        </button>
        <button className="btn" data-changes="next" aria-keyshortcuts="PageDown" disabled={next == null} onClick={() => move(next)}>
          다음 구간<ChevronRight size={16} />
        </button>
        <button
          className={quick ? 'btn large' : 'btn primary large'}
          data-changes="jump"
          disabled={!ready || !range || frames.current === null}
          title={frames.current === null ? '기준판에만 있는 위치입니다.' : '현재판 ' + frames.current + '번 프레임'}
          onClick={() => { if (frames.current !== null) seek(frames.current) }}
        >
          편집으로 이동<ArrowRight size={16} />
        </button>
      </div>
    </section>
  )
}

function Compare({ current, choices, frame, seek }: Candidates & Props) {
  const { rev, query, busy, job } = useSession()
  const [prior, choose] = useState(choices[0])
  const [bySource, setBySource] = useState(false)
  const differentLength = current.frames !== prior.frames
  const aligned = differentLength || bySource
  const [scan, setScan] = useState<Scan>()
  const [scope, setScope] = useState<Scope>()
  const [error, fail] = useState('')
  const [running, setRunning] = useState<Inspection | 'stop'>()
  const active = useRef<{ cancellation?: Promise<string> } | null>(null)
  const control = useRef<HTMLButtonElement>(null)
  const quickControl = useRef<HTMLButtonElement>(null)
  const lastInspection = useRef<Inspection>('compare_edits')

  function reset(source: boolean) {
    setScan(undefined)
    setScope(undefined)
    fail('')
    setBySource(source)
  }

  function stop() {
    const task = active.current
    if (!task || task.cancellation) return
    task.cancellation = runTimeline(query, 'stop').then(
      () => '검사를 중단했습니다.',
      (e) => '중단 요청 실패 · ' + errorText(e) + ' 검사 결과는 표시하지 않습니다.'
    )
    setRunning('stop')
  }
  useLayoutEffect(() => () => stop(), [query])
  useLayoutEffect(() => {
    if (running && running !== 'stop') control.current?.focus({ preventScroll: true })
    if (error && !busy) {
      const retry = lastInspection.current === 'compare_edits' ? quickControl : control
      retry.current?.focus({ preventScroll: true })
    }
  }, [running, error, busy])

  function inspect(kind: Inspection) {
    if (busy || active.current) return
    const quick = kind === 'compare_edits'
    const request = comparisonRequest(rev, current, prior, bySource, kind)
    void job(quick ? '편집 기록 비교 중' : '출력 전수 검사 중', async () => {
      const task: { cancellation?: Promise<string> } = {}
      active.current = task
      lastInspection.current = kind
      if (quick) {
        if (!aligned) setScope(undefined)
        setBySource(true)
      }
      setScan(undefined)
      fail('')
      setRunning(kind)
      try {
        const report = await runTimeline<Report>(query, kind, request)
        if (task.cancellation) return
        const checked = checkedReport(report, current.frames, prior.frames, !!request.aligned, kind)
        setScan({ request, ...checked })
      } catch (e) {
        if (!task.cancellation)
          fail((quick ? '편집 기록 비교 실패' : '출력 전수 검사 실패') + ' · ' + (errorText(e) || '다시 시도하세요.'))
      } finally {
        // 중단 명령까지 끝난 뒤에만 다음 작업을 허용한다.
        if (task.cancellation) fail(await task.cancellation)
        active.current = null
        setRunning(undefined)
      }
    })
  }

  const result = error || running ? undefined : scan
  const alignment = result?.alignment
  const quickResult = result?.views[0].key === 'edits'
  return (
    <>
      <div className="dialog-main changes-main">
        <div className="changes-sources">
          <div>
            <div className="row between">
              <strong>현재 출력본</strong>
              <span className="mono" title={current.hash}>SHA-256 {current.hash.slice(0, 16)}…</span>
            </div>
            <div className="changes-current" title={current.file}>{describe(current)}</div>
          </div>
          <div>
            <div className="row between">
              <label htmlFor="changes-prior">기준 출력본</label>
              <span className="mono" title={prior.hash}>SHA-256 {prior.hash.slice(0, 16)}…</span>
            </div>
            <select
              id="changes-prior"
              data-changes="select"
              disabled={!!busy || !!running}
              value={prior.id}
              title={prior.file}
              onChange={(e) => {
                const id = Number(e.currentTarget.value)
                const row = choices.find((item) => item.id === id)
                if (!row || row === prior || busy || running) return
                reset(false)
                choose(row)
              }}
            >
              {choices.map((row) => (
                <option key={row.id} value={row.id}>
                  {describe(row)} · {row.hash.slice(0, 12)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="row changes-mode">
          <label className="row">
            <input
              type="checkbox"
              data-changes="aligned"
              checked={aligned}
              disabled={differentLength || !!busy || !!running}
              onChange={(e) => reset(e.currentTarget.checked)}
            />
            원본 기준 대조
          </label>
          {result && alignment ? (
            <>
              <strong>대조 위치 {number(result.frames)}개</strong>
              <span>대응 {number(alignment.matched)}쌍</span>
              <span data-only="added">현재만 {number(alignment.added)}개</span>
              <span data-only="removed">기준만 {number(alignment.removed)}개</span>
              {alignment.repeated && <span className="warning">반복한 원본은 여러 위치에 대응할 수 있습니다.</span>}
            </>
          ) : (
            <span className="muted">
              {differentLength ? '길이가 달라 같은 원본 위치끼리 대조합니다.'
                : aligned ? '같은 원본 위치끼리 대조합니다.' : '두 출력본의 같은 번호끼리 대조합니다.'}
            </span>
          )}
        </div>
        {result ? (
          <Results
            key={result.views[0].key}
            scan={result}
            frame={frame}
            seek={seek}
            fail={fail}
            scope={scope ?? { start: '0', end: String(result.frames - 1), outside: false }}
            setScope={setScope}
          />
        ) : (
          <div className="empty changes-intro">
            {running ? (
              <Busy>{running === 'stop' ? '검사 중단 요청 중'
                : running === 'compare_edits' ? '원본 기준으로 편집 기록 비교 중' : '출력 전수 검사 중 · 영상 화소·소리·세 언어 자막'}</Busy>
            ) : error ? (
              <p role="alert" data-changes="error" className="error">{error}</p>
            ) : (
              <>
                <p><strong>편집 기록 비교</strong>원본 기준을 켜고 발행 당시의 편집 설정과 자막만 빠르게 비교합니다.</p>
                <p><strong>출력 전수 검사</strong>선택한 기준으로 모든 프레임의 화소·소리·세 언어 자막을 확인합니다.</p>
              </>
            )}
          </div>
        )}
      </div>
      <footer className="row dialog-footer">
        <div className="grow">
          <strong>MP4 파일 지문 {current.hash === prior.hash ? '일치' : '다름'}</strong>
          <span className="muted">출력 차이에는 압축 차이도 포함됩니다. 화질·청취 결과·수정 의도는 판정하지 않습니다.</span>
        </div>
        {running ? (
          <button ref={control} className="btn large" data-changes="stop" disabled={running === 'stop'} onClick={stop}>
            <Square size={15} />검사 중단
          </button>
        ) : (
          <>
            <button
              ref={quickControl}
              className={result ? 'btn large' : 'btn primary large'}
              data-changes="quick"
              disabled={!!busy}
              onClick={() => inspect('compare_edits')}
            >
              <History size={16} />편집 기록 비교
            </button>
            <button
              ref={control}
              className={quickResult ? 'btn primary large' : 'btn large'}
              data-changes="scan"
              disabled={!!busy}
              onClick={() => inspect('compare_outputs')}
            >
              <ScanLine size={16} />출력 전수 검사
            </button>
          </>
        )}
      </footer>
    </>
  )
}

export function Changes({ frame, seek }: Props) {
  const { query, rev, dirty, busy } = useSession()
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const restore = useRef(false)
  const [list, setList] = useState<List>()
  const open = !!list
  const stale = list && (list.rev !== rev || list.query !== query)
  const error = dirty || !rev
    ? '현재 편집판을 저장하고 최종 영상을 출력한 뒤 다시 여세요.'
    : stale ? '편집판이 바뀌었습니다. 출력본 목록을 다시 읽으세요.' : list?.error
  const data = !error ? list?.data : undefined

  useLayoutEffect(() => {
    if (!open) return
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [open])
  useLayoutEffect(() => {
    if (!open) return
    const node = dialog.current!
    const initial = node.querySelector('select') ?? node.querySelector<HTMLButtonElement>('[data-changes="close"]')
    initial?.focus({ preventScroll: true })
  }, [open, data, error])
  useEffect(() => {
    if (!open && restore.current && !busy) {
      trigger.current?.focus({ preventScroll: true })
      restore.current = false
    }
  }, [open, busy])

  function load() {
    if (busy) return
    if (!open) seek(frame)
    const request = { query, rev }
    setList(request)
    if (dirty || !rev) return
    void runTimeline<Candidates>(query, 'change_candidates', { rev })
      .then(checkCandidates)
      .then(
        (data) => setList((v) => v === request ? { ...request, data } : v),
        (e) => setList((v) => v === request ? { ...request, error: errorText(e) || '목록을 읽을 수 없습니다.' } : v)
      )
  }

  function close() {
    restore.current = true
    setList(undefined)
  }

  function keys(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.key === 'Tab') {
      const controls = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled')
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (e.target === (e.shiftKey ? first : last)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first)?.focus()
      }
    }
  }

  return (
    <>
      <button
        ref={trigger}
        className="btn"
        data-changes="open"
        aria-haspopup="dialog"
        disabled={!!busy}
        onKeyDown={(e) => {
          if (e.code === 'Space') e.stopPropagation()
        }}
        onClick={load}
      >
        <FileDiff size={15} />변경 구간 찾기
      </button>
      {open && createPortal(
        <dialog
          ref={dialog}
          className="modal changes"
          aria-labelledby="changes-title"
          onKeyDown={keys}
          onCancel={(e) => {
            e.preventDefault()
            close()
          }}
        >
          <div className="dialog-shell">
            <header className="row dialog-head">
              <h2 id="changes-title">변경 구간 찾기</h2>
              <span className="grow muted">
                같은 회차 · 같은 화면 크기 · 24fps
              </span>
              <button className="btn" data-changes="reload" disabled={!!busy} onClick={load}>
                <RefreshCw size={15} />목록 다시 읽기
              </button>
              <IconButton label="비교 닫기" data-changes="close" onClick={close}><X /></IconButton>
            </header>
            {data && data.choices.length > 0 ? (
              <Compare {...data} frame={frame} seek={(index) => {
                seek(index)
                close()
              }} />
            ) : (
              <div className="empty changes-empty">
                {error ? (
                  <p data-changes="error" className="error" role="alert">{error}</p>
                ) : data ? (
                  <>
                    <strong>현재 {data.current.rev}판과 비교할 이전 출력본이 없습니다.</strong>
                    <p>같은 회차에서 화면 크기가 같은 최종 영상이 두 개 이상 필요합니다. 원본과 발행 기록을 확인하세요.</p>
                  </>
                ) : <Busy>출력본 목록 확인 중</Busy>}
              </div>
            )}
          </div>
        </dialog>,
        document.body
      )}
    </>
  )
}
