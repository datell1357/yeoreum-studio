import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Link2, Plug, ShieldCheck, Unplug } from 'lucide-react'
import { Modal } from '../ui'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { targets, roles, pad, type Stored, type Sheet } from './production'
import { Group, Pick } from './controls'

const phases = {
  pairing: '연결 코드 발급',
  connected: '기존 탭 선택 대기',
  filling: '원문과 참조 입력 중',
  waiting: '입력 완료 · 직접 생성 대기',
  receiving: '파일 회수 중',
  done: '회수 완료',
  expired: '연결 시간 만료',
  failed: '연결 중단',
}
type Media = 'video' | 'image'
type Transfer = {
  state: keyof typeof phases
  code?: string
  expires: number
  version: string
  platform: keyof typeof targets
  media: Media
  error?: string
  result?: { id: string; code: string; file: string }
}
export function WebBridge() {
  const {
    query,
    versions,
    rev,
    dirty,
    audit,
    exceptions,
    shot,
    busy,
    job,
    setVersions,
    allVersions,
    setDock,
    reviewTake,
  } = useSession()
  const { fail, notice, update, send, budget } = useStudio()
  const automatic = useRef<string | undefined>(undefined)
  const [transfer, set] = useState<Transfer | null>(null),
    [media, pick] = useState<Media>('video'),
    [role, category] = useState<Sheet['role']>('character')
  const [confirm, ask] = useState(false),
    [path, locate] = useState('')
  const version = versions[0]
  const parent =
    version?.branch && version.branch.kind !== 'fresh_root'
      ? allVersions.flatMap((v) => v.results).find((t) => t.id === version.branch?.take)
      : null
  const list = version?.refs.map((r) => roles[r.role] + ' · ' + r.name) ?? []
  if (parent) list.push(parent.code + ' · ' + (parent.kind === 'video' ? '직전 영상' : '직전 이미지'))
  const canPrepare =
    !!version &&
    !dirty &&
    !!audit &&
    !audit.report.hard &&
    !audit.report.rubrics.length &&
    version.platform === shot.platform &&
    version.model === shot.model
  const running = !!transfer && !['done', 'failed', 'expired'].includes(transfer.state)
  const consumed = useRef('')
  const active = useRef(0)
  const result = transfer?.result
  function request<T = Transfer | null>(kind: string, extra: object = {}) {
    return query<T>({ op: 'bridge', request: { kind, ...extra } })
  }
  useEffect(() => {
    const num = ++active.current
    let timer = 0
    async function poll() {
      try {
        const value = await request('status')
        if (num !== active.current) return
        set(value)
        if (value && !['done', 'expired', 'failed'].includes(value.state))
          timer = window.setTimeout(poll, 750)
      } catch (e) {
        if (num === active.current) fail(e)
      }
    }
    void poll()
    return () => {
      active.current++
      clearTimeout(timer)
    }
  }, [query, running])
  useEffect(() => {
    if (!result || consumed.current === result.id) return
    consumed.current = result.id
    void query<Stored>({ op: 'load' })
      .then(async (data) => {
        setVersions(data.versions)
        update(await send({ type: 'snapshot' }))
        if (
          automatic.current &&
          automatic.current === budget?.epoch &&
          !dirty &&
          version?.id === transfer?.version &&
          !budget?.stopped
        )
          reviewTake(result.id)
        automatic.current = undefined
      })
      .catch(fail)
  }, [query, result?.id])
  function prepare() {
    if (!canPrepare || running) return
    void job('로컬 연결 준비 중', async () => {
      automatic.current = budget?.epoch
      set(await request('prepare', { media, role, rev, version: version.id, exceptions, approved: true }))
      ask(false)
    })
  }
  function cancel() {
    void job('연결 종료 중', async () => {
      automatic.current = undefined
      await request('cancel')
      active.current++
      set(null)
      notice('앱의 입력 및 회수 권한을 해제했습니다.')
    })
  }
  const state = transfer?.state
  return (
    <>
      <Group title="브라우저 확장" extra={<Plug size={16} />}>
        <p>로그인한 기존 탭 한 곳에 입력합니다. 생성과 결제는 해당 탭에서 직접 진행하세요.</p>
        <details
          className="extension-location"
          onToggle={(e) => {
            if (e.currentTarget.open && !path) request<string>('location').then(locate).catch(fail)
          }}
        >
          <summary>Chrome · Aside 확장 설치</summary>
          <p>
            확장 관리에서 압축해제된 확장 프로그램 로드로 아래 폴더를 선택하세요. 브라우저 다운로드 폴더는
            Mac의 기본 다운로드 폴더여야 합니다.
          </p>
          {path && <input readOnly aria-label="확장 폴더" onFocus={(e) => e.target.select()} value={path} />}
        </details>
        {transfer && (
          <div className="bridge-state" data-state={state}>
            <strong>
              {targets[transfer.platform]} · {phases[transfer.state]}
            </strong>
            {state === 'pairing' && (
              <>
                <p>5분 안에 확장에서 일회용 코드를 입력하세요.</p>
                <input
                  readOnly
                  aria-label="일회용 연결 코드"
                  className="mono"
                  autoComplete="off"
                  spellCheck={false}
                  value={transfer.code ?? ''}
                  onFocus={(e) => e.target.select()}
                  onClick={(e) => e.currentTarget.select()}
                />
              </>
            )}
            {state === 'connected' && <p>확장에서 입력할 탭을 선택하세요. 원문과 참조 칸은 비워 두세요.</p>}
            {state === 'waiting' && (
              <p>
                직접 생성한 뒤 확장에서 받을 {transfer.media === 'video' ? '영상' : '시트'} 한 건을
                지정하세요. 입력으로 크레딧을 차감하지 않습니다.
              </p>
            )}
            {state === 'receiving' && <p>다운로드가 끝나면 원본을 확인하고 이동합니다.</p>}
            {state === 'expired' && <p>확장에서 연결을 종료하고 새 코드를 발급하세요.</p>}
            {transfer.error && (
              <p role="alert" className="p-warn">
                {transfer.error}
              </p>
            )}
            {result && (
              <>
                <p className="path-note">{result.file}</p>
                <button
                  className="btn"
                  disabled={!versions.some((v) => v.id === transfer.version)}
                  onClick={() => reviewTake(result.id)}
                >
                  {result.code} 검수
                  <ArrowRight />
                </button>
              </>
            )}
            {running && (
              <button className="btn" onClick={cancel}>
                <Unplug />
                연결 종료
              </button>
            )}
          </div>
        )}
      </Group>
      {!running && (
        <Group title="웹 입력과 회수">
          <Pick
            label="받을 결과"
            value={media}
            options={{ video: '영상 · MP4', image: '시트 · PNG, JPEG' }}
            change={pick}
          />
          {media === 'image' && <Pick label="저장 분류" value={role} options={roles} change={category} />}
          {canPrepare ? (
            <button className="btn primary" onClick={() => ask(true)} disabled={!!busy}>
              <Link2 />v{pad(version.number)} 연결 준비
            </button>
          ) : (
            <>
              <p>대상과 원문을 검사하고 같은 내용으로 발행하세요.</p>
              <button className="btn" onClick={() => setDock('검사')}>
                <ShieldCheck />
                원문 검사로 이동
              </button>
            </>
          )}
        </Group>
      )}
      {confirm && version && (
        <Modal title="외부 전달 확인" close={() => ask(false)} lock={!!busy}>
          <div className="dialog-main transfer-check">
            <h3>
              {targets[version.platform]}
              {targets[version.platform] === version.model ? '' : ' · ' + version.model} · v
              {pad(version.number)}
            </h3>
            <p className="note">
              확장에서 선택한 탭으로 아래 원문과 파일을 보냅니다. 첨부하는 즉시 서비스에 업로드될 수 있습니다.
              생성과 결제는 직접 확인하세요.
            </p>
            <pre>{version.raw}</pre>
            <strong>참조 {list.length}개</strong>
            {list.map((r, i) => (
              <div key={i}>
                {pad(i + 1)} · {r}
              </div>
            ))}
            <p className="note muted">
              {media === 'video'
                ? 'MP4 한 건을 작품의 03_테이크로 옮깁니다.'
                : '이미지 한 건을 작품 에셋의 ' + roles[role] + ' 분류로 옮깁니다.'}
            </p>
          </div>
          <div className="dialog-footer row">
            <button className="btn" onClick={() => ask(false)} disabled={!!busy}>
              취소
            </button>
            <button className="btn primary btn--primary" disabled={!canPrepare || !!busy} onClick={prepare}>
              전달 동의 및 연결
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
