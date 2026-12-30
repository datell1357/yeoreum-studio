import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  History,
  RefreshCw,
  SkipBack,
  SkipForward,
  Square,
  X,
} from 'lucide-react'
import { basename, errorText } from '../model'
import { Busy, IconButton, Modal } from '../ui'
import { useStudio } from '../workbench'
import { Numeric } from './controls'
import { advance } from './frames'
import { stamp } from './production'
import { useSession } from './session'
import { runTimeline, type Delivery, type Receipt } from './timeline'
import './editions.css'

type Edition = Pick<Receipt, 'rev' | 'hash' | 'time' | 'frames' | 'file'> & { id: number }
type List = { rev: number; rows: Edition[] }
type Props = { frame: number; seek: (frame: number) => void; onDelivered: () => void }
const exportedAt = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'medium' })

async function decoded(src: string) {
  if (!src.startsWith('data:image/')) throw Error('프레임을 읽을 수 없습니다.')
  const image = new Image()
  image.src = src
  try {
    await image.decode()
  } catch {
    throw Error('프레임을 표시할 수 없습니다.')
  }
  return src
}

function useFrames(rev: number, edition: Edition, index: number, hash?: string) {
  const { query } = useSession()
  const [attempt, retry] = useState(0)
  const target = useMemo(() => ({ rev, edition, index, hash, attempt }), [rev, edition, index, hash, attempt])
  const [pair, show] = useState<{
    target: typeof target
    candidate?: string
    current?: string
    error?: string
  }>()
  const pending = useRef(Promise.resolve())
  useEffect(() => {
    let live = true
    // 연속 탐색 중에는 마지막 위치만 읽고, 앞선 추출이 끝난 뒤 다음 파일을 연다.
    const timer = window.setTimeout(() => {
      pending.current = pending.current.then(async () => {
        if (!live) return
        let candidate: string | undefined
        try {
          const { rev, edition, index, hash } = target
          candidate = await runTimeline<string>(query, 'edition_frame', {
            rev,
            id: edition.id,
            hash: edition.hash,
            index,
          }).then(decoded)
          if (!live) return
          const current = hash
            ? await runTimeline<string>(query, 'still', { key: 'final', hash, index, small: false }).then(decoded)
            : undefined
          if (live) show({ target, candidate, current })
        } catch (e) {
          const source = candidate ? '현재 출력본' : '선택한 출력본'
          if (live) show({ target, candidate, error: source + ' · ' + errorText(e) })
        }
      })
    }, 80)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, target])
  // 새 시점이 표시되는 첫 렌더부터 이전 이미지와 승인을 함께 무효화한다.
  return { pair: pair?.target === target ? pair : undefined, reload: () => retry((n) => n + 1) }
}

function Compare({
  list,
  frame,
  delivered,
}: {
  list: List
  frame: number
  delivered: (index: number) => void
}) {
  const { delivery, busy, saveNow, job, query, setDelivery } = useSession()
  const { notice } = useStudio()
  const [edition, choose] = useState(list.rows[0])
  const [position, setPosition] = useState(frame)
  const [running, setRunning] = useState<'copy' | 'stop'>()
  const [error, fail] = useState('')
  const { final } = delivery
  const last = edition.frames - 1
  const index = Math.min(position, last)
  const { pair, reload } = useFrames(list.rev, edition, index, final?.hash)
  const [selection, ask] = useState<typeof pair>()
  const confirming = !!selection && selection === pair
  const ready = !!pair?.candidate && (!final || !!pair.current)
  const same = final && final.hash === edition.hash

  function move(next: number) {
    setPosition(next)
    fail('')
  }

  function keys(e: KeyboardEvent) {
    if (confirming || busy || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.target instanceof Element && e.target.closest('select, input[type=number]')) return
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      move(e.key === 'Home' ? 0 : last)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      move(advance(index, edition.frames, e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey))
    }
  }

  function confirm() {
    if (!confirming || !ready || busy) return
    void job('선택한 출력본 납품 중', async () => {
      fail('')
      try {
        const rev = await saveNow()
        if (rev !== list.rev) throw Error('편집판이 바뀌었습니다. 이전 출력본을 다시 여세요.')
        setRunning('copy')
        const data = await runTimeline<Delivery>(query, 'redeliver', {
          rev,
          id: edition.id,
          hash: edition.hash,
          approved: true,
        })
        const origin = data.final?.origin
        if (
          !origin ||
          origin.id !== edition.id ||
          origin.rev !== edition.rev ||
          origin.hash !== edition.hash ||
          data.final?.hash !== edition.hash
        )
          throw Error('원본 기록과 납품본의 지문을 확인할 수 없습니다. 출력 내역을 확인하세요.')
        setDelivery(data)
        delivered(index)
        notice('원본 ' + origin.rev + '판과 지문이 같은 최종 영상을 저장했습니다.')
      } catch (e) {
        fail(errorText(e))
        ask(undefined)
        reload()
      } finally {
        setRunning(undefined)
      }
    })
  }

  function stop() {
    if (!busy || running !== 'copy') return
    setRunning('stop')
    runTimeline(query, 'stop').catch((e) => {
      setRunning('copy')
      fail(errorText(e))
    })
  }

  return (
    <>
      <div className="dialog-main edition-main" onKeyDown={keys} inert={confirming || !!busy}>
        <div className="row edition-choice">
          <label htmlFor="edition-choice">비교할 출력본</label>
          <select
            id="edition-choice"
            className="grow"
            data-editions="choose"
            value={edition.id}
            disabled={!!busy}
            title={edition.file}
            onChange={(e) => {
              const next = list.rows.find((item) => item.id === Number(e.target.value))
              if (!next) return
              choose(next)
              fail('')
            }}
          >
            {list.rows.map((item) => (
              <option key={item.id} value={item.id}>
                {item.rev}판 · {exportedAt.format(item.time)} · {stamp(item.frames)} ·{' '}
                {item.hash.slice(0, 12)} · 기록 #{item.id}
              </option>
            ))}
          </select>
          <span className="muted">길이 {edition.frames.toLocaleString('ko-KR')}프레임 · 24fps</span>
        </div>
        <div className="edition-pair" aria-busy={!pair}>
          <figure>
            <figcaption className="row between">
              <strong>현재 출력본{final && ' · ' + final.rev + '판'}</strong>
              {final && (
                <span className="mono" title={final.hash}>
                  SHA-256 {final.hash.slice(0, 16)}…
                </span>
              )}
            </figcaption>
            <div className="edition-screen">
              {!final ? (
                <p>
                  현재 출력본이 없습니다.
                  <br />
                  선택한 출력본만 확인할 수 있습니다.
                </p>
              ) : pair?.current ? (
                <img
                  data-editions="current"
                  data-index={index}
                  src={pair.current}
                  alt={'현재 출력본 ' + stamp(index)}
                />
              ) : pair?.error ? (
                '비교할 수 없음'
              ) : (
                <Busy>현재 화면 준비 중</Busy>
              )}
            </div>
          </figure>
          <figure>
            <figcaption className="row between">
              <strong>선택한 출력본 · {edition.rev}판</strong>
              <span className="mono" title={edition.hash}>
                SHA-256 {edition.hash.slice(0, 16)}…
              </span>
            </figcaption>
            <div className="edition-screen">
              {pair?.candidate ? (
                <img
                  data-editions="candidate"
                  data-index={index}
                  src={pair.candidate}
                  alt={'선택한 출력본 ' + stamp(index)}
                />
              ) : pair?.error ? (
                '프레임을 읽을 수 없음'
              ) : (
                <Busy>선택한 화면 준비 중</Busy>
              )}
            </div>
          </figure>
        </div>
        <div className="edition-transport" role="group" aria-label="두 출력본 함께 탐색">
          <span className="mono" title="분:초:프레임">
            <b>{stamp(index)}</b> / {stamp(edition.frames)}
          </span>
          <div className="row">
            <IconButton label="첫 프레임" onClick={() => move(0)} disabled={!index}>
              <SkipBack />
            </IconButton>
            <IconButton label="이전 프레임" onClick={() => move(index - 1)} disabled={!index}>
              <ChevronLeft />
            </IconButton>
            <IconButton label="다음 프레임" onClick={() => move(index + 1)} disabled={index === last}>
              <ChevronRight />
            </IconButton>
            <IconButton label="마지막 프레임" onClick={() => move(last)} disabled={index === last}>
              <SkipForward />
            </IconButton>
          </div>
          <input
            data-editions="seek"
            type="range"
            min={0}
            max={last}
            step={1}
            value={index}
            aria-label="비교 시점"
            aria-valuetext={stamp(index)}
            onChange={(e) => move(e.target.valueAsNumber)}
          />
          <Numeric label="프레임" value={index} min={0} max={last} change={move} />
        </div>
      </div>
      <footer className="dialog-footer row">
        {error || pair?.error ? (
          <p role="alert" className="error grow">
            {pair?.error || error}
          </p>
        ) : (
          <p className="grow muted">
            {!ready
              ? '비교할 프레임을 확인하고 있습니다.'
              : !final
                ? '선택한 출력본을 새 폴더에 저장합니다.'
                : same
                  ? '두 MP4의 파일 지문이 같습니다.'
                  : '두 MP4의 파일 지문이 다릅니다.'}
          </p>
        )}
        {pair?.error && (
          <button className="btn" onClick={reload}>
            <RefreshCw size={15} />
            다시 읽기
          </button>
        )}
        <button
          className="btn primary large"
          data-editions="approve"
          disabled={!ready || !!busy}
          aria-haspopup="dialog"
          onClick={(e) => {
            e.currentTarget.focus()
            fail('')
            ask(pair)
          }}
        >
          <Copy size={16} />
          그대로 납품
        </button>
      </footer>
      {confirming && (
        <Modal title="이 출력본을 그대로 납품할까요?" close={() => ask(undefined)} lock={!!busy}>
          <div className="dialog-main">
            <div className="edition-origin">
              <strong>
                {edition.rev}판 · 기록 #{edition.id} · {exportedAt.format(edition.time)}
              </strong>
              <span>
                {basename(edition.file)} · {stamp(edition.frames)}
              </span>
              <span className="mono">SHA-256 {edition.hash}</span>
            </div>
            <p className="confirm-note">
              원본은 그대로 둡니다. 06_최종에 새 폴더를 만들고 MP4와 기존 자막을 재압축 없이 복사합니다.
              외부로 전송하지 않습니다.
            </p>
            <p className="muted note">청취 확인, 대본 대조와 소명자료는 새 납품본에서 다시 진행하세요.</p>
            {error && <p role="alert" className="error">{error}</p>}
          </div>
          <footer className="dialog-footer row">
            {busy ? (
              <>
                <Busy>{running === 'stop' ? '중단 요청 중' : busy}</Busy>
                <button className="btn" data-editions="stop" disabled={running !== 'copy'} onClick={stop}>
                  <Square size={14} />
                  납품 중단
                </button>
              </>
            ) : (
              <>
                <button className="btn" data-editions="cancel" data-autofocus onClick={() => ask(undefined)}>
                  취소
                </button>
                <button className="btn primary" data-editions="confirm" disabled={!ready} onClick={confirm}>
                  납품 확정
                </button>
              </>
            )}
          </footer>
        </Modal>
      )}
    </>
  )
}

export function Editions({ frame, seek, onDelivered }: Props) {
  const { busy, delivery, job, query, saveNow, rev, dirty } = useSession()
  const { final } = delivery
  const origin = final?.origin
  const [open, show] = useState(false)
  const [list, setList] = useState<List>()
  const [error, fail] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const restoreFocus = useRef(false)
  const stale = list && (list.rev !== rev || dirty)

  useLayoutEffect(() => {
    if (!open) return
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [open])
  useEffect(() => {
    if (busy) return
    if (open && dialog.current) {
      const node = dialog.current
      const control = node.querySelector('select') ?? node.querySelector('button')
      control?.focus({ preventScroll: true })
    } else if (restoreFocus.current) {
      trigger.current?.focus({ preventScroll: true })
      restoreFocus.current = false
    }
  }, [open, busy, list, error, stale])

  function load() {
    if (busy) return
    if (!open) seek(frame)
    void job('이전 출력본 확인 중', async () => {
      show(true)
      setList(undefined)
      fail('')
      try {
        const rev = await saveNow()
        const rows = await runTimeline<Edition[]>(query, 'editions', { rev })
        setList({ rev, rows })
      } catch (e) {
        fail(errorText(e))
      }
    })
  }
  function close() {
    restoreFocus.current = true
    show(false)
    setList(undefined)
  }

  return (
    <>
      <button
        className="btn"
        ref={trigger}
        data-editions="open"
        aria-haspopup="dialog"
        disabled={!!busy}
        onKeyDown={(e) => {
          if (e.code === 'Space') e.stopPropagation()
        }}
        onClick={load}
      >
        <History size={15} />
        이전 출력본
      </button>
      {final && origin && (
        <p
          role="status"
          data-editions="result"
          className={origin.hash === final.hash ? 'p-ok' : 'p-warn'}
          title={'원본 SHA-256 ' + origin.hash + '\n납품본 SHA-256 ' + final.hash}
        >
          원본 {origin.rev}판 · 기록 #{origin.id} · {origin.hash === final.hash ? '지문 일치' : '지문 불일치'}
          <br />
          <span className="mono">SHA-256 {final.hash.slice(0, 16)}…</span>
        </p>
      )}
      {open && createPortal(
        <dialog
          ref={dialog}
          className="modal editions"
          aria-label="이전 출력본 비교"
          onCancel={(e) => {
            e.preventDefault()
            if (e.target === e.currentTarget && !busy) close()
          }}
        >
          <div className="dialog-shell">
            <header className="dialog-head row">
              <h2>이전 출력본 비교</h2>
              <span className="muted grow">이 회차에서 편집 내용이 같은 출력본만 표시합니다.</span>
              <IconButton label="비교 닫기" data-editions="close" disabled={!!busy} onClick={close}>
                <X />
              </IconButton>
            </header>
            {list && list.rows.length > 0 && !stale ? (
              <Compare
                list={list}
                frame={frame}
                delivered={(index) => {
                  seek(index)
                  onDelivered()
                  close()
                }}
              />
            ) : (
              <div className="empty edition-empty">
                {error || stale ? (
                  <p role="alert">
                    {error || '편집판이 바뀌었습니다. 출력본 목록을 다시 불러오세요.'}
                  </p>
                ) : list ? (
                  <>
                    <strong>이 편집에 맞는 출력본이 없습니다.</strong>
                    <p>최종 영상을 먼저 렌더하거나, 찾는 영상을 내보냈을 때의 편집판을 복원하세요.</p>
                  </>
                ) : (
                  <Busy>이전 출력본 확인 중</Busy>
                )}
                {(error || list) && (
                  <button className="btn" disabled={!!busy} onClick={load}>
                    <RefreshCw size={15} />
                    목록 다시 읽기
                  </button>
                )}
              </div>
            )}
          </div>
        </dialog>,
        document.body
      )}
    </>
  )
}
