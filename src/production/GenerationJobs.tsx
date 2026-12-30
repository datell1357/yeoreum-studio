import { useState, useRef, useEffect } from 'react'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { Group } from './controls'
import { listScenes, pad, verdicts, type Take, type Stored } from './production'
import './generation.css'
type Receipt = {
  submit: string
  node: string
  remote: string
  image: boolean
  state: string
  version: string
  model: string
  number: number
  scene: string
  ceiling: number
  settled: number | null
  resource: string | null
  results: number | null
  video?: Media
  take?: string
  code: string
  method: string
  qa?: Take['status']
  locked: boolean
}
type Media = { width: number; height: number; fps: number; duration: number }
type Candidate = { file: string; reason?: string; bytes: number; info?: Media & { hash: string } }
type Page = { offset: number; total: number; rows: Candidate[]; submit: string }
function status(row: Receipt) {
  if (row.take) return row.locked ? '잠금' : row.qa ? verdicts[row.qa] : '수령'
  if (row.settled != null)
    return row.image ? '시트 수령 대기' : row.video ? '영상 연결 대기' : '규격 확인 필요'
  if (row.state === 'failed') return '생성 실패 · 정산 확인'
  if (row.state === 'succeeded') return '결과 대조 필요'
  if (!row.state || row.state === 'unknown') return '접수 확인 필요'
  return row.state === 'submitted' ? '접수됨' : '진행 중'
}
const dimensions = (v: Media) =>
  v.width + ' × ' + v.height + ' · ' + v.duration.toFixed(2) + '초 · ' + Number(v.fps.toFixed(2)) + 'fps'
export function GenerationJobs({ tracking = false, refresh = '' }: { tracking?: boolean; refresh?: string }) {
  const { query, job, busy, body, allVersions, choose, reviewTake, setVersions, flags } = useSession()
  const { modal, update, send } = useStudio()
  const [rows, set] = useState<Receipt[]>([])
  const [message, explain] = useState('')
  const [page, show] = useState<Page | null>(null)
  const [checking, check] = useState('')
  const tried = useRef(new Set<string>())
  const call = <T,>(kind: string, extra: Record<string, unknown> = {}) =>
    query<T>({ op: 'connect', request: { kind, ...extra } })
  const load = () => call<Receipt[]>('jobs')
  useEffect(() => {
    if (busy || tracking) return
    let alive = true
    async function restore() {
      const list = await load()
      if (!alive) return
      set(list)
      // Only reconcile receipts, never resume authority to submit or collect.
      for (const row of list.filter((r) => r.settled == null && r.state !== 'failed')) {
        if (!alive || flags.current.busy) return
        if (tried.current.has(row.submit)) continue
        tried.current.add(row.submit)
        check(row.submit)
        try {
          await call('status_of', { submit: row.submit })
          const current = await load()
          if (!alive) return
          set(current)
          update(await send({ type: 'snapshot' }))
        } catch (e) {
          if (alive) explain(String(e))
        } finally {
          if (alive) check('')
        }
      }
    }
    void restore().catch((e) => {
      if (alive) explain(String(e))
    })
    return () => {
      alive = false
    }
  }, [query, tracking, refresh, busy])
  function lookup(submit: string) {
    void job('기존 접수 번호 확인 중', async () => {
      explain('')
      await call('status_of', { submit })
      set(await load())
      update(await send({ type: 'snapshot' }))
    })
  }
  function search(submit: string, offset = 0) {
    void job('작품 폴더의 원본 확인 중', async () => {
      show(null)
      const result = await call<Page>('candidates', { submit, offset })
      show({ ...result, submit })
    })
  }
  function open(row: Receipt, id: string) {
    choose(row.scene)
    reviewTake(id)
  }
  function receive(row: Receipt, c?: Candidate) {
    const run = () => {
      let take = ''
      void job('수령 근거와 원본 대조 중', async () => {
        const input = { submit: row.submit, approved: true }
        const received = await call<{ id: string }>(
          c ? 'attach' : 'collect',
          c ? { ...input, file: c.file, hash: c.info?.hash } : input
        )
        setVersions((await query<Stored>({ op: 'load' })).versions)
        set(await load())
        show(null)
        take = received.id
      }).then(() => {
        if (take) open(row, take)
      })
    }
    if (!c || !c.info) {
      run()
      return
    }
    modal({
      kind: 'confirm',
      title: '이 영상이 선택한 작업의 원본인가요?',
      note:
        'Dreamina · ' +
        row.node +
        ' · v' +
        pad(row.number) +
        '\n결과 ' +
        row.resource +
        '\n' +
        c.file +
        ' · ' +
        dimensions(c.info) +
        '\nSHA-256 ' +
        c.info.hash +
        '\n공식 규격이 일치합니다. 내용은 직접 확인해 주세요. 연결 근거에 사용자 확인으로 남습니다.',
      action: '확인하고 검수로',
      run,
    })
  }
  if (!rows.length && !message) return null
  const scenes = listScenes(body)
  return (
    <Group title="수령 목록" extra={<small>Dreamina · {rows.length}건</small>}>
      {message && (
        <p className="p-warn" role="alert">
          {message}
        </p>
      )}
      {rows.map((row) => {
        const source = allVersions.find((v) => v.id === row.version)
        const code = scenes.find((s) => s.shot.id === row.scene)?.code
        const current = page?.submit === row.submit ? page : null
        return (
          <article className="generation-order" key={row.submit}>
            <header>
              <b>
                {code} · v{pad(row.number)}
              </b>
              <span>{row.submit === checking ? '조회 중' : status(row)}</span>
            </header>
            <p>
              {row.model} ·{' '}
              {row.settled == null ? '최대 ' + row.ceiling + ' 크레딧 예약' : row.settled + ' 크레딧 정산'}
            </p>
            <details>
              <summary>제작 지시와 접수 번호</summary>
              <pre>
                {'캔버스 ' +
                  row.remote +
                  '\n노드 ' +
                  row.node +
                  '\n접수 ' +
                  row.submit +
                  '\n결과 ' +
                  (row.resource || '미확인')}
              </pre>
              {source && (
                <>
                  <p>발행 원문 · 참조 {source.refs.length}개</p>
                  <pre>{source.raw}</pre>
                  {source.refs.map((r, i) => (
                    <pre key={r.id}>
                      {i + 1}. {r.name} · {r.hash}
                    </pre>
                  ))}
                </>
              )}
            </details>
            {row.take ? (
              <>
                <p>
                  {row.code} · {row.method === 'user_confirmed' ? '사용자 확인' : '공식 파일 수령'}
                </p>
                <button className="btn" disabled={!code || !row.qa} onClick={() => open(row, row.take!)}>
                  검수 열기
                </button>
              </>
            ) : row.settled == null || (!row.image && !row.video) ? (
              <>
                {row.state === 'succeeded' && (
                  <p className="p-warn">
                    대조한 결과 {row.results ?? 0}개 · 번호나 비용, 영상 규격이 불명확해 연결을 보류했습니다.
                  </p>
                )}
                <button className="btn" disabled={!!checking || tracking} onClick={() => lookup(row.submit)}>
                  결과 조회
                </button>
              </>
            ) : row.image ? (
              <button className="btn" onClick={() => receive(row)}>
                시트 수령 및 검수
              </button>
            ) : (
              <>
                <p>{row.video && dimensions(row.video)}</p>
                <p>공식 화면에서 받은 MP4를 이 작품의 03_테이크에 저장하세요.</p>
                <button className="btn" onClick={() => search(row.submit)}>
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
                            <button className="btn" onClick={() => receive(row, c)}>
                              이 파일 연결
                            </button>
                          </>
                        ) : (
                          <p>{c.reason}</p>
                        )}
                      </div>
                    ))}
                    {current.offset > 0 && (
                      <button className="btn" onClick={() => search(row.submit, current.offset - 12)}>
                        이전 후보
                      </button>
                    )}
                    {current.total > current.offset + current.rows.length && (
                      <button className="btn" onClick={() => search(row.submit, current.offset + 12)}>
                        다음 후보
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </article>
        )
      })}
    </Group>
  )
}
