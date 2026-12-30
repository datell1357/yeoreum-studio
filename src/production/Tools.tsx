import { useState } from 'react'
import { CheckCircle2, Plug, RefreshCw, ShieldCheck } from 'lucide-react'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { pad, roles, targets, type Shot, type Sheet, type Stored } from './production'
import { Group, Pick, Text } from './controls'

type Status = {
  ready: boolean
  version?: string
  reason?: string
  tools?: number
  models?: string[]
  images?: string[]
  videos?: string[]
  queue?: number
  retouch?: boolean
  generate?: boolean
  test?: boolean
  bound?: boolean
  canBind?: boolean
  pending?: { submit: string; node: string; ceiling: number }[]
}
type Diagnostic = { width: number; height: number; bytes: number; hash: string; ms: number; job: string }
type Quote = { video: boolean; ceiling: number; quote: string; model: string; item: string; count: number }
type Result = { submit: string; state: string; results?: number; settled?: number | null }
export function Target() {
  const { shot, edit } = useSession()
  return (
    <Pick
      label="플랫폼"
      value={shot.platform}
      options={targets}
      change={(k) =>
        edit((s) => {
          s.platform = k
          const key = Object.keys(s.originals).find((v) => v.startsWith(k + '/'))
          s.model = key ? key.slice(k.length + 1) : targets[k]
        })
      }
    />
  )
}
export function Tools() {
  const { shot } = useSession()
  return <Connection key={shot.id + '/' + shot.platform} target={shot.platform} />
}
function Connection({ target }: { target: Shot['platform'] }) {
  const { modal, notice, update, send } = useStudio()
  const {
    query,
    job,
    versions,
    rev,
    dirty,
    audit,
    exceptions,
    setVersions,
    setDock,
    setTab,
    edit,
    shot,
    move,
  } = useSession()
  const [info, set] = useState<Status | null>(null)
  const [report, setReport] = useState<Diagnostic | null>(null)
  const [remote, bind] = useState(''),
    [node, setNode] = useState(''),
    [checkpoint, pick] = useState('')
  const [category, role] = useState<Sheet['role']>('character')
  const [quote, review] = useState<Quote | null>(null)
  const [submit, recover] = useState(''),
    [result, receive] = useState<Result | null>(null)
  const version = versions[0]?.id
  const canRun = !!version && !dirty && !!audit && !audit.report.hard && !audit.report.rubrics.length
  function call<T>(kind: string, params: Record<string, unknown> = {}) {
    return query<T>({ op: 'connect', request: { kind, ...params } })
  }
  function status() {
    void job('연결 확인 중', async () => {
      set(null)
      review(null)
      setReport(null)
      const data = await call<Status>('status', { target })
      set(data)
      if (data.pending?.length) {
        recover(data.pending[0].submit)
        receive(null)
      }
      if (data.models?.length) pick(data.models[0])
    })
  }
  function test() {
    modal({
      kind: 'confirm',
      title: '로컬 연결 시험을 시작할까요?',
      note: 'ComfyUI의 기본 노드로 64 × 64 시험 PNG 한 장을 처리합니다. 작품 원본과 생성 모델을 사용하지 않습니다.',
      action: '시험 실행',
      run: () =>
        void job('결과 확인 중', async () =>
          setReport(await call<Diagnostic>('local_test', { approved: true }))
        ),
    })
  }
  function generate() {
    modal({
      kind: 'confirm',
      title: '시트 한 장을 생성할까요?',
      note: checkpoint + ' · ' + roles[category] + ' · 발행한 원문으로 로컬 ComfyUI 작업 한 건을 실행합니다.',
      action: '한 장 생성',
      run: () =>
        void job('로컬 작업 중', async () => {
          await call('generate', { version, rev, role: category, checkpoint, exceptions, approved: true })
          setVersions((await query<Stored>({ op: 'load' })).versions)
          setTab('버전')
          notice('새 시트를 작품 에셋과 해당 버전에 연결했습니다.')
        }),
    })
  }
  function price() {
    void job('견적 확인 중', async () => {
      review(null)
      review(await call<Quote>('quote', { remote, node, rev, version }))
    })
  }
  function run() {
    if (!quote || !canRun) return
    const approved = quote
    modal({
      kind: 'confirm',
      title: '이 노드 한 건을 제출할까요?',
      note:
        approved.model +
        ' · ' +
        approved.item +
        ' · 결과 1개\n승인 상한 ' +
        approved.ceiling +
        ' 크레딧을 예약합니다. 접수 후 취소하기 어려울 수 있습니다.' +
        (approved.video ? '\n샘플은 최대 7일간 보관되며 만료 후 최종 영상 생성에 사용할 수 없습니다.' : ''),
      action: '한 건 승인 및 제출',
      run: () =>
        void job('제출 중', async () => {
          review(null)
          try {
            const r = await call<Result>('run', {
              remote,
              node,
              rev,
              version,
              quote: approved.quote,
              ceiling: approved.ceiling,
              approved: true,
              exceptions,
            })
            receive(r)
            recover(r.submit)
          } catch (e) {
            const key = String(e).match(/[0-9a-f-]{36}$/)?.[0]
            if (key) recover(key)
            throw e
          } finally {
            update(await send({ type: 'snapshot' }))
          }
        }),
    })
  }
  return (
    <>
      <Group title="공식 연결" extra={<Plug size={16} />}>
        <Target />
        <button className="btn" onClick={status}>
          <RefreshCw size={14} />
          {targets[target]} 연결 확인
        </button>
        {info && (
          <div className="connect-info">
            {info.ready ? (
              <b className="p-ok">
                <CheckCircle2 size={15} />
                연결됨 {info.version && ' · ' + info.version}
              </b>
            ) : (
              <p className="p-warn">{info.reason || '연결 정보를 확인하세요.'}</p>
            )}
            {info.ready && target === 'dreamina' && (
              <p>
                로그인 확인 · 이미지 {info.images?.length}개, 영상 {info.videos?.length}개 모델
              </p>
            )}
            {info.ready && target === 'newtake' && (
              <p>
                도구 {info.tools}개 · {info.bound ? '프로젝트 확인됨' : '준비 확인 완료'}
              </p>
            )}
            {info.ready && target === 'local' && (
              <p>
                대기·실행 {info.queue}건 · 체크포인트 {info.models?.length}개<br />
                시트 보정 {info.retouch ? '가능' : '노드 필요'}
              </p>
            )}
          </div>
        )}
      </Group>
      {info?.ready && target === 'local' && (
        <>
          <Group title="로컬 시험">
            <button className="btn" disabled={!info.test} onClick={test}>
              PNG 한 장 연결 시험
            </button>
            {report && (
              <div className="connect-result">
                <b>수령 완료 · {report.ms}ms</b>
                <p>
                  {report.width} × {report.height} · {report.bytes}바이트
                </p>
                <small title={report.hash}>SHA-256 · {report.hash.slice(0, 16)}</small>
              </div>
            )}
          </Group>
          <Group title="시트 제작">
            {info.generate ? (
              <>
                <select value={checkpoint} aria-label="체크포인트" onChange={(e) => pick(e.target.value)}>
                  {info.models?.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                <Pick label="저장 분류" options={roles} value={category} change={role} />
                <p>
                  참조가 없는 발행본으로 텍스트 기반 이미지 한 장을 만듭니다. 기본 체크포인트 로더와 호환되는
                  모델을 선택하세요.
                </p>
                <button
                  className="btn primary"
                  disabled={!canRun || !checkpoint || !!shot.refs.length}
                  onClick={generate}
                >
                  v{pad(versions[0]?.number ?? 0)} 한 장 생성
                </button>
              </>
            ) : (
              <p>새 이미지 생성에는 기본 생성 노드와 호환되는 로컬 체크포인트가 필요합니다.</p>
            )}
            {info.retouch && (
              <button className="btn" onClick={() => move(2)}>
                시트 보정으로 이동
              </button>
            )}
          </Group>
        </>
      )}
      {target === 'newtake' && info?.ready && info.canBind && (
        <Group title="작품 연결">
          <Text
            label="Newtake 프로젝트 ID"
            value={remote}
            change={(v) => {
              bind(v)
              set({ ...info, bound: false })
            }}
          />
          <button
            className="btn"
            disabled={!remote.trim()}
            onClick={() => job('작품 확인 중', async () => set(await call<Status>('target', { remote })))}
          >
            이 프로젝트 확인
          </button>
        </Group>
      )}
      {target === 'dreamina' && info?.ready && (
        <>
          <Group title="저장된 노드 한 건">
            <select
              value={shot.model}
              aria-label="공개 모델"
              onChange={(e) => {
                edit((s) => {
                  s.model = e.target.value
                })
                review(null)
              }}
            >
              <option value="Dreamina">공개 모델 선택</option>
              {info.models?.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <p>
              원문, 모델과 비율이 일치하는 단일 출력 노드를 사용합니다. 참조 전송은 지원하지 않습니다. 영상은
              480p 드래프트만 지원합니다. 샘플은 최대 7일간 보관되며 만료 후 최종 영상 생성에 사용할 수
              없습니다.
            </p>
            <Text
              label="프로젝트 UUID"
              value={remote}
              change={(v) => {
                bind(v)
                review(null)
              }}
            />
            <Text
              label="노드 ID"
              value={node}
              change={(v) => {
                setNode(v)
                review(null)
              }}
            />
            <button className="btn" onClick={price} disabled={!version || dirty || !node || !remote}>
              저장된 노드 견적 확인
            </button>
            {quote && (
              <>
                <p>
                  {quote.model} · {quote.count}건 · 최대 {quote.ceiling} 크레딧
                </p>
                <button className="btn primary" onClick={run} disabled={!canRun}>
                  한 건 승인 검토
                </button>
              </>
            )}
          </Group>
          <Group title="이미 제출한 요청">
            {info.pending?.map((j) => (
              <button
                key={j.submit}
                className="btn"
                title={j.submit}
                onClick={() => {
                  recover(j.submit)
                  receive(null)
                }}
              >
                정산 대기 · {j.node} · 최대 {j.ceiling} 크레딧
              </button>
            ))}
            <Text
              label="접수 번호"
              value={submit}
              change={(v) => {
                recover(v)
                receive(null)
              }}
            />
            <button
              className="btn"
              disabled={!submit}
              onClick={() =>
                job('상태 확인 중', async () => {
                  const r = await call<Result>('status_of', { submit })
                  receive(r)
                  if (r.settled != null)
                    set({ ...info, pending: info.pending?.filter((j) => j.submit !== submit) })
                  update(await send({ type: 'snapshot' }))
                })
              }
            >
              결과 조회
            </button>
            {result && (
              <p>
                {result.state} · {result.results ?? 0}개 ·{' '}
                {result.settled == null ? '정산 대기' : result.settled + ' 크레딧 정산'}
              </p>
            )}
          </Group>
        </>
      )}
      {info?.ready && !canRun && target !== 'newtake' && (
        <Group title="제출 전 확인">
          <p>현재 대상을 검사하고 같은 내용의 발행본을 선택하세요.</p>
          <button className="btn" onClick={() => setDock('검사')}>
            <ShieldCheck />
            원문 검사로 이동
          </button>
        </Group>
      )}
    </>
  )
}
