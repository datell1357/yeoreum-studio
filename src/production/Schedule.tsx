import { useState, useEffect } from 'react'
import { CalendarPlus, ChevronLeft, ChevronRight, FolderOpen, History, RotateCcw, Save } from 'lucide-react'
import { Busy, IconButton, Modal } from '../ui'
import { errorText, titleOf, bytes, type Studio } from '../model'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { Segments } from './controls'
import { pad } from './production'
import './schedule.css'

const states = { scheduled: '예약', published: '게시 완료', cancelled: '취소' }
type Appointment = {
  id: string
  title: string
  channel: string
  date: number
  status: keyof typeof states
  notes: string
}
type Backup = { id: string; time: number; hash: string; bytes: number; before: boolean }
type Agenda = {
  events: Appointment[]
  backups: Backup[]
  stamp: string
  folder: string | null
  error: boolean
  rev: number
}
const initial = () => {
  const date = new Date()
  date.setHours(date.getHours() + 1, 0, 0, 0)
  return date.getTime()
}
export function localTime(ms: number) {
  const date = new Date(ms)
  return (
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    'T' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  )
}
export function daysIn(ms: number) {
  const date = new Date(ms),
    y = date.getFullYear(),
    m = date.getMonth()
  const before = new Date(y, m, 1).getDay()
  return Array.from({ length: 42 }, (_, i) => new Date(y, m, i + 1 - before, 12))
}
const when = (t: number) =>
  new Date(t).toLocaleString('ko-KR', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
const blank = (title: string, day: number): Appointment => ({
  id: '',
  title: title.slice(0, 100),
  channel: '',
  date: day,
  notes: '',
  status: 'scheduled',
})

export function Schedule({ backup, event }: { backup?: boolean; event?: string }) {
  const { active, send, modal, update } = useStudio()
  const { query, ready, rev, reload, dirty, busy, setBackupFailed } = useSession()
  const title = active ? titleOf(active) : ''
  const [page, show] = useState<'캘린더' | '백업'>(backup ? '백업' : '캘린더')
  const [data, setData] = useState<Agenda>()
  const [record, choose] = useState(() => blank(title, initial()))
  const [date, input] = useState(() => localTime(record.date))
  const [pending, lock] = useState(false),
    [error, problem] = useState(''),
    [message, notify] = useState('')
  const [restore, confirm] = useState<Backup>()
  function select(item: Appointment) {
    choose(item)
    input(localTime(item.date))
    problem('')
    notify('')
  }
  useEffect(() => {
    let live = true
    query<Agenda>({ op: 'schedule', request: { kind: 'list' } })
      .then((result) => {
        if (!live) return
        setData(result)
        const current = result.events.find((row) => row.id === event)
        if (current) select(current)
      })
      .catch((e) => {
        if (live) problem(errorText(e))
      })
    return () => {
      live = false
    }
  }, [query, event])
  async function change(kind: string, extra: object = {}) {
    if (pending || !data || busy) return
    lock(true)
    problem('')
    notify('')
    try {
      const result = await query<Agenda>({ op: 'schedule', request: { kind, ...extra } })
      setData(result)
      setBackupFailed(result.error)
      if (kind === 'restore') {
        reload()
        confirm(undefined)
        select(blank(title, initial()))
        notify('복원했습니다. 직전 상태도 아래 목록에 보관했습니다.')
      } else if (kind === 'upsert') {
        const found = result.events.find((row) =>
          record.id ? row.id === record.id : !data.events.some((old) => old.id === row.id)
        )
        if (found) select(found)
        notify('작품 일정을 저장했습니다.')
      } else if (kind === 'backup' && !result.error) notify('현재 저장본을 백업했습니다.')
      else if (kind === 'disable') notify('자동 백업을 껐습니다. 기존 파일은 보관됩니다.')
      update(await send<Studio>({ type: 'snapshot' }))
    } catch (e) {
      problem(errorText(e))
    } finally {
      lock(false)
    }
  }
  const shown = new Date(record.date)
  const day = localTime(record.date).slice(0, 10)
  function shift(by: number) {
    const d = new Date(record.date)
    const first = new Date(d.getFullYear(), d.getMonth() + by, 1, d.getHours(), d.getMinutes())
    select(blank(title, first.getTime()))
  }
  const grouped = new Map<string, Appointment[]>()
  for (const r of data?.events ?? []) {
    const key = localTime(r.date).slice(0, 10)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key)!.push(r)
  }
  const dayEvents = grouped.get(day) ?? []
  const valid =
    Number.isFinite(Date.parse(date)) &&
    localTime(Date.parse(date)) === date &&
    record.title.trim() &&
    record.channel.trim()
  return (
    <Modal title="작품 일정과 백업" close={() => modal(null)} wide lock={pending}>
      <div className="dialog-main schedule">
        <div className="row between">
          <Segments
            options={['캘린더', '백업']}
            value={page}
            choose={(p) => {
              show(p)
              confirm(undefined)
              notify('')
              problem('')
            }}
            label="작품 관리"
          />
          <strong className="truncate">{title}</strong>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {data?.error && (
          <p role="alert" className="p-warn">
            자동 백업이 중단됐습니다. 폴더를 확인하고 다시 백업하세요.
          </p>
        )}
        {message && (
          <p role="status" className="p-ok">
            {message}
          </p>
        )}
        {!data && !error && <Busy>일정 불러오는 중</Busy>}
        {data && (
          <fieldset disabled={pending || !!busy}>
            {page === '캘린더' ? (
              <div className="schedule-grid">
                <section>
                  <div className="row between month-select">
                    <div className="row">
                      <IconButton label="이전 달" onClick={() => shift(-1)}>
                        <ChevronLeft />
                      </IconButton>
                      <b>
                        {shown.getFullYear()}년 {shown.getMonth() + 1}월
                      </b>
                      <IconButton label="다음 달" onClick={() => shift(1)}>
                        <ChevronRight />
                      </IconButton>
                    </div>
                    <button className="btn" onClick={() => select(blank(title, initial()))}>
                      오늘
                    </button>
                  </div>
                  <div className="month-grid" aria-label="월별 일정">
                    {'일월화수목금토'.split('').map((text) => (
                      <span key={text}>{text}</span>
                    ))}
                    {daysIn(record.date).map((d) => {
                      const iso = localTime(d.getTime()).slice(0, 10)
                      const rows = grouped.get(iso) ?? []
                      return (
                        <button
                          key={iso}
                          aria-pressed={day === iso}
                          aria-label={iso + ' 일정 ' + rows.length + '건'}
                          data-month={d.getMonth() === shown.getMonth()}
                          data-today={localTime(Date.now()).startsWith(iso)}
                          onClick={() => {
                            d.setHours(shown.getHours(), shown.getMinutes())
                            select(rows[0] ?? blank(title, d.getTime()))
                          }}
                        >
                          {d.getDate()}
                          <span>
                            {rows.slice(0, 3).map((r) => (
                              <i key={r.id} data-status={r.status} />
                            ))}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  <div className="row between day-title">
                    <strong>
                      {shown.getMonth() + 1}월 {shown.getDate()}일 · {dayEvents.length}건
                    </strong>
                    <button onClick={() => select(blank(title, record.date))} className="link-btn">
                      <CalendarPlus size={14} />새 일정
                    </button>
                  </div>
                  <div className="day-list">
                    {dayEvents.map((r) => (
                      <button key={r.id} aria-pressed={r.id === record.id} onClick={() => select(r)}>
                        <span className="mono">{localTime(r.date).slice(-5)}</span>
                        <b className="truncate">
                          {r.channel} · {r.title}
                        </b>
                        <span>{states[r.status]}</span>
                      </button>
                    ))}
                    {!dayEvents.length && <p className="muted">이날 등록한 일정이 없습니다.</p>}
                  </div>
                </section>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (valid)
                      void change('upsert', {
                        stamp: data.stamp,
                        event: { ...record, date: Date.parse(date) },
                      })
                  }}
                >
                  <h3>{record.id ? '일정 수정' : '업로드 일정 추가'}</h3>
                  <label>
                    제목
                    <input
                      required
                      maxLength={100}
                      value={record.title}
                      onChange={(e) => choose({ ...record, title: e.target.value })}
                    />
                  </label>
                  <label>
                    채널
                    <input
                      required
                      maxLength={50}
                      placeholder="채널 이름"
                      value={record.channel}
                      onChange={(e) => choose({ ...record, channel: e.target.value })}
                    />
                  </label>
                  <label>
                    현지 일시
                    <input
                      type="datetime-local"
                      required
                      min="2000-01-01T00:00"
                      max="2099-12-31T23:59"
                      value={date}
                      onChange={(e) => input(e.target.value)}
                    />
                  </label>
                  <label>
                    상태
                    <select
                      value={record.status}
                      onChange={(e) => choose({ ...record, status: e.target.value as Appointment['status'] })}
                    >
                      {Object.entries(states).map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    메모
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={record.notes}
                      onChange={(e) => choose({ ...record, notes: e.target.value })}
                    />
                  </label>
                  <p className="muted">기록용 일정입니다. 자동으로 게시하지 않습니다.</p>
                  <button className="btn primary" type="submit" disabled={!valid}>
                    <Save size={15} />
                    일정 저장
                  </button>
                </form>
              </div>
            ) : (
              <div className="backups">
                <h3>이 작업 공간의 자동 백업 · {data.folder ? '켜짐' : '꺼짐'}</h3>
                <p>
                  폴더를 고르면 첫 사본을 만들고 작품별 편집 상태와 일정을 저장할 때마다 백업합니다. 원본
                  미디어, 외부 문서, 인증 정보와 실행 권한은 제외합니다.
                </p>
                {data.folder && <p className="backup-path">{data.folder}</p>}
                <div className="row">
                  <button
                    className={'btn' + (data.folder ? '' : ' primary')}
                    onClick={() => change('folder')}
                  >
                    <FolderOpen size={15} />
                    {data.folder ? '폴더 변경' : '백업 폴더 선택'}
                  </button>
                  {data.folder && (
                    <>
                      <button className="btn" onClick={() => change('backup')} disabled={dirty}>
                        지금 백업
                      </button>
                      <span className="p-end" />
                      <button className="link-btn" onClick={() => change('disable')}>
                        자동 백업 끄기
                      </button>
                    </>
                  )}
                </div>
                {dirty && (
                  <p className="p-warn">
                    변경한 제작 상태를 먼저 저장하세요. 백업에는 저장한 내용만 들어갑니다.
                  </p>
                )}
                {restore ? (
                  <div className="restore-ask">
                    <h3>{when(restore.time)} 백업으로 복원할까요?</h3>
                    <p>
                      현재 상태를 먼저 보관하고 편집 정보와 일정을 복원합니다. 이후에 추가한 씬과 잠금, 발행
                      이력은 유지합니다. 초안이 없는 백업에서는 일정만 복원합니다. 실행 권한은 수동으로
                      돌아갑니다.
                    </p>
                    <div className="row">
                      <button className="btn" onClick={() => confirm(undefined)}>
                        취소
                      </button>
                      <button
                        className="btn primary"
                        disabled={dirty}
                        onClick={() =>
                          change('restore', {
                            id: restore.id,
                            stamp: data.stamp,
                            rev: ready ? rev : data.rev,
                            approved: true,
                          })
                        }
                      >
                        확인 후 복원
                      </button>
                    </div>
                  </div>
                ) : (
                  data.folder && (
                    <section className="backup-list">
                      <h3>
                        <History size={16} />이 작품의 저장본{' '}
                        <span className="muted">최근 100개까지 표시</span>
                      </h3>
                      {data.backups.map((r) => (
                        <div key={r.id} className="row" title={r.hash}>
                          <strong>{when(r.time)}</strong>
                          <span>
                            {r.before ? '복원 직전' : r.id.includes('_manual_') ? '직접 저장' : '자동'}
                          </span>
                          <span className="mono">{bytes(r.bytes)}</span>
                          <code>{r.hash.slice(0, 10)}</code>
                          <button
                            className="btn"
                            data-backup={r.id}
                            onClick={() => {
                              problem('')
                              confirm(r)
                            }}
                            disabled={dirty}
                          >
                            <RotateCcw size={14} />
                            복원
                          </button>
                        </div>
                      ))}
                      {!data.backups.length && <p className="muted">이 폴더에 저장한 백업이 없습니다.</p>}
                    </section>
                  )
                )}
              </div>
            )}
          </fieldset>
        )}
      </div>
    </Modal>
  )
}
