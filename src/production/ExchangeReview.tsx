import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, Download, RefreshCw, X } from 'lucide-react'
import { errorText } from '../model'
import { Busy, IconButton } from '../ui'
import { pad, stamp } from './production'
import { useSession } from './session'
import { runTimeline } from './timeline'
import './exchange-review.css'

const picture = {
  position: '위치', scale: '배율', rotation: '회전', opacity: '불투명도',
  speed: '가변 속도', fade: '화면 페이드', overlay: '겹침 영상', burn: '입힌 자막',
}
const sound = {
  mute: '원음 음소거', volume: '원음 음량', added: '추가 음향', patch: '발음 교체', fade: '음향 페이드',
}
const languages = { ko: '한국어', en: '영어', ja: '일본어' }
const filters = { all: '전체', picture: '화면', sound: '소리', captions: '자막' }
type Filter = keyof typeof filters
type Lang = keyof typeof languages
type Row = {
  cut: number
  start: number
  end: number
  picture: (keyof typeof picture)[]
  sound: (keyof typeof sound)[]
  languages: Lang[]
  fit: boolean
}
type Report = {
  frames: number
  clips: number
  sources: number
  width: number
  height: number
  burn: boolean
  languages: Lang[]
  picture: number
  sound: number
  captions: number
  fit: number
  rows: Row[]
}
type Inspection = {
  rev: number
  report: Report
  token: string
  screenToken: string | null
  final: { id: number; rev: number; hash: string } | null
  unavailable: 'missing' | 'damaged' | null
}
type Props = { close: () => void; seek: (n: number) => void; confirm: (token: string) => void }

const filterKeys = Object.keys(filters) as Filter[]
const count = (n: number) => n.toLocaleString('ko-KR')
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const present = (v: unknown) => typeof v === 'string' && !!v.trim()
const malformed = '점검 결과와 편집판을 대조할 수 없습니다. 다시 점검하세요.'

function ordered(items: string[], labels: Record<string, string>) {
  if (!Array.isArray(items)) return false
  const order = Object.keys(labels)
  return items.every((key, i) => typeof key === 'string' && Object.hasOwn(labels, key) &&
    (i === 0 || order.indexOf(items[i - 1]) < order.indexOf(key)))
}

function checked(data: Inspection, rev: number) {
  const { token, screenToken, final, unavailable, report } = data
  if (data.rev !== rev || !present(token) || !report) throw Error(malformed)
  if (unavailable === null) {
    if (!final || !positive(final.id) || !positive(final.rev) || !present(final.hash) ||
      !present(screenToken) || token === screenToken) throw Error(malformed)
  } else if ((unavailable !== 'missing' && unavailable !== 'damaged') || final !== null || screenToken !== null)
    throw Error(malformed)

  const { rows, clips, frames, width, height, sources, burn } = report
  if (![clips, frames, width, height, sources].every(positive) || typeof burn !== 'boolean' ||
    !Array.isArray(rows) || rows.length !== clips || !ordered(report.languages, languages)) throw Error(malformed)

  // 컷마다 한 번씩만 집계한다. 원본 크기 차이는 화면 처리 수에 넣지 않는다.
  let next = 0, effects = 0, audio = 0, captions = 0, fit = 0
  const used = new Set<Lang>()
  for (const [i, row] of rows.entries()) {
    if (!row || row.cut !== i + 1 || row.start !== next || !Number.isSafeInteger(row.end) ||
      row.end < next || row.end >= frames || typeof row.fit !== 'boolean' ||
      !ordered(row.picture, picture) || !ordered(row.sound, sound) || !ordered(row.languages, languages) ||
      row.picture.includes('burn') !== (burn && row.languages.length > 0) ||
      (row.sound.includes('mute') && row.sound.includes('volume'))) throw Error(malformed)
    next = row.end + 1
    if (row.picture.length) effects++
    if (row.sound.length) audio++
    if (row.languages.length) captions++
    if (row.fit) fit++
    for (const lang of row.languages) used.add(lang)
  }
  if (next !== frames || effects !== report.picture || audio !== report.sound ||
    captions !== report.captions || fit !== report.fit || report.languages.length !== used.size ||
    report.languages.some((lang) => !used.has(lang))) throw Error(malformed)
  return data
}

function CutList({ report, jump }: { report: Report; jump: (start: number) => void }) {
  const [filter, choose] = useState<Filter>('all')
  const rows = filter === 'all' ? report.rows
    : report.rows.filter((row) => (filter === 'captions' ? row.languages : row[filter]).length > 0)

  function filterKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
    const index = buttons.indexOf(e.target as HTMLButtonElement)
    const next = (index + (e.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length
    choose(filterKeys[next])
    buttons[next].focus()
  }

  function rowKeys(e: KeyboardEvent<HTMLDivElement>) {
    if (!(e.target instanceof HTMLButtonElement) ||
      !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const page = Math.max(1, Math.floor(e.currentTarget.clientHeight / e.target.offsetHeight) - 1)
    const buttons = e.currentTarget.querySelectorAll('button')
    const index = Array.from(buttons).indexOf(e.target)
    const target: Record<string, number> = {
      ArrowUp: index - 1, ArrowDown: index + 1, PageUp: index - page, PageDown: index + page,
      Home: 0, End: buttons.length - 1,
    }
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, target[e.key]))]
    next.focus({ preventScroll: true })
    next.scrollIntoView({ block: 'nearest' })
  }

  return (
    <section className="handoff-cuts" aria-label="컷별 인계 점검">
      <dl className="handoff-summary">
        <div>
          <dt>전체 길이 · 24fps</dt>
          <dd><strong className="mono" title="분, 초, 프레임">{stamp(report.frames)}</strong> {count(report.frames)}프레임</dd>
        </div>
        <div>
          <dt>원본 테이크</dt>
          <dd><strong>{count(report.sources)}개</strong> 겹침 포함</dd>
        </div>
        <div>
          <dt>화면 맞춤 · 효과와 별도</dt>
          <dd><strong>{count(report.fit)}컷</strong> 크기 다름</dd>
        </div>
        <div>
          <dt>언어별 SRT</dt>
          <dd>{report.languages.map((key) => languages[key]).join(' · ') || '자막 없음'}</dd>
        </div>
      </dl>
      <div className="handoff-filters" role="group" aria-label="컷 필터" onKeyDown={filterKeyDown}>
        {filterKeys.map((key) => (
          <button key={key} type="button" className="btn" data-handoff="filter" data-filter={key}
            aria-pressed={filter === key} onClick={() => choose(key)}>
            {filters[key]} <b>{count(key === 'all' ? report.clips : report[key])}컷</b>
          </button>
        ))}
      </div>
      <div key={filter} className="handoff-list" onKeyDown={rowKeys}>
        <div className="handoff-columns handoff-head" aria-hidden="true">
          <span>컷</span><span>시작 ~ 끝</span><span>화면 처리</span>
          <span>혼합 음향</span><span>자막</span><span>맞춤</span>
        </div>
        {rows.map((row, index) => {
          const effects = row.picture.map((key) => picture[key]).join(' · ')
          const mix = row.sound.map((key) => sound[key]).join(' · ')
          const captions = row.languages.map((key) => languages[key]).join(' · ')
          return (
            <button type="button" className="handoff-columns handoff-row" key={row.cut}
              data-handoff="row" data-cut={row.cut} data-start={row.start}
              tabIndex={index === 0 ? 0 : -1} onClick={() => jump(row.start)}
              title={row.cut + '번 컷 시작으로 이동 · ' + stamp(row.start)}
              aria-label={row.cut + '번 컷, ' + row.start + '번부터 ' + row.end + '번까지, 화면 ' +
                (effects || '처리 없음') + ', 소리 ' + (mix || '설정 없음') + ', 자막 ' +
                (captions || '없음') + (row.fit ? ', 화면 맞춤 필요' : '') + ', 시작으로 이동'}>
              <b>{pad(row.cut)}</b>
              <span className="mono">{row.start} ~ {row.end}</span>
              <span className={effects ? undefined : 'muted'}>{effects || '없음'}</span>
              <span className={mix ? undefined : 'muted'}>{mix || '없음'}</span>
              <span className={captions ? undefined : 'muted'} title={captions}>
                {row.languages.map((key) => languages[key][0]).join(' · ') || '없음'}
              </span>
              <span className={row.fit ? undefined : 'muted'}>{row.fit ? '필요' : '동일'}</span>
              <ArrowRight size={15} />
            </button>
          )
        })}
        {!rows.length && <p className="empty muted" role="status">이 필터에 해당하는 컷이 없습니다.</p>}
      </div>
      <div className="row between handoff-hint">
        <span role="status">{filters[filter]} {count(rows.length)}컷 · 편집 설정 기준 · 프레임은 0번부터 양끝 포함</span>
        <span>컷을 선택하면 편집에서 시작 위치로 이동합니다.</span>
      </div>
    </section>
  )
}

function HandoffOptions({ data, include, change }: {
  data: Inspection
  include: boolean
  change: (checked: boolean) => void
}) {
  const { final, report, unavailable } = data
  const burned = report.burn && report.captions > 0
  return (
    <aside className="handoff-options" aria-label="인계 파일과 편집 범위" tabIndex={0}>
      <section>
        <div className="row between">
          <h3>원본 편집본</h3>
          <span className="muted">기본 포함</span>
        </div>
        <p>원본 컷의 순서와 길이를 다시 편집할 수 있습니다. 화면 효과와 겹침 영상은 외부에서 다시 설정하세요.</p>
        <p className="muted">독립 자막, 겹침, 키프레임이나 페이드가 있으면 상세편집.json을 함께 저장합니다.</p>
      </section>
      <section>
        <label className="row">
          <input type="checkbox" data-handoff="include" checked={include} disabled={!final}
            aria-describedby="handoff-screen" onChange={(e) => change(e.target.checked)} />
          <strong>발행 화면도 포함</strong>
          {final && <span className="muted">{final.rev}판 · 발행 #{final.id}</span>}
        </label>
        {final ? (
          <>
            <p id="handoff-screen">최종 MP4를 같은 컷으로 나눕니다. 화면에 합쳐진 효과와 겹침을 따로 수정하거나 잘라낸 원본 구간을 복구할 수 없습니다.</p>
            {burned && <p className="warning">발행 화면에 자막이 입혀져 있습니다. SRT를 다시 얹지 마세요.</p>}
          </>
        ) : (
          <p id="handoff-screen" className="warning">
            {unavailable === 'missing' ? '현재 저장판의 최종 영상이 없습니다.' : '최종 영상이나 발행 파일이 손상되어 확인할 수 없습니다.'}
            {' '}원본 편집본만 내보낼 수 있습니다.
          </p>
        )}
      </section>
      <section>
        <div className="row between">
          <h3>소리와 자막</h3>
          <span className="muted">자막 입히기 {report.burn ? '켬' : '끔'}</span>
        </div>
        <p>두 편집본 모두 편집음성.wav 한 트랙(48kHz)을 씁니다. 원음과 추가 음향, 교체 음성을 따로 조절할 수 없습니다.</p>
        <p className="muted">{report.captions
          ? '원본 편집본에는 자막이 입혀지지 않습니다. 필요한 언어의 SRT를 따로 불러오세요.'
          : '자막이 없어 SRT 파일은 만들지 않습니다.'}</p>
      </section>
      <section>
        <h3>파일 경로와 이동</h3>
        <dl>
          <div><dt>절대 경로</dt><dd>편집.otio · 편집.fcpxml{include && ' · 발행화면.fcpxml'}</dd></div>
          <div><dt>상대 경로</dt><dd>이동용.otio{include && ' · 발행화면.otio'}</dd></div>
        </dl>
        <p>영상을 복사하지 않고 연결합니다. 다른 곳에서 열려면 회차 폴더를 통째로 옮기고 상대 경로 파일을 사용하세요.</p>
      </section>
    </aside>
  )
}

export function ExchangeReview({ close, seek, confirm }: Props) {
  const { rev, query, dirty, busy, flags } = useSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const finished = useRef(false)
  const [request, retry] = useState({ rev, query })
  const [result, setResult] = useState<{ request: typeof request; data?: Inspection; error?: string }>()
  const [include, setInclude] = useState(false)
  const blocked = dirty || !positive(rev) ? '타임라인을 저장한 뒤 인계를 다시 점검하세요.'
    : request.rev !== rev || request.query !== query ? '회차나 저장판이 바뀌었습니다. 현재 편집을 다시 점검하세요.' : ''
  const shown = !blocked && !busy && result?.request === request ? result : undefined
  const data = shown?.data
  const error = blocked || shown?.error
  const token = include ? data?.screenToken : data?.token

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  useLayoutEffect(() => {
    setInclude(false)
    setResult(undefined)
    if (blocked || busy) return
    let active = true
    void runTimeline<Inspection>(request.query, 'inspect_exchange', { rev: request.rev })
      .then((value) => checked(value, request.rev))
      .then(
        (value) => {
          if (active && !finished.current) setResult({ request, data: value })
        },
        (e) => {
          if (active && !finished.current)
            setResult({ request, error: errorText(e) || '인계 정보를 읽지 못했습니다. 다시 점검하세요.' })
        }
      )
    return () => { active = false }
  }, [request, blocked, busy])

  function cancel() {
    if (finished.current) return
    finished.current = true
    close()
  }

  function canAct() {
    return data && data.rev === rev && !finished.current && !flags.current.busy && !flags.current.dirty
  }

  function submit() {
    if (!canAct() || !token) return
    finished.current = true
    confirm(token)
  }

  function keyboard(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return
    if (e.key === 'Escape') {
      e.preventDefault()
      cancel()
    } else if (e.key === 'Enter' && e.repeat) {
      e.preventDefault()
    } else if (e.key === 'Tab') {
      const controls = e.currentTarget.querySelectorAll<HTMLElement>(
        'button:enabled:not([tabindex="-1"]),input:enabled,[tabindex="0"]'
      )
      const first = controls[0], last = controls[controls.length - 1]
      if (e.target === (e.shiftKey ? first : last)) {
        e.preventDefault()
        const next = e.shiftKey ? last : first
        next?.focus()
      }
    }
  }

  return createPortal(
    <dialog ref={dialog} className="modal exchange-review" aria-labelledby="handoff-title"
      onKeyDown={keyboard} onCancel={(e) => { e.preventDefault(); cancel() }}>
      <div className="dialog-shell">
        <header className="dialog-head row">
          <h2 id="handoff-title">외부 편집 인계 점검</h2>
          <span className="muted grow">OTIO · FCPXML</span>
          {data && <span>저장 {data.rev}판 · {count(data.report.clips)}컷 · {data.report.width} × {data.report.height}</span>}
          <IconButton data-handoff="close" label="인계 점검 닫기" onClick={cancel}><X /></IconButton>
        </header>
        {data ? (
          <div className="handoff-content" data-handoff="ready" data-clips={data.report.clips}>
            <CutList report={data.report} jump={(start) => {
              if (!canAct()) return
              seek(start)
              cancel()
            }} />
            <HandoffOptions data={data} include={include} change={setInclude} />
          </div>
        ) : (
          <div className="empty handoff-wait">
            {error ? (
              <>
                <p className="error" role="alert" data-handoff="error">{error}</p>
                <button type="button" className="btn" data-handoff="retry" disabled={dirty || !!busy || !positive(rev)}
                  onClick={() => retry({ rev, query })}>
                  <RefreshCw size={15} />다시 점검
                </button>
              </>
            ) : <Busy>{busy || '저장판과 원본, 최종 영상 확인 중'}</Busy>}
          </div>
        )}
        <footer className="dialog-footer row">
          <div className="grow">
            <strong>04_편집에 새 인계 폴더를 만듭니다.</strong>
            <p className="muted">인계점검.json 포함 · 영상 재출력과 외부 전송 없음</p>
          </div>
          <button type="button" className="btn large" onClick={cancel}>취소</button>
          <button type="button" className="btn large primary" data-handoff="submit" disabled={!token} onClick={submit}>
            <Download size={16} />{include ? '두 편집본 내보내기' : '원본 편집본 내보내기'}
          </button>
        </footer>
      </div>
    </dialog>,
    document.body
  )
}
