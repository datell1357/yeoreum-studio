import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight, Check, ChevronLeft, ChevronRight, MessageSquareText, Pencil, Plus,
  RefreshCw, RotateCcw, SkipBack, SkipForward, X,
} from 'lucide-react'
import { dateTime, errorText, matches } from '../model'
import { Busy, IconButton } from '../ui'
import { advance } from './frames'
import { stamp } from './production'
import { useSession } from './session'
import { runTimeline } from './timeline'
import './review-notes.css'

const categories = { picture: '화면', sound: '소리', captions: '자막', other: '기타' }
const statuses = { open: '미해결', done: '해결', recheck: '재확인' }
const languages = { ko: '한', en: '영', ja: '일' }
const positions = { same: '같은 위치', moved: '이동', missing: '대응 없음', repeated: '반복' }
type Category = keyof typeof categories
type Status = keyof typeof statuses
type Ref = { id: number; hash: string }
type Row = Ref & { rev: number; time: number; frames: number }
type Note = {
  id: number
  source: Ref
  rev: number
  start: number
  end: number
  category: Category
  text: string
  time: number
  status: Status
  resolved: number | null
}
type Board = { current: Row | null; editions: Row[]; cursor: number; notes: Note[] }
type Saved = { board: Board; id: number }
type Captions = Record<keyof typeof languages, string>
type Pair = {
  index: number
  currentIndex: number | null
  matches: number[]
  counts: Record<keyof typeof positions, number>
  sourceImage: string
  currentImage: string | null
  sourceCaptions: Captions
  currentCaptions: Captions | null
}
type Entry = {
  note?: Note
  editing: boolean
  source: Row | null
  start: string
  end: string
  index: string
  choice?: number
  category: Category
  text: string
}
type Props = { frame: number; seek: (n: number) => void }
const keys = <T extends object>(v: T) => Object.keys(v) as (keyof T)[]
const reference = ({ id, hash }: Ref) => ({ id, hash })
const same = (a: Ref, b: Ref) => a.id === b.id && a.hash === b.hash
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0
const number = (s: string) => /^\d+$/.test(s) && integer(Number(s)) ? Number(s) : -1
const count = (n: number) => n.toLocaleString('ko-KR')
const saveFirst = '타임라인 편집을 먼저 저장하거나 취소하세요.'

function checkBoard(board: Board) {
  const { current, editions, notes, cursor } = board
  const validRef = (v: Ref) => v && integer(v.id) && typeof v.hash === 'string' && !!v.hash
  const validDate = (time: number) => integer(time) && Number.isFinite(new Date(time).getTime())
  if (
    !integer(cursor) || !Array.isArray(editions) || !Array.isArray(notes) ||
    editions.some((v) => !validRef(v) || !integer(v.rev) || !validDate(v.time) || !integer(v.frames) || !v.frames) ||
    new Set(editions.map((v) => v.id)).size !== editions.length ||
    (current !== null && !editions.some((v) => same(v, current) && v.frames === current.frames && v.rev === current.rev)) ||
    notes.some((v) => !v || !integer(v.id) || !validRef(v.source) || !integer(v.rev) || !validDate(v.time) ||
      !integer(v.start) || !integer(v.end) || v.start > v.end || typeof v.text !== 'string' ||
      !Object.hasOwn(statuses, v.status) || !Object.hasOwn(categories, v.category) ||
      (v.resolved !== null && !integer(v.resolved))) ||
    new Set(notes.map((v) => v.id)).size !== notes.length
  ) throw Error('검토 메모와 발행 기록을 확인할 수 없습니다. 목록을 다시 읽으세요.')
  return board
}

function entryFor(board?: Board, frame = 0, note?: Note): Entry {
  const source = note
    ? board?.editions.find((v) => same(v, note.source) && v.rev === note.rev) ?? null
    : board?.current ?? null
  const start = String(note?.start ?? Math.max(0, Math.min(frame, (source?.frames ?? 1) - 1)))
  return {
    note, source, editing: !note && !!board?.current, start, end: String(note?.end ?? start), index: start,
    category: note?.category ?? 'picture', text: note?.text ?? '',
  }
}

function checkPair(pair: Pair, index: number, length: number, frames: number, choice?: number) {
  const { matches, currentIndex, counts } = pair
  const image = (s: string | null) => s?.startsWith('data:image/')
  const captions = (v: Captions | null) => v && keys(languages).every((k) => typeof v[k] === 'string')
  if (
    pair.index !== index || !image(pair.sourceImage) || !captions(pair.sourceCaptions) ||
    !Array.isArray(matches) || matches.some((n) => !integer(n) || n >= frames) ||
    new Set(matches).size !== matches.length ||
    (choice !== undefined && (matches.length < 2 || !matches.includes(choice))) ||
    currentIndex !== (matches.length === 1 ? matches[0] : choice ?? null) ||
    (currentIndex === null ? pair.currentImage !== null || pair.currentCaptions !== null
      : !image(pair.currentImage) || !captions(pair.currentCaptions)) ||
    !counts || keys(positions).some((k) => !integer(counts[k])) ||
    keys(positions).reduce((n, k) => n + counts[k], 0) !== length
  ) throw Error('프레임과 대응 위치가 맞지 않습니다. 다시 읽으세요.')
  return pair
}

function useComparison(current: Row | null, entry: Entry) {
  const { query, rev } = useSession()
  const { source, choice, note } = entry
  const start = number(entry.start), end = number(entry.end), index = number(entry.index)
  const last = (source?.frames ?? 0) - 1
  const validRange = 0 <= start && start <= end && end <= last
  const validIndex = validRange && start <= index && index <= end
  const [attempt, retry] = useState(0)
  const currentFrames = current?.frames
  // 상태만 변경한 뒤에도 같은 발행 쌍과 구간이면 사용자가 고른 위치를 유지한다.
  const range = useMemo(() => {
    if (!current || !source || !validIndex) return
    return { rev, current: reference(current), source: reference(source), start, end, index }
  }, [current?.id, current?.hash, source?.id, source?.hash, note?.id, validIndex, rev, start, end, index, attempt])
  const target = useMemo(() => range && (choice == null ? range : { ...range, choice }), [range, choice])
  const [result, setResult] = useState<{
    range: typeof range; target: typeof target; pair?: Pair; loaded: number; error?: string
  }>()
  const pending = useRef(Promise.resolve())

  useLayoutEffect(() => {
    if (!target || !currentFrames) return
    let live = true
    const timer = window.setTimeout(() => {
      pending.current = pending.current.then(async () => {
        if (!live) return
        try {
          const data = await runTimeline<Pair>(query, 'review_frame', target)
          if (!live) return
          const pair = checkPair(data, index, end - start + 1, currentFrames, choice)
          setResult({ range, target, pair, loaded: 0 })
        } catch (e) {
          if (live) setResult({ range, target, loaded: 0, error: errorText(e) || '프레임을 읽지 못했습니다.' })
        }
      })
    }, 80)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [query, target, range, currentFrames, index, end, start, choice])

  // 같은 번호를 다시 선택해도 직전 요청의 화면과 로드 이벤트를 사용하지 않는다.
  const shown = result?.target === target ? result : undefined
  const pair = shown?.pair
  const ready = !!pair && shown.loaded === (pair.currentIndex === null ? 1 : 3)
  const candidates = result?.range === range ? result?.pair?.matches : undefined
  function loaded(bit: number) {
    setResult((v) => !v || v.target !== target ? v : bit
      ? { ...v, loaded: v.loaded | bit }
      : { range, target, loaded: 0, error: '발행본의 정지 화면을 표시할 수 없습니다.' })
  }
  const issue = !current ? '현재 발행본을 확인하세요.'
    : !validRange ? '시작과 끝은 0~' + last + '번 안에서 순서대로 입력하세요.'
    : !validIndex ? '탐색 번호는 ' + start + '~' + end + '번 사이로 입력하세요.' : shown?.error
  return {
    start, end, index, last, validRange, validIndex, pair, ready, candidates, loaded, issue,
    failed: !!shown?.error, retry: () => retry((n) => n + 1),
  }
}

type Comparison = ReturnType<typeof useComparison>

function Screens({ current, source, view }: { current: Row; source: Row; view: Comparison }) {
  const { pair, ready, issue, loaded } = view
  return (
    <div className="rn-pair" aria-busy={!ready && !issue} data-note={ready ? 'ready' : undefined}
      data-index={ready ? pair?.index : undefined} data-current={ready ? pair?.currentIndex ?? '' : undefined}>
      {([source, current]).map((row, i) => {
        const label = i ? '현재' : '기준'
        const position = i ? pair?.currentIndex : pair?.index
        const image = i ? pair?.currentImage : pair?.sourceImage
        const captions = i ? pair?.currentCaptions : pair?.sourceCaptions
        return (
          <figure key={label}>
            <figcaption className="row between">
              <strong>{label} {row.rev}판 · #{row.id}</strong>
              <span className="mono">{ready && position != null ? position + '번 · ' + stamp(position)
                : count(row.frames) + '프레임'}</span>
            </figcaption>
            <div className="rn-screen">
              {image && (
                <img src={image} alt={label + ' 발행본 ' + position + '번 프레임'} hidden={!ready}
                  data-note={ready ? (i ? 'present' : 'original') : undefined}
                  onLoad={() => loaded(i ? 2 : 1)} onError={() => loaded(0)} />
              )}
              {issue ? <span>화면 대기</span> : !ready ? <Busy>{label} 화면 확인 중</Busy>
                : position === null && <strong>{pair?.matches.length
                  ? '반복된 장면입니다. 현재 위치를 선택하세요.' : '현재판에 대응하는 장면이 없습니다.'}</strong>}
            </div>
            <dl className="rn-captions" aria-label={label + ' 자막'}>
              {keys(languages).map((lang) => (
                <div key={lang}>
                  <dt>{languages[lang]}</dt>
                  <dd lang={lang} title={ready ? captions?.[lang] : undefined}
                    tabIndex={ready && captions?.[lang] ? 0 : undefined}>
                    {ready && captions ? captions[lang] || <span className="muted">자막 없음</span> : '·'}
                  </dd>
                </div>
              ))}
            </dl>
          </figure>
        )
      })}
    </div>
  )
}

function NoteWindow({ frame, seek, close }: Props & { close: () => void }) {
  const { query, rev, dirty, busy, flags, job } = useSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const [request, requestBoard] = useState({ query, rev })
  const [board, setBoard] = useState<Board>()
  const [entry, setEntry] = useState<Entry>(() => entryFor())
  const [filter, setFilter] = useState<Status | 'all'>('all')
  const [search, setSearch] = useState('')
  const [error, fail] = useState('')
  const [feedback, inform] = useState('')
  const focus = useRef('')
  const live = useRef(false)
  const stale = dirty || request.query !== query || request.rev !== rev
  const blocked = !!busy || stale
  const { source, note, editing, text, category } = entry
  const current = board?.current ?? null
  const view = useComparison(stale ? null : current, entry)
  const { start, end, index, last, pair, candidates, ready, validRange, validIndex } = view
  const changed = editing && (text !== (note?.text ?? '') || category !== (note?.category ?? 'picture'))
  const length = Array.from(text.trim()).length
  const invalidText = length > 500 || /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text) || (!!text && !length)
  const canSave = !blocked && ready && editing && length > 0 && !invalidText &&
    (!note || text.trim() !== note.text || category !== note.category)
  const jump = ready ? pair?.currentIndex : null
  const problem = dirty ? saveFirst : stale ? '편집판이 바뀌었습니다. 목록을 다시 읽으세요.'
    : error || (current && source && view.issue) ||
      (invalidText && '제어 문자 없이 메모를 1~500자로 입력하세요.')
  const filtered = useMemo(() => board?.notes.filter((item) =>
    (filter === 'all' || filter === item.status) && matches(search, item.text)
  ) ?? [], [board, filter, search])

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  useLayoutEffect(() => {
    live.current = !stale
    return () => { live.current = false }
  }, [request, stale])

  useLayoutEffect(() => {
    let active = true
    void runTimeline<Board>(request.query, 'review_board', { rev: request.rev }).then(checkBoard).then(
      (data) => {
        if (!active || !live.current) return
        focus.current = data.current ? 'input[type="range"]' : '[data-note="search"]'
        setBoard(data)
        setEntry(entryFor(data, frame, data.current ? undefined : data.notes[0]))
      },
      (e) => {
        if (active && live.current) fail(errorText(e) || '메모를 읽지 못했습니다. 목록을 다시 읽으세요.')
      }
    )
    return () => { active = false }
  }, [request, frame])

  useLayoutEffect(() => {
    if (busy || !focus.current) return
    const node = dialog.current?.querySelector<HTMLElement>(focus.current)
    node?.focus({ preventScroll: true })
    if (node?.dataset.note === 'item') node.scrollIntoView({ block: 'nearest' })
    focus.current = ''
  }, [entry, busy, board])

  function mayLeave() {
    if (busy || flags.current.busy) return false
    if (!changed) return true
    fail('입력한 메모를 저장하거나 작성 취소를 누르세요.')
    dialog.current?.querySelector('textarea')?.focus()
    return false
  }

  function reload() {
    if (dirty || !rev || !mayLeave()) return
    setBoard(undefined)
    fail('')
    inform('')
    requestBoard({ query, rev })
  }

  function select(item?: Note, cancel = false) {
    if (!board || busy || (!cancel && !mayLeave())) return
    fail('')
    inform('')
    focus.current = item ? '[data-note="item"][aria-pressed="true"]' : 'textarea'
    setEntry(entryFor(board, frame, item))
  }

  function change(next: Partial<Entry>) {
    fail('')
    inform('')
    setEntry((v) => ({ ...v, ...next }))
  }

  function position(field: 'start' | 'end' | 'index', value: string) {
    const n = number(value)
    if (field === 'start') {
      change({ start: value, index: value, end: n > end ? value : entry.end, choice: undefined })
    } else if (field === 'end') {
      change({ end: value, index: n >= start && n < index ? value : entry.index, choice: undefined })
    } else change({ index: value, choice: undefined })
  }

  function move(n: number) {
    if (blocked || !validRange) return
    position('index', String(Math.max(start, Math.min(end, n))))
  }

  function keyboard(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return
    if (e.repeat && e.key === 'Enter' && e.target instanceof HTMLButtonElement) {
      e.preventDefault()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (mayLeave()) close()
      return
    }
    if (e.key === 'Tab') {
      const controls = e.currentTarget.querySelectorAll<HTMLElement>(
        'button:enabled,input:enabled,select:enabled,textarea:enabled,[tabindex="0"]'
      )
      const first = controls[0], last = controls[controls.length - 1]
      if (e.target === (e.shiftKey ? first : last)) {
        e.preventDefault()
        const next = e.shiftKey ? last : first
        next?.focus()
      }
      return
    }
    if (!current || !source || blocked || !validRange || e.metaKey || e.altKey || e.ctrlKey ||
      (e.target instanceof Element && e.target.closest('select,textarea,input:not([type="range"]),[tabindex="0"]'))) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      move(advance(validIndex ? index : start, source.frames, e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey))
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      move(e.key === 'Home' ? start : end)
    }
  }

  function write(action: 'save' | 'resolve' | 'reopen') {
    if (!board || !source || !current || !ready || blocked || flags.current.busy || flags.current.dirty ||
      (action === 'save' ? !canSave : editing || !note)) return
    const common = { rev, current: reference(current), cursor: board.cursor }
    const change = action === 'save' ? { action: 'edit', category, text } : { action }
    const params = note ? { ...common, id: note.id, change }
      : { ...common, source: reference(source), start, end, category, text }
    fail('')
    inform('')
    void job('검토 메모 저장 중', async () => {
      try {
        const saved = await runTimeline<Saved>(query, note ? 'review_update' : 'review_add', params)
        if (!live.current) return
        const next = checkBoard(saved.board)
        const item = next.notes.find((v) => v.id === saved.id)
        if (!item || !next.current || !same(next.current, current) || next.cursor <= board.cursor ||
          (note && item.id !== note.id) || !same(item.source, source) || item.start !== start || item.end !== end ||
          item.rev !== source.rev || item.category !== category || item.text !== text.trim() ||
          (action === 'resolve' ? item.status !== 'done' || item.resolved !== current.id : item.status !== 'open'))
          throw Error('저장 결과를 확인할 수 없습니다. 목록을 다시 읽으세요.')
        if (filter !== 'all' && filter !== item.status) setFilter('all')
        if (!matches(search, item.text)) setSearch('')
        focus.current = '[data-note="item"][aria-pressed="true"]'
        setBoard(next)
        const selected = entryFor(next, frame, item)
        setEntry(note ? { ...selected, index: entry.index, choice: entry.choice } : selected)
        inform(action === 'resolve' ? '현재 발행본에서 해결했습니다.' : action === 'reopen'
          ? '메모를 다시 열었습니다.' : note ? '수정한 메모를 미해결로 저장했습니다.' : '검토 메모를 등록했습니다.')
      } catch (e) {
        if (live.current) fail(errorText(e) || '메모를 저장하지 못했습니다. 목록을 확인하세요.')
      }
    })
  }

  return (
    <dialog ref={dialog} className="modal review-notes" aria-labelledby="rn-title" onKeyDown={keyboard}
      onCancel={(e) => {
        e.preventDefault()
        if (mayLeave()) close()
      }}>
      <div className="dialog-shell">
        <header className="row dialog-head">
          <h2 id="rn-title">검토 메모</h2>
          <span className="muted grow">이 회차에만 기록 · 24fps · 0번부터 양끝 포함</span>
          {current && <span className="rn-published">현재 {current.rev}판 · 발행 #{current.id} · {count(current.frames)}프레임</span>}
          <button className="btn" data-note="reload" disabled={!!busy || dirty || !rev} onClick={reload}>
            <RefreshCw size={15} />목록 다시 읽기
          </button>
          <IconButton label="검토 메모 닫기" data-note="close" disabled={!!busy} onClick={() => {
            if (mayLeave()) close()
          }}><X /></IconButton>
        </header>
        {!board ? (
          <div className="empty rn-wait">
            {problem ? <p role="alert" className="error" data-note="error">{problem}</p>
              : <Busy>발행본과 검토 메모 확인 중</Busy>}
          </div>
        ) : (
          <div className="rn-work">
            <aside className="rn-library" aria-label="검토 메모 목록">
              <div className="row between">
                <strong>메모 {count(filtered.length)}{filtered.length !== board.notes.length && ' / ' + count(board.notes.length)}건</strong>
                <button className="btn" data-note="new" disabled={!current || blocked} onClick={() => select()}>
                  <Plus size={15} />새 메모
                </button>
              </div>
              <div className="row">
                <select data-note="filter" aria-label="메모 상태" value={filter} disabled={!!busy}
                  onChange={(e) => setFilter(e.target.value as Status | 'all')}>
                  <option value="all">모든 상태</option>
                  {keys(statuses).map((key) => <option key={key} value={key}>{statuses[key]}</option>)}
                </select>
                <input type="search" className="grow" placeholder="본문 검색" aria-label="메모 본문 검색"
                  data-note="search" disabled={!!busy} value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              <div className="rn-list">
                {!filtered.length && (
                  <div className="empty" data-note="empty">
                    <strong>{board.notes.length ? '조건에 맞는 메모가 없습니다.' : '아직 메모가 없습니다.'}</strong>
                    <p>{board.notes.length ? '검색어나 상태를 바꿔 보세요.' : current
                      ? '오른쪽에서 구간을 고르고 첫 메모를 남기세요.' : '최종 영상을 발행하면 메모를 남길 수 있습니다.'}</p>
                  </div>
                )}
                {filtered.map((item) => (
                  <button key={item.id} className="rn-item" data-note="item" data-id={item.id} data-status={item.status}
                    aria-pressed={note?.id === item.id} disabled={!!busy} onClick={() => select(item)}>
                    <span className="row">
                      <strong className="rn-status">{statuses[item.status]}</strong>
                      <span className="grow">{categories[item.category]}</span>
                      <span className="muted">{dateTime(item.time)}</span>
                    </span>
                    <span className="rn-excerpt">{item.text}</span>
                    <span className="row between muted">
                      <span>{item.rev}판 · #{item.source.id}</span>
                      <span>{item.start}~{item.end}번</span>
                    </span>
                  </button>
                ))}
              </div>
            </aside>
            <section className={'rn-detail' + (current && source ? '' : ' rn-readonly')} aria-label="구간 검토">
              {current && source ? (
                <>
                  <div className="rn-interval row">
                    <label htmlFor="rn-source">기준판</label>
                    <select className="grow" id="rn-source" data-note="select" value={source.id}
                      disabled={blocked || !!note}
                      onChange={(e) => {
                        const next = board.editions.find((v) => v.id === Number(e.target.value))
                        if (next && source.id !== next.id)
                          change({ source: next, start: '0', end: '0', index: '0', choice: undefined })
                      }}>
                      {board.editions.map((row) => (
                        <option value={row.id} key={row.id}>
                          {current.id === row.id && '현재 '}{row.rev}판 · #{row.id} · {dateTime(row.time)} · {count(row.frames)}프레임
                        </option>
                      ))}
                    </select>
                    <label className="row">시작
                      <input type="number" data-note="start" min={0} max={last} value={entry.start}
                        disabled={blocked || !!note} aria-invalid={start < 0 || start > last}
                        onFocus={(e) => e.currentTarget.select()} onChange={(e) => position('start', e.target.value)} />
                    </label>
                    <label className="row">끝
                      <input type="number" data-note="end" min={Math.max(0, start)} max={last} value={entry.end}
                        disabled={blocked || !!note} aria-invalid={end < 0 || end < start || end > last}
                        onFocus={(e) => e.currentTarget.select()} onChange={(e) => position('end', e.target.value)} />
                    </label>
                    <span className="muted">{validRange ? count(end - start + 1) + '프레임' : '구간 확인'}</span>
                  </div>
                  <Screens source={source} current={current} view={view} />
                  <div className="rn-counts row" aria-label="구간 전체의 원본 대응 프레임 수">
                    <span className="muted">원본 기준</span>
                    {keys(positions).map((key) => (
                      <span key={key}>{positions[key]} <b>{ready && pair ? count(pair.counts[key]) : '·'}</b></span>
                    ))}
                    {candidates && candidates.length > 1 ? (
                      <label className="row">
                        후보 {count(candidates.length)}곳
                        <select data-note="choice" aria-label="반복 장면의 현재 위치" disabled={blocked}
                          value={entry.choice ?? ''} onChange={(e) =>
                            change({ choice: e.target.value === '' ? undefined : Number(e.target.value) })}>
                          <option value="">현재 위치 선택</option>
                          {candidates.map((n) => <option key={n} value={n}>{n}번 · {stamp(n)}</option>)}
                        </select>
                      </label>
                    ) : (
                      <strong role="status">{ready && pair && (jump == null ? '대응 없음'
                        : jump === index ? '같은 위치' : '현재 ' + jump + '번으로 이동')}</strong>
                    )}
                  </div>
                  <div className="rn-transport row">
                    <IconButton label="구간 처음" disabled={blocked || !validRange || index === start} onClick={() => move(start)}>
                      <SkipBack />
                    </IconButton>
                    <IconButton label="이전 프레임" disabled={blocked || !validIndex || index === start} onClick={() => move(index - 1)}>
                      <ChevronLeft />
                    </IconButton>
                    <input className="grow" type="range" aria-label="구간 탐색" disabled={blocked || !validRange}
                      min={validRange ? start : 0} max={validRange ? end : 0} step={1}
                      value={validIndex ? index : validRange ? start : 0}
                      aria-valuetext={validIndex ? index + '번 · ' + stamp(index) : '번호 확인'}
                      onChange={(e) => move(e.currentTarget.valueAsNumber)} />
                    <IconButton label="다음 프레임" disabled={blocked || !validIndex || index === end} onClick={() => move(index + 1)}>
                      <ChevronRight />
                    </IconButton>
                    <IconButton label="구간 끝" disabled={blocked || !validRange || index === end} onClick={() => move(end)}>
                      <SkipForward />
                    </IconButton>
                    <label className="row">탐색
                      <input type="number" data-note="index" min={start} max={end} value={entry.index}
                        disabled={blocked || !validRange} aria-invalid={!validIndex}
                        onFocus={(e) => e.currentTarget.select()} onChange={(e) => position('index', e.target.value)} />
                    </label>
                    <button className="btn" data-note="jump" disabled={blocked || jump == null} onClick={() => {
                      if (jump == null || flags.current.dirty || !mayLeave()) return
                      seek(jump)
                      close()
                    }}>편집으로 이동 <ArrowRight size={15} /></button>
                  </div>
                </>
              ) : (
                <div className="rn-unavailable">
                  <strong>{current ? '기준 발행본을 비교할 수 없습니다.' : '현재 편집판의 최종 영상이 없습니다.'}</strong>
                  <p>메모는 읽기 전용입니다. 같은 화면 크기의 최종 영상을 발행한 뒤 다시 여세요.</p>
                </div>
              )}
              <div className="rn-title row">
                <strong>{note ? '메모 #' + note.id : editing ? '새 메모' : '메모 내용'}</strong>
                {note && <strong className="rn-status" data-status={note.status}>{statuses[note.status]}</strong>}
                {editing ? (
                  <>
                    <select data-note="category" aria-label="메모 분류" disabled={blocked} value={category}
                      onChange={(e) => change({ category: e.target.value as Category })}>
                      {keys(categories).map((key) => <option key={key} value={key}>{categories[key]}</option>)}
                    </select>
                    <span className="muted grow">{note ? '수정하면 미해결로 바뀝니다.' : '등록하면 기준판과 구간이 고정됩니다.'}</span>
                    <span className={invalidText ? 'error' : 'muted'}>{length} / 500자</span>
                  </>
                ) : note && (
                  <>
                    <span>{categories[note.category]}</span>
                    <span className="muted grow">{note.rev}판 · 발행 #{note.source.id} · {note.start}~{note.end}번</span>
                    {note.resolved != null && <span className="muted">해결한 발행본 #{note.resolved}</span>}
                    <span className="muted">{dateTime(note.time)}</span>
                  </>
                )}
              </div>
              {editing ? (
                <textarea aria-label="검토 내용" data-note="text" placeholder="이 구간에서 확인할 내용을 입력하세요."
                  required value={text} aria-invalid={invalidText} readOnly={blocked}
                  onChange={(e) => change({ text: e.target.value })} />
              ) : (
                <p className="rn-body" key={note?.id} tabIndex={0}>{note?.text ?? '왼쪽에서 메모를 선택하세요.'}</p>
              )}
              <footer className="row rn-actions">
                <div className="grow">
                  {busy ? <Busy>{busy}</Busy> : problem ? (
                    <p className="error" role="alert" data-note="error">{problem}</p>
                  ) : feedback ? <p className="good" role="status">{feedback}</p> : current && source && (
                    <p className="muted">← → 한 프레임 · Shift와 함께 0.1초 · Home / End 구간 양끝</p>
                  )}
                </div>
                {view.failed && <button className="btn" disabled={blocked} onClick={view.retry}>화면 다시 읽기</button>}
                {editing ? (
                  <>
                    <button className="btn" data-note="cancel" disabled={!!busy}
                      onClick={() => select(note ?? filtered[0], true)}>작성 취소</button>
                    <button className="btn primary" data-note="save" disabled={!canSave} onClick={() => write('save')}>
                      {note ? '수정 저장' : '메모 등록'}
                    </button>
                  </>
                ) : note && current && source && (
                  <>
                    <button className="btn" data-note="edit" disabled={blocked}
                      onClick={() => {
                        focus.current = 'textarea'
                        change({ editing: true })
                      }}>
                      <Pencil size={15} />수정
                    </button>
                    {note.status !== 'open' && (
                      <button className="btn" data-note="reopen" disabled={blocked || !ready} onClick={() => write('reopen')}>
                        <RotateCcw size={15} />다시 열기
                      </button>
                    )}
                    {note.status !== 'done' && (
                      <button className="btn primary" data-note="resolve" disabled={blocked || !ready} onClick={() => write('resolve')}>
                        <Check size={15} />{note.status === 'recheck' ? '현재판에서 해결' : '해결'}
                      </button>
                    )}
                  </>
                )}
              </footer>
            </section>
          </div>
        )}
      </div>
    </dialog>
  )
}

export function ReviewNotes({ frame, seek }: Props) {
  const { query, rev, busy, dirty, flags } = useSession()
  const trigger = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const [opened, setOpened] = useState<{ frame: number; query: typeof query }>()
  const blocked = dirty || !rev

  useEffect(() => {
    if (opened && opened.query !== query) setOpened(undefined)
    if (!opened && !busy && restoreFocus.current) {
      trigger.current?.focus({ preventScroll: true })
      restoreFocus.current = false
    }
  }, [opened, query, busy])

  return (
    <>
      <button className="btn" ref={trigger} data-note="open" aria-haspopup="dialog" disabled={!!busy || blocked}
        onKeyDown={(e) => { if (e.code === 'Space') e.stopPropagation() }}
        onClick={() => {
          if (flags.current.busy || flags.current.dirty || !rev) return
          trigger.current?.focus({ preventScroll: true })
          seek(frame)
          setOpened({ frame, query })
        }}>
        <MessageSquareText size={15} />검토 메모
      </button>
      {blocked && !opened && <p className="p-warn" data-note="error">{saveFirst}</p>}
      {opened?.query === query && createPortal(
        <NoteWindow frame={opened.frame} seek={seek} close={() => {
          restoreFocus.current = true
          setOpened(undefined)
        }} />,
        document.body
      )}
    </>
  )
}
