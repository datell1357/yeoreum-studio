import { useState, useRef, useEffect } from 'react'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { Group } from './controls'
import { listScenes, type Stored } from './production'
import {
  byFilter, costText, edition, filters, jobKey, jobStatus, needsLookup, summarize, verifiedTake,
  type Filter, type Media, type Receipt,
} from './GenerationJobsModel'
import './generation.css'

type Candidate = { file: string; reason?: string; bytes: number; info?: Media & { hash: string }; selection?: string }
type Page = { offset: number; total: number; rows: Candidate[]; submit: string }
type Props = {
  tracking?: boolean
  refresh?: string
  authScope?: string
  selected: string
  select: (key: string) => void
  restoreDraft?: (row: Receipt) => void
}
const dimensions = (v: Media) =>
  v.width + ' × ' + v.height + ' · ' + v.duration.toFixed(2) + '초 · ' + Number(v.fps.toFixed(2)) + 'fps'

export function GenerationJobs({ tracking = false, refresh = '', authScope, selected, select, restoreDraft }: Props) {
  const { query, job, busy, body, shot, versions, allVersions, choose, reviewTake, setVersions, flags } = useSession()
  const { modal, update, send } = useStudio()
  const [rows, set] = useState<Receipt[]>([])
  const [filter, narrow] = useState<Filter>('전체')
  const [errors, explain] = useState<Record<string, string>>({})
  const [page, show] = useState<Page | null>(null)
  const [checking, check] = useState('')
  const [revision, reload] = useState(0)
  const tried = useRef(new Set<string>())
  const call = <T,>(kind: string, extra: Record<string, unknown> = {}) =>
    query<T>({ op: 'connect', request: { kind, ...extra } })
  const load = () => call<Receipt[]>('ledger')
  const report = (id: string, text: string) => explain((old) => ({ ...old, [id]: text }))
  function refreshOrders() {
    show(null)
    tried.current.clear()
    reload((n) => n + 1)
  }
  useEffect(() => {
    tried.current.clear()
    show(null)
  }, [authScope])
  useEffect(() => {
    if (refresh) {
      narrow('전체')
      show(null)
      select(refresh)
    }
  }, [refresh, select])
  useEffect(() => {
    if (busy) return
    let alive = true
    check('')
    async function restore() {
      const list = await load()
      if (!alive) return
      set(list)
      report('list', '')
      if (tracking) return
      // Reopening a panel can look up existing numbers only. Keep errors next
      // to their own order and leave the remaining receipts accessible.
      for (const row of list) {
        if (!alive || flags.current.busy) return
        const id = row.submit
        if (!id || !needsLookup(row) || row.state === 'failed' || tried.current.has(id)) continue
        if (authScope && row.authScope !== authScope) continue
        tried.current.add(id)
        check(id)
        try {
          const current = await call<Receipt>('status_of', { submit: id })
          if (!alive) return
          set((prev) => prev.map((r) => r.submit === id ? { ...r, ...current } : r))
          report(id, '')
          const snapshot = await send<Parameters<typeof update>[0]>({ type: 'snapshot' })
          if (alive) update(snapshot)
        } catch (e) {
          if (alive) report(id, String(e))
        } finally {
          if (alive) check('')
        }
      }
    }
    void restore().catch((e) => {
      if (alive) report('list', String(e))
    })
    return () => {
      alive = false
    }
  }, [query, tracking, refresh, busy, revision, authScope])
  function lookup(submit: string) {
    void job('기존 접수 번호 확인 중', async () => {
      report(submit, '')
      try {
        await call('status_of', { submit })
        set(await load())
        update(await send({ type: 'snapshot' }))
      } catch (e) {
        report(submit, String(e))
      }
    })
  }
  function search(submit: string, offset = 0) {
    void job('작품 폴더의 원본 확인 중', async () => {
      show(null)
      const result = await call<Page>('candidates', { submit, offset })
      show({ ...result, submit })
    })
  }
  function open(row: Receipt) {
    let verified = ''
    void job('발행판과 수령 원본 확인 중', async () => {
      verified = await verifiedTake(query, row)
    }).then(() => {
      if (!verified) return
      choose(row.scene)
      reviewTake(verified)
    })
  }
  function receive(row: Receipt, c?: Candidate) {
    const run = () => {
      let take = ''
      void job('수령 근거와 원본 대조 중', async () => {
        const input = { submit: row.submit, approved: true }
        const received = await call<{ id: string }>(
          c ? 'attach' : 'collect',
          c ? { ...input, file: c.file, hash: c.info?.hash, selection: c.selection } : input
        )
        const latest = (await query<Stored>({ op: 'load' })).versions
        const version = latest.find((v) => v.id === row.version && v.scene === row.scene)
        if (!version?.results.some((t) => t.id === received.id && (!c || t.hash === c.info?.hash)))
          throw new Error('발행판에 연결된 원본을 확인할 수 없습니다. 수령 목록을 다시 여세요.')
        setVersions(latest)
        show(null)
        take = received.id
      }).then(() => {
        if (!take) return
        choose(row.scene)
        reviewTake(take)
      })
    }
    if (!c) {
      modal({
        kind: 'confirm',
        title: '이 시트를 수령할까요?',
        note: edition(row) + ' · ' + row.node + '\n공식 결과 ' + row.resource + '를 작품 에셋에 등록합니다.',
        action: '시트 수령 및 검수',
        run,
      })
      return
    }
    if (!c.info || !c.selection) return
    modal({
      kind: 'confirm',
      title: '이 영상이 선택한 작업의 원본인가요?',
      note:
        'Dreamina · ' + row.node + ' · ' + edition(row) +
        '\n결과 ' + row.resource + '\n' + c.file + ' · ' + dimensions(c.info) +
        '\nSHA-256 ' + c.info.hash +
        '\n공식 규격이 일치합니다. 내용은 직접 확인해 주세요. 연결 근거에 사용자 확인으로 남습니다.',
      action: '확인하고 검수로',
      run,
    })
  }
  const scenes = new Map(listScenes(body).map(({ shot, code }) => [shot.id, code]))
  const summary = summarize(rows)
  const visible = byFilter(rows, filter, shot.id)
  const row = visible.find((r) => jobKey(r) === selected) ??
    visible.find((r) => r.scene === shot.id && !r.take) ?? visible.find((r) => !r.take) ?? visible[0]
  const source = row && allVersions.find((v) => v.id === row.version && v.scene === row.scene)
  const code = row && scenes.get(row.scene)
  const current = row?.submit && page?.submit === row.submit ? page : null
  const mismatch = !!row && !!authScope && !!row.authScope && row.authScope !== authScope
  const locked = !!busy || !!checking || tracking
  const id = row && jobKey(row)
  const canRestore = row && restoreDraft && versions[0]?.id === row.version && !mismatch
  const label = (r: Receipt) => (scenes.get(r.scene) || '씬 미확인') + ' · ' + edition(r)
  return (
    <Group title="수령 목록" extra={
      <button className="btn" disabled={locked} onClick={refreshOrders}>
        목록 새로고침
      </button>
    }>
      {errors.list && <p className="p-warn" role="alert">{errors.list}</p>}
      {!rows.length && !errors.list && <p>이 작품에 저장한 Dreamina 초안과 접수 내역이 없습니다.</p>}
      {!!rows.length && (
        <div className="generation-summary">
          <strong>Dreamina · 미수령 {summary.unreceived}건 · 초안 {summary.drafts}건</strong>
          <p>보류 {summary.held} · 확정 사용 {summary.spent} 크레딧</p>
          {checking && <p role="status">기존 접수 번호를 확인하고 있습니다.</p>}
          {!!summary.pending && <p>실제 사용액 미확인 {summary.pending}건</p>}
          {!!summary.unresolved && <p className="p-warn">원장 대조 필요 {summary.unresolved}건은 합계에서 제외했습니다.</p>}
          <label>표시 범위
            <select value={filter} onChange={(e) => { narrow(e.target.value as Filter); show(null) }}>
              {filters.map((f) => <option key={f} value={f}>{f} · {byFilter(rows, f, shot.id).length}건</option>)}
            </select>
          </label>
          {visible.length > 1 && (
            <label>씬과 발행판
              <select value={id} onChange={(e) => { select(e.target.value); show(null) }}>
                {visible.map((r) => (
                  <option key={jobKey(r)} value={jobKey(r)}>
                    {label(r)} · {jobStatus(r)} · {r.code || r.node}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!row && <p>이 범위에 해당하는 작업이 없습니다.</p>}
        </div>
      )}
      {row && (
        <article key={id} className="generation-order" aria-label={label(row)}>
          <header>
            <b>{label(row)}{row.scene === shot.id && ' · 현재 씬'}</b>
            <span role="status">{row.submit === checking ? '조회 중' : jobStatus(row)}</span>
          </header>
          <p>{row.model || '모델 미확인'} · {row.image ? '이미지' : '480p 드래프트'} · 1건</p>
          <p>{costText(row)}</p>
          <p>계정 범위 {row.authScope || '미확인'} · {row.draft ? '초안' : row.take ? '수령 완료' : '미수령'}</p>
          {mismatch && !row.take && <p className="p-warn">연결한 계정이 다릅니다. 원래 계정으로 다시 연결하세요.</p>}
          {errors[id] && <p role="alert" className="p-warn">{errors[id]}</p>}
          {row.blocked && <p role="alert" className="p-warn">{row.blocked}</p>}
          <details>
            <summary>제작 지시와 접수 번호</summary>
            <pre>
              {'캔버스 ' + row.remote + '\n노드 ' + row.node +
                (row.draftVersion != null ? '\n원격 초안 ' + row.draftVersion : '') +
                (row.frames && !row.image ? '\n' + row.aspect + ' · ' + row.frames / 24 + '초' : '') +
                '\n접수 ' + (row.submit || '미제출') +
                '\n결과 ' + (row.resource || '미확인') +
                (row.created ? '\n기록 ' + new Date(row.created).toLocaleString('ko-KR') : '') +
                (row.received ? '\n수령 ' + new Date(row.received).toLocaleString('ko-KR') : '')}
            </pre>
            {source && (
              <>
                <p>발행 원문 · 참조 {source.refs.length}개</p>
                <pre>{source.raw}</pre>
                {source.refs.map((r, i) => <pre key={r.id}>{i + 1}. {r.name} · {r.hash}</pre>)}
              </>
            )}
          </details>
          {code && row.scene !== shot.id && !row.take && (
            <button className="btn" disabled={locked} onClick={() => { select(id); choose(row.scene) }}>
              {code} 씬 열기
            </button>
          )}
          {!source || !code ? (
            <p className="p-warn">발행판과 씬을 다시 불러오세요. 다른 판에 연결할 수 없습니다.</p>
          ) : row.blocked ? null : row.take ? (
            <>
              <p>{row.code} · {row.method === 'user_confirmed' ? '사용자 확인' : '공식 파일 수령'}</p>
              <button className="btn" disabled={locked || !row.qa} onClick={() => open(row)}>
                검수 열기
              </button>
            </>
          ) : mismatch ? null : !row.authScope ? (
            <p className="p-warn">저장된 계정 정보가 없어 수령할 수 없습니다. 공식 기록을 확인하세요.</p>
          ) : row.draft ? (
            canRestore ? (
              <button className="btn" disabled={locked} onClick={() => restoreDraft?.(row)}>
                초안 번호 불러오기
              </button>
            ) : (
              <p>해당 씬의 공식 CLI에서 같은 발행판을 확인하세요. 이전 판의 번호는 새 판에 적용하지 않습니다.</p>
            )
          ) : needsLookup(row) ? (
            <>
              <p className={row.issue ? 'p-warn' : undefined}>
                {row.issue === 'cost_conflict' ? '공식 금액이 일치하지 않습니다. 기존 번호로 다시 확인하세요.'
                  : row.state === 'failed' ? '실패한 작업의 과금 여부를 공식 기록에서 확인하세요.'
                  : row.state === 'succeeded' ? '대조한 결과 ' + (row.results ?? 0) + '개 · 번호, 비용과 규격을 다시 확인하세요.'
                  : '기존 접수 번호로만 조회합니다. 다시 제출하지 마세요.'}
              </p>
              <button className="btn" disabled={locked} onClick={() => lookup(row.submit!)}>
                결과 조회
              </button>
            </>
          ) : row.image ? (
            <button className="btn" disabled={locked} onClick={() => receive(row)}>
              시트 수령 및 검수
            </button>
          ) : (
            <>
              <p>{row.video && dimensions(row.video)}</p>
              <p>공식 화면에서 받은 MP4를 이 작품의 03_테이크에 저장하세요.</p>
              <button className="btn" disabled={locked} onClick={() => search(row.submit!)}>
                영상 후보 확인
              </button>
              {current && (
                <div className="generation-files">
                  <p>미등록 {current.total}개 · 후보는 파일 규격만 대조합니다.</p>
                  {current.rows.map((c) => (
                    <div key={c.file}>
                      <strong>{c.file}</strong>
                      {c.info ? (
                        <>
                          <p>
                            {dimensions(c.info)} · {c.bytes.toLocaleString('ko-KR')}바이트
                          </p>
                          <pre>SHA-256 {c.info.hash}</pre>
                          <button className="btn" disabled={locked} onClick={() => receive(row, c)}>
                            이 파일 연결
                          </button>
                        </>
                      ) : (
                        <p>{c.reason}</p>
                      )}
                    </div>
                  ))}
                  {current.offset > 0 && (
                    <button className="btn" disabled={locked} onClick={() => search(row.submit!, current.offset - 12)}>
                      이전 후보
                    </button>
                  )}
                  {current.total > current.offset + current.rows.length && (
                    <button className="btn" disabled={locked} onClick={() => search(row.submit!, current.offset + 12)}>
                      다음 후보
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </article>
      )}
    </Group>
  )
}
