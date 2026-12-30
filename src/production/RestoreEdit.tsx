import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, RefreshCw, RotateCcw, SkipBack, SkipForward, Undo2, X } from 'lucide-react'
import { errorText } from '../model'
import { Busy, IconButton, Modal } from '../ui'
import { useStudio } from '../workbench'
import { advance } from './frames'
import { stamp } from './production'
import { useSession, type Query } from './session'
import { runTimeline, type Assembly } from './timeline'
import './restore-edit.css'

const scopes = ['all', 'picture', 'sound', 'captions'] as const
type Scope = (typeof scopes)[number]
const labels = { all: '전체 편집', picture: '화면 효과', sound: '대사와 소리', captions: '자막' }
const description = {
  all: '컷 순서와 길이, 효과, 소리, 자막과 출력 설정을 모두 가져옵니다.',
  picture: '화면 키프레임, 페이드와 겹침 영상을 가져옵니다. 대사와 소리, 자막은 유지합니다.',
  sound: '대본, 교체 음성, 추가 음원과 각 음량, 소리 페이드를 가져옵니다. 화면 효과와 자막은 유지합니다.',
  captions: '세 언어 문구, 독립 자막의 내용과 길이, 영상에 새기기 설정을 가져옵니다. 화면 효과와 대사, 소리는 유지합니다.',
}
const metrics = {
  clips: '컷 수', frames: '길이 (프레임)', keys: '화면 키프레임', overlays: '겹침 영상',
  patches: '교체 음성', cues: '자막 구간', burn: '자막 새기기',
}
type Stats = Record<Exclude<keyof typeof metrics, 'burn'>, number> & { burn: boolean }
type Row = { id: number; rev: number; hash: string; stamp: string; time: number; frames: number }
type Options = {
  items: Row[]
  current: Stats
  undo: { id: number; rev: number; stamp: string; stats: Stats } | null
}
type Preview = {
  before: Stats
  after: Stats
  source: Stats
  available: Scope[]
  compatible: boolean
  image: string
  index: number
  result: string
}
type Saved = { rev: number; timeline: Assembly; backupFailed: boolean }
type List = { query: Query; rev: number; data?: Options; error?: string }
type Props = { frame: number; seek: (index: number) => void }
const date = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'medium' })
const count = (n: number) => n.toLocaleString('ko-KR')
const format = (n: number | boolean) => typeof n === 'boolean' ? (n ? '켜짐' : '꺼짐') : count(n)
const summary = (stats: Stats) => count(stats.clips) + '컷 · ' + count(stats.frames) + '프레임'
const fields = Object.keys(metrics) as (keyof Stats)[]
const validStats = (s: Stats) => s && fields.every((key) =>
  key === 'burn' ? typeof s.burn === 'boolean' : Number.isSafeInteger(s[key]) && s[key] >= 0)
const saveFirst = '편집을 먼저 저장하거나 변경을 취소한 뒤 복원하세요.'

function checkOptions(data: Options) {
  const { items, current, undo } = data
  if (!validStats(current) || !Array.isArray(items) || items.some((item) =>
    !item || !Number.isSafeInteger(item.id) || !Number.isSafeInteger(item.rev) ||
    typeof item.stamp !== 'string' || !item.stamp || typeof item.hash !== 'string' || !item.hash ||
    !Number.isSafeInteger(item.frames) || item.frames < 1 || !Number.isFinite(new Date(item.time).getTime())
  ) || new Set(items.map((item) => item.id)).size !== items.length ||
    (undo && (!Number.isSafeInteger(undo.id) || !Number.isSafeInteger(undo.rev) || !undo.stamp || !validStats(undo.stats))))
    throw Error('복원 기록을 확인할 수 없습니다. 목록을 다시 읽으세요.')
  return data
}

function usePreview(row: Row | undefined, scope: Scope, index: number, current: Stats) {
  const { query, rev } = useSession()
  const [attempt, retry] = useState(0)
  const target = useMemo(() => ({ row, scope, index, rev, attempt }), [row, scope, index, rev, attempt])
  const [state, setState] = useState<{ target: typeof target; data?: Preview; loaded?: boolean; error?: string }>()
  const pending = useRef(Promise.resolve())

  useLayoutEffect(() => {
    if (!row || index < 0) return
    let live = true
    const timer = window.setTimeout(() => {
      pending.current = pending.current.then(async () => {
        if (!live) return
        try {
          const { id, hash, stamp } = row
          const data = await runTimeline<Preview>(query, 'restore_preview', { rev, id, hash, stamp, scope, index })
          if (!live) return
          if (data.index !== index || !data.image?.startsWith('data:image/') || typeof data.result !== 'string' || !data.result ||
            !validStats(data.before) || !validStats(data.after) || !validStats(data.source) ||
            data.source.frames !== row.frames || fields.some((k) => data.before[k] !== current[k]) ||
            typeof data.compatible !== 'boolean' || !Array.isArray(data.available) ||
            !data.available.includes(scope) || (scope !== 'all' && !data.compatible))
            throw Error('선택한 발행본과 복원 범위를 확인할 수 없습니다.')
          setState({ target, data })
        } catch (e) {
          if (live) setState({ target, error: errorText(e) || '미리보기를 읽지 못했습니다.' })
        }
      })
    }, 80)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [query, row, scope, index, rev, current, target])

  // 연속 탐색과 같은 번호로의 재방문에서도 해당 요청의 이미지가 열린 뒤에만 승인한다.
  const shown = state?.target === target ? state : undefined
  function loaded(ok: boolean) {
    setState((v) => v?.target !== target ? v : ok ? { ...v, loaded: true }
      : { target, error: '선택한 발행본의 화면을 표시할 수 없습니다.' })
  }
  const choices = state?.target.row === row ? state?.data : undefined
  return { shown, choices, loaded, retry: () => retry((n) => n + 1) }
}

function RestoreBody({ data, done }: { data: Options; done: () => void }) {
  const { query, rev, job, busy, dirty, flags, acceptRestored } = useSession()
  const { notice } = useStudio()
  const { items, current, undo } = data
  const [row, choose] = useState<Row | undefined>(items[0])
  const [scope, setScope] = useState<Scope>('all')
  const [position, setPosition] = useState('0')
  const last = (row?.frames ?? 0) - 1
  const index = /^\d+$/.test(position) && Number(position) <= last ? Number(position) : -1
  const { shown, choices, loaded, retry } = usePreview(row, scope, index, current)
  const preview = shown?.data
  const [error, fail] = useState('')
  const [selection, ask] = useState<Preview | 'undo'>()
  const reverting = selection === 'undo'
  const ready = !!preview && !!shown.loaded && !error
  const confirming = reverting ? !!undo : ready && selection === preview
  const blocked = !!busy || dirty || !!error
  const live = useRef(true)
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  function move(n: number) {
    setPosition(String(Math.max(0, Math.min(last, n))))
  }

  function keys(e: KeyboardEvent) {
    if (!row || confirming || blocked || e.nativeEvent.isComposing || e.metaKey || e.altKey || e.ctrlKey ||
      (e.target instanceof Element && e.target.closest('select, input[type=number]'))) return
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      move(e.key === 'Home' ? 0 : last)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      move(advance(Math.max(0, index), row.frames, e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey))
    }
  }

  function confirm() {
    if (!confirming || blocked || flags.current.busy || flags.current.dirty || !live.current) return
    void job(reverting ? '복원 직전 편집 저장 중' : '새 편집판 저장 중', async () => {
      try {
        let saved: Saved
        if (reverting && undo) {
          saved = await runTimeline<Saved>(query, 'undo_restore', { rev, id: undo.id, stamp: undo.stamp, approved: true })
        } else if (row && ready && selection === preview) {
          saved = await runTimeline<Saved>(query, 'restore_edit', {
            rev, id: row.id, hash: row.hash, stamp: row.stamp, scope, result: preview.result, approved: true,
          })
        } else return
        if (!live.current) return
        if (!acceptRestored(rev, saved)) throw Error('편집판이 바뀌었습니다. 저장된 편집을 다시 여세요.')
        done()
        notice((reverting ? '복원 직전 편집' : labels[scope]) + ' · ' + saved.rev + '판으로 저장했습니다.' +
          (saved.backupFailed ? ' 자동 백업 경로를 확인하세요.' : ''), saved.backupFailed)
      } catch (e) {
        if (!live.current) return
        ask(undefined)
        fail(errorText(e) || '저장 상태를 확인할 수 없습니다. 목록을 다시 읽으세요.')
      }
    })
  }

  const issue = error || (row && index < 0 ? '0~' + last + ' 사이의 프레임 번호를 입력하세요.' : shown?.error)
  const after = reverting ? undo?.stats : preview?.after
  return (
    <>
      <div className="dialog-main restore-main" onKeyDown={keys} inert={!!confirming || !!busy}>
        {row ? (
          <>
            <div className="row restore-choice">
              <label htmlFor="restore-source">발행본</label>
              <select
                id="restore-source" data-restore="select" className="grow" value={row.id}
                disabled={blocked || !!confirming}
                onChange={(e) => {
                  const next = items.find((item) => item.id === Number(e.target.value))
                  if (!next || next === row) return
                  choose(next)
                  setScope('all')
                  setPosition('0')
                  ask(undefined)
                }}
              >
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.rev}판 · 기록 #{item.id} · {date.format(item.time)} · {count(item.frames)}프레임 · {stamp(item.frames)}
                  </option>
                ))}
              </select>
              <span className="mono muted" title={row.hash}>MP4 {row.hash.slice(0, 16)}…</span>
            </div>
            <div className="restore-columns">
              <div className="restore-monitor">
                <div className="row between">
                  <strong>선택한 {row.rev}판의 실제 출력 영상</strong>
                  <span className="muted">발행 당시 원본 · 24fps</span>
                </div>
                <div className="restore-screen" aria-busy={!issue && !ready}>
                  {preview && !error && (
                    <img
                      key={row.id + '/' + scope + '/' + index}
                      src={preview.image} alt={row.rev + '판 ' + index + '번 프레임'}
                      hidden={!ready} data-restore={ready ? 'preview' : undefined}
                      data-index={index} data-scope={scope}
                      onLoad={() => loaded(true)} onError={() => loaded(false)}
                    />
                  )}
                  {issue ? (
                    <div className="empty">
                      <p role="alert" className="error" data-restore="error">{issue}</p>
                      {shown?.error && !error && (
                        <button className="btn" onClick={retry}><RefreshCw size={15} />미리보기 다시 읽기</button>
                      )}
                    </div>
                  ) : !ready && <Busy>발행본과 편집 설정 확인 중</Busy>}
                </div>
                <div className="row restore-transport">
                  <IconButton label="첫 프레임" disabled={index <= 0} onClick={() => move(0)}><SkipBack /></IconButton>
                  <IconButton label="이전 프레임" disabled={index <= 0} onClick={() => move(index - 1)}><ChevronLeft /></IconButton>
                  <input type="range" min={0} max={last} value={Math.max(0, index)} aria-label="발행본 탐색"
                    aria-valuetext={index < 0 ? '번호 확인' : stamp(index)}
                    onChange={(e) => move(e.currentTarget.valueAsNumber)} />
                  <IconButton label="다음 프레임" disabled={index === last} onClick={() => move(index + 1)}><ChevronRight /></IconButton>
                  <IconButton label="마지막 프레임" disabled={index === last} onClick={() => move(last)}><SkipForward /></IconButton>
                  <input type="number" aria-label="프레임 번호" data-restore="index" min={0} max={last}
                    value={position} aria-invalid={index < 0} onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setPosition(e.currentTarget.value)} />
                </div>
                <div className="row between muted">
                  <span className="mono">{index < 0 ? '번호 확인' : stamp(index)} / {stamp(row.frames)}</span>
                  <span>← → 한 프레임 · Home / End 처음과 끝</span>
                </div>
              </div>
              <div className="restore-settings">
                <div className="row between">
                  <strong>복원 범위</strong>
                  <span className="muted">{choices && (choices.compatible ? '컷 구성 일치 · 변경된 범위만 선택 가능' : '컷 구성이 달라 전체 편집만 가능')}</span>
                </div>
                <div className="restore-scopes" role="group" aria-label="복원 범위">
                  {scopes.map((key) => (
                    <button key={key} className="btn" data-restore={key} aria-pressed={key === scope}
                      disabled={blocked || !!confirming || (shown?.error ? key !== 'all'
                        : !choices?.available.includes(key) || (key !== 'all' && !choices.compatible))}
                      onClick={() => {
                        if (key !== scope) setScope(key)
                        else if (shown?.error) retry()
                        ask(undefined)
                      }}>
                      {labels[key]}
                    </button>
                  ))}
                </div>
                <p className="restore-note">{description[scope]}</p>
                <table className="restore-stats" aria-label="편집 설정 비교">
                  <thead><tr><th>편집 항목</th><th>현재 {rev}판</th><th>발행 {row.rev}판</th><th>복원 후</th></tr></thead>
                  <tbody>
                    {fields.map((key) => (
                      <tr key={key}>
                        <th scope="row">{metrics[key]}</th>
                        <td>{format(current[key])}</td>
                        <td>{ready ? format(preview.source[key]) : '·'}</td>
                        <td className={ready && current[key] !== preview.after[key] ? 'changed' : ''}>
                          {ready ? format(preview.after[key]) : '·'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : (
          <div className="empty restore-empty">
            {error ? <p role="alert" className="error" data-restore="error">{error}</p> : (
              <>
                <strong data-restore="empty">복원할 이전 발행본이 없습니다.</strong>
                <p>현재 편집과 내용이 다르고 편집 기록이 남아 있는 같은 크기의 최종본이 필요합니다.</p>
              </>
            )}
          </div>
        )}
      </div>
      <footer className="dialog-footer row">
        <div className="grow">
          {undo && <strong>복원 직전 {undo.rev}판 · {summary(undo.stats)}</strong>}
          <p className="muted">기존 발행본과 검수 잠금은 유지합니다. 출력과 납품은 별도로 진행하세요.</p>
        </div>
        {undo && (
          <button className="btn large" data-restore="undo" aria-haspopup="dialog" disabled={blocked}
            onClick={(e) => { e.currentTarget.focus(); ask('undo') }}>
            <Undo2 size={16} />복원 직전으로
          </button>
        )}
        <button className="btn primary large" data-restore="apply" aria-haspopup="dialog" disabled={!ready || blocked}
          onClick={(e) => { e.currentTarget.focus(); ask(preview) }}>
          <RotateCcw size={16} />새 판으로 복원
        </button>
      </footer>
      {confirming && after && (
        <Modal title={reverting ? '복원 직전 편집으로 돌아갈까요?' : '새 판으로 복원할까요?'}
          close={() => ask(undefined)} lock={!!busy}>
          <div className="dialog-main">
            <strong>{reverting && undo ? '복원 직전 ' + undo.rev + '판 · 복원 기록 #' + undo.id
              : row && row.rev + '판 · 발행 기록 #' + row.id + ' · ' + labels[scope]}</strong>
            <p>{reverting ? '직전 타임라인 전체를 새 편집판으로 저장합니다.' : description[scope]}</p>
            <div className="restore-confirm">
              <div className="row between">현재 {rev}판<strong>{summary(current)}</strong></div>
              <div className="row between">저장 후<strong>{summary(after)}</strong></div>
            </div>
            <p className="muted note">현재 납품 표시가 초기화됩니다. 기존 파일과 발행 기록은 유지하며 출력이나 납품은 실행하지 않습니다.</p>
          </div>
          <footer className="dialog-footer row">
            {busy ? <Busy>{busy}</Busy> : (
              <>
                <button className="btn" data-restore="cancel" data-autofocus onClick={() => ask(undefined)}>취소</button>
                <button className="btn primary" data-restore="confirm" disabled={blocked} onClick={confirm}>
                  {reverting ? '직전 편집으로 복귀' : '복원 확정'}
                </button>
              </>
            )}
          </footer>
        </Modal>
      )}
    </>
  )
}

export function RestoreEdit({ frame, seek }: Props) {
  const { query, rev, dirty, busy } = useSession()
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const restoreFocus = useRef(false)
  const [list, setList] = useState<List>()
  const open = !!list
  const blocked = dirty || !rev
  const error = blocked ? saveFirst : list && (list.query !== query || list.rev !== rev)
    ? '편집판이 바뀌었습니다. 목록을 다시 읽으세요.' : list?.error
  const data = error ? undefined : list?.data

  useLayoutEffect(() => {
    if (!open) return
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [open])
  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    const initial = node.querySelector<HTMLElement>('select, [data-restore="undo"]') ??
      node.querySelector<HTMLElement>('[data-restore="close"]')
    initial?.focus({ preventScroll: true })
  }, [open, data, error])
  useEffect(() => {
    if (!open && !busy && restoreFocus.current) {
      trigger.current?.focus({ preventScroll: true })
      restoreFocus.current = false
    }
  }, [open, busy])

  function load() {
    if (blocked || busy) return
    if (!open) seek(frame)
    const request = { rev, query }
    setList(request)
    void runTimeline<Options>(query, 'restore_options', { rev }).then(checkOptions).then(
      (data) => setList((v) => v === request ? { ...request, data } : v),
      (e) => setList((v) => v === request ? { ...request, error: errorText(e) || '목록을 읽지 못했습니다.' } : v)
    )
  }
  function close() {
    restoreFocus.current = true
    setList(undefined)
  }
  return (
    <>
      <button className="btn" ref={trigger} data-restore="open" aria-haspopup="dialog"
        disabled={blocked || !!busy} onClick={load}
        onKeyDown={(e) => { if (e.code === 'Space') e.stopPropagation() }}>
        <RotateCcw size={15} />이전 편집 복원
      </button>
      {blocked && !open && <p className="p-warn" data-restore="error">{saveFirst}</p>}
      {open && createPortal(
        <dialog ref={dialog} className="modal restore-edit" aria-labelledby="restore-title"
          onCancel={(e) => {
            e.preventDefault()
            if (e.target === e.currentTarget && !busy) close()
          }}>
          <div className="dialog-shell">
            <header className="dialog-head row">
              <h2 id="restore-title">이전 편집 복원</h2>
              <span className="muted grow">같은 회차 · 같은 화면 크기 · 현재 {rev}판</span>
              <button className="btn" data-restore="reload" disabled={!!busy || blocked} onClick={load}>
                <RefreshCw size={15} />목록 다시 읽기
              </button>
              <IconButton label="복원 닫기" data-restore="close" disabled={!!busy} onClick={close}><X /></IconButton>
            </header>
            {data ? (
              <RestoreBody data={data} done={() => { seek(0); close() }} />
            ) : (
              <div className="empty restore-empty">
                {error ? <p role="alert" className="error" data-restore="error">{error}</p>
                  : <Busy>이전 편집 기록 확인 중</Busy>}
              </div>
            )}
          </div>
        </dialog>,
        document.body
      )}
    </>
  )
}
