import { Suspense, lazy, useState, useRef, useEffect } from 'react'
import { CheckCircle2, Plug, RefreshCw, ShieldCheck } from 'lucide-react'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { secs, total, rawOf } from './production'
import { pad, isWeb, roles, targets, type Shot, type Sheet, type Stored } from './production'
import { Group, Pick, Text } from './controls'
import type { Receipt } from './GenerationJobsModel'

const WebBridge = lazy(() => import('./WebBridge').then((m) => ({ default: m.WebBridge })))
const GenerationJobs = lazy(() => import('./GenerationJobs').then((m) => ({ default: m.GenerationJobs })))
const LocalVideo = lazy(() => import('./LocalVideo').then((m) => ({ default: m.LocalVideo })))

type Status = {
  ready: boolean
  authScope?: string
  login?: string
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
}
type Diagnostic = { width: number; height: number; bytes: number; hash: string; ms: number; job: string }
type Quote = { video: boolean; ceiling: number; quote: string; model: string; item: string; count: number; authScope: string; draftVersion: number }
type Result = {
  take?: string
  previous?: string
  image?: boolean
  submit: string
  state: string
  results?: number
  settled?: number | null
}
export function Target() {
  const { shot, edit } = useSession()
  return (
    <>
      <Pick
        label="플랫폼"
        value={shot.platform}
        options={targets}
        change={(k) =>
          edit((s) => {
            s.platform = k
            s.web = !['local', 'dreamina', 'newtake'].includes(k)
            const key = Object.keys(s.originals).find((v) => v.startsWith(k + '/'))
            s.model = key ? key.slice(k.length + 1) : targets[k]
          })
        }
      />
      {shot.platform === 'dreamina' && (
        <Pick
          label="연결 방법"
          value={shot.web ? 'web' : 'cli'}
          options={{ cli: '공식 CLI', web: '브라우저 확장' }}
          change={(v) =>
            edit((s) => {
              s.web = v === 'web'
            })
          }
        />
      )}
    </>
  )
}
type Cursor = { selected: string; select: (key: string) => void }
export function Tools() {
  const { shot } = useSession()
  const { active } = useStudio()
  const [selected, select] = useState('')
  const key = [active?.id, shot.id, shot.platform, isWeb(shot)].join('/')
  return (
    <Suspense fallback={<p className="p-sub">제작 도구 불러오는 중</p>}>
      <ToolsForTarget key={key} selected={selected} select={select} />
      <LocalVideo />
    </Suspense>
  )
}
function ToolsForTarget(cursor: Cursor) {
  const { shot } = useSession()
  if (isWeb(shot))
    return (
      <>
        <Group title="전달 대상">
          <Target />
        </Group>
        <WebBridge key={shot.id + '/' + shot.platform} />
        <GenerationJobs {...cursor} />
      </>
    )
  return <Connection key={shot.id + '/' + shot.platform} target={shot.platform} {...cursor} />
}
function Connection({ target, ...cursor }: { target: Shot['platform'] } & Cursor) {
  const { modal, notice, update, send, budget, fail } = useStudio()
  const {
    query,
    reviewTake,
    busy,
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
  const [restored, restore] = useState<Receipt | null>(null)
  const [submit, recover] = useState(''),
    [result, receive] = useState<Result | null>(null)
  const version = versions[0]?.id
  const existing = restored?.version === version && restored?.remote === remote && restored?.node === node
    ? restored : null
  function restoreDraft(row: Receipt) {
    if (!row.draft || row.version !== version || row.scene !== shot.id) return
    review(null)
    bind(row.remote)
    setNode(row.node)
    restore(row)
    notice(info?.ready ? '기존 초안 번호를 불러왔습니다. 견적은 새로 확인하세요.' : '초안 번호를 불러왔습니다. Dreamina 연결을 확인하세요.')
  }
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
  const epoch = budget?.mode && budget.mode !== 'manual' ? budget.epoch : undefined
  async function syncBudget() {
    update(await send({ type: 'snapshot' }))
  }
  const [alternate, setAlternate] = useState('')
  const [retry, allowRetry] = useState(false)
  const [watch, track] = useState<{ epoch: string; submit: string; until: number } | null>(null)
  const current = useRef({ info, version, dirty, epoch, busy, reviewTake })
  current.current = { info, version, dirty, epoch, busy, reviewTake }
  const refresh = async () => {
    const data = await query<Stored>({ op: 'load' })
    setVersions(data.versions)
  }
  useEffect(() => {
    allowRetry(false)
    setAlternate('')
    review(null)
  }, [epoch, version, remote, node, rev, dirty])
  useEffect(() => {
    if (!watch) return
    if (watch.epoch !== epoch) {
      track(null)
      return
    }
    let active = true,
      timer = 0
    async function poll(order: NonNullable<typeof watch>) {
      if (!active) return
      if (Date.now() > order.until) {
        track(null)
        notice('자동 조회를 마쳤습니다. 접수 번호로 결과를 확인하세요.', true)
        return
      }
      const context = current.current
      if (context.busy) {
        timer = window.setTimeout(() => poll(order), 3000)
        return
      }
      try {
        const row = await call<Result>('follow', { submit: order.submit, epoch: order.epoch })
        if (!active) return
        receive(row)
        recover(row.submit)
        if (row.take || row.previous) await refresh()
        if (!active) return
        if (row.settled == null) {
          if (row.previous) notice('첫 시트가 단색이어서 지정한 두 번째 노드를 제출했습니다.')
          if (row.submit !== order.submit) track({ ...order, submit: row.submit })
          else timer = window.setTimeout(() => poll(order), 5000)
        } else {
          track(null)
          const ctx = current.current
          if (row.take && !ctx.dirty && !ctx.busy && ctx.epoch === order.epoch && ctx.version === version)
            ctx.reviewTake(row.take)
          else
            notice(
              row.image
                ? '받은 시트를 검수에서 확인하세요.'
                : '영상은 03_테이크에 저장한 뒤 수령 목록에서 연결하세요.'
            )
        }
      } catch (e) {
        if (!active) return
        track(null)
        const key = String(e).match(/[0-9a-f-]{36}$/)?.[0]
        if (key) recover(key)
        fail(e)
      } finally {
        if (active) await syncBudget().catch(fail)
      }
    }
    timer = window.setTimeout(() => poll(watch), 3000)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [watch, epoch])
  function produce() {
    if (!epoch || budget?.stopped || !canRun) return
    void job('견적 확인 및 제출 중', async () => {
      try {
        review(null)
        const r = await call<Result>('produce', {
          remote,
          node,
          rev,
          version,
          epoch,
          exceptions,
          alternate: retry ? alternate.trim() : null,
        })
        receive(r)
        recover(r.submit)
        allowRetry(false)
        track({ epoch, submit: r.submit, until: Date.now() + 600000 })
      } catch (e) {
        const key = String(e).match(/[0-9a-f-]{36}$/)?.[0]
        if (key) recover(key)
        throw e
      } finally {
        await syncBudget()
      }
    })
  }
  function generate() {
    if (epoch) {
      if (budget?.stopped) return
      let id = ''
      void job('로컬 생성과 기술 검사 중', async () => {
        try {
          const r = await call<{ id: string; attempts: number }>('generate', {
            version,
            rev,
            role: category,
            checkpoint,
            exceptions,
            epoch,
            approved: false,
          })
          setVersions((await query<Stored>({ op: 'load' })).versions)
          id = r.id
          notice('로컬 시트 ' + r.attempts + '장 생성 및 검사 완료')
        } finally {
          await syncBudget()
        }
      }).then(() => {
        if (id) reviewTake(id)
      })
      return
    }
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
  const seconds = secs(total(shot.cuts))
  const video = shot.model === 'seedance_2.5_draft' && !!info?.videos?.includes(shot.model)
  const draftBlocked =
    shot.refs.length || shot.branch
      ? '참조와 수정 이력은 브라우저 확장으로 전달하세요.'
      : seconds < 4 || seconds > 30 || !Number.isInteger(seconds)
        ? '초안은 4초에서 30초까지 1초 단위로 저장하세요.'
        : ''
  function prepare() {
    if (!canRun || !video || draftBlocked || !remote) return
    if (existing) {
      void job('저장한 초안 확인 중', async () => {
        review(null)
        await call('prepare', { rev, version, remote, exceptions, existing: existing.node, approved: true })
        restore({ ...existing, state: 'saved' })
        notice('기존 초안을 확인했습니다. 새 견적을 확인하세요.')
      })
      return
    }
    modal({
      kind: 'confirm',
      title: '영상 초안을 한 건 저장할까요?',
      note:
        'Dreamina · ' +
        remote +
        '\n' +
        shot.model +
        ' · 480p 드래프트 · ' +
        seconds +
        '초 · ' +
        shot.aspect +
        ' · v' +
        pad(versions[0].number) +
        '\n원문만 전송합니다. 생성과 결제는 진행하지 않습니다.\n\n' +
        rawOf(shot),
      action: '초안 한 건 저장',
      run: () =>
        void job('초안 저장 확인 중', async () => {
          review(null)
          const draft = await call<{ node: string }>('prepare', {
            rev,
            version,
            remote,
            login: info?.login,
            exceptions,
            approved: true,
          })
          setNode(draft.node)
          notice('초안을 확인했습니다. 저장된 노드의 견적을 확인하세요.')
        }),
    })
  }
  function price() {
    void job('견적 확인 중', async () => {
      review(null)
      const result = await call<Quote>('quote', { remote, node, rev, version })
      if (result.authScope !== info?.authScope) {
        set(null)
        throw new Error('연결 계정이 바뀌었습니다. Dreamina 연결을 다시 확인하세요.')
      }
      review(result)
    })
  }
  function run() {
    if (!quote || !canRun) return
    const approved = quote
    modal({
      kind: 'confirm',
      title: '이 노드 한 건을 제출할까요?',
      note:
        'Dreamina · 계정 범위 ' + approved.authScope + ' · v' + pad(versions[0].number) +
        ' · 원격 초안 ' + approved.draftVersion + '\n' +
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
      {budget?.stopped && (
        <Group title="실행 중단">
          <p className="p-warn">{budget.stopped}</p>
          <button className="btn" onClick={() => modal({ kind: 'budget' })}>
            한도와 실행 방식 확인
          </button>
        </Group>
      )}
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
                로그인 확인 · 계정 범위 {info.authScope}<br />
                이미지 {info.images?.length}개, 영상 {info.videos?.length}개 모델
              </p>
            )}
            {info.ready && target === 'newtake' && (
              <p>
                도구 {info.tools}개 · {info.bound ? '프로젝트 확인됨' : '준비 확인 완료'} · 입력·제출·회수
                미지원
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
      <GenerationJobs
        {...cursor}
        tracking={!!watch}
        refresh={submit}
        authScope={info?.authScope}
        restoreDraft={target === 'dreamina' ? restoreDraft : undefined}
      />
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
                {epoch && (
                  <p>
                    시트를 검사하고 전체가 단색이면 같은 원문으로 최대 두 번 더 시도합니다. 결과는 모두
                    보존합니다.
                  </p>
                )}
                <button
                  className="btn primary"
                  disabled={!canRun || !checkpoint || !!shot.refs.length || !!budget?.stopped}
                  onClick={generate}
                >
                  v{pad(versions[0]?.number ?? 0)} {epoch ? '생성 후 검사' : '한 장 생성'}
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
          <Group title="Dreamina 초안과 견적">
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
            <p>한 번에 한 건씩 진행합니다. 영상은 480p 드래프트로 저장되고 최대 7일간 보관됩니다.</p>
            <Text
              label="프로젝트 UUID"
              value={remote}
              change={(v) => {
                bind(v.trim().toLowerCase())
                setNode('')
                restore(null)
                review(null)
              }}
            />
            {video && (
              <>
                <p>
                  {shot.aspect} · {seconds}초 · 참조 {shot.refs.length}개
                </p>
                {draftBlocked ? (
                  <p className="p-warn">{draftBlocked}</p>
                ) : (
                  <button className="btn" onClick={prepare} disabled={!canRun || !remote || !!watch}>
                    {existing ? '기존 초안 확인' : '영상 초안 저장'}
                  </button>
                )}
              </>
            )}
            <Text
              label="노드 ID"
              value={node}
              change={(v) => {
                setNode(v.trim())
                restore(null)
                review(null)
              }}
            />
            {epoch ? (
              <>
                <p>
                  {budget?.mode === 'auto'
                    ? '자동 · 잔여 ' + budget.remaining + ' 크레딧'
                    : '무승인 · 별도 견적 승인 없이 과금됩니다.'}
                </p>
                {info.images?.includes(shot.model) && !exceptions.length && (
                  <>
                    <label className="mode-consent">
                      <input
                        type="checkbox"
                        checked={retry}
                        disabled={!!watch}
                        onChange={(e) => allowRetry(e.target.checked)}
                      />
                      첫 시트가 단색이면 다른 노드로 한 번 더 생성합니다. 최대 2건 과금에 동의합니다.
                    </label>
                    {retry && (
                      <Text
                        label="같은 원문과 모델을 쓰는 대체 노드 ID"
                        value={alternate}
                        change={setAlternate}
                      />
                    )}
                  </>
                )}
                <button
                  className="btn primary"
                  disabled={
                    !canRun ||
                    !node ||
                    !remote ||
                    !!budget?.stopped ||
                    !!watch ||
                    (retry && (!alternate.trim() || alternate.trim() === node.trim()))
                  }
                  onClick={produce}
                >
                  {retry ? '새 견적으로 최대 두 건 제출' : '새 견적으로 한 건 제출'}
                </button>
                {watch && (
                  <>
                    <p>결과와 정산을 확인하는 중입니다. 이 패널을 닫으면 자동 조회도 멈춥니다.</p>
                    <button
                      className="btn"
                      onClick={async () => {
                        track(null)
                        try {
                          await send({ type: 'stop' })
                          await syncBudget()
                          notice('후속 실행을 중단했습니다. 접수한 작업은 결과를 확인하세요.')
                        } catch (e) {
                          fail(e)
                        }
                      }}
                    >
                      후속 실행 중단
                    </button>
                  </>
                )}
              </>
            ) : (
              <button className="btn" onClick={price} disabled={!version || dirty || !node || !remote}>
                저장된 노드 견적 확인
              </button>
            )}
            {!epoch && quote && (
              <>
                <p className="quoted-cost" role="status">
                  {quote.model} · {quote.count}건 · 최대 {quote.ceiling} 크레딧<br />
                  원격 초안 {quote.draftVersion} · 계정 범위 {quote.authScope} · 미제출
                </p>
                <button className="btn primary" onClick={run} disabled={!canRun}>
                  한 건 승인 검토
                </button>
              </>
            )}
          </Group>
          {submit && watch && (
            <Group title="자동 조회">
              <p>
                {result?.state === 'submitted' ? '접수됨' : '진행 확인 중'} · {submit}
              </p>
            </Group>
          )}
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
