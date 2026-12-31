import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useStudio } from '../workbench'
import { Group } from './controls'
import { pad, verdicts, type Stored, type Version } from './production'
import { useSession } from './session'
import './LocalVideo.css'

const states = {
  unknown: '접수 확인 필요',
  queued: '접수 완료 · 대기 중',
  running: 'AI 화질 개선 중',
  ready: '처리 완료 · 수령 대기',
  received: '수령 완료',
  failed: '처리 실패',
}
type VideoJob = {
  job: string
  scene: string
  version: string
  take: string | null
  state: keyof typeof states
  clip: { width: number; height: number; frames: number }
  result: { id: string; code: string; hash: string; file: string } | null
}
type Source = { id: string; version: string; take: string | null; hash: string; label: string }
function inputs(versions: Version[]) {
  const choices: Source[] = []
  for (const v of versions) {
    if (v.branch?.kind === 'upscale_promote') continue
    const name = 'v' + pad(v.number) + ' · '
    if (v.preview)
      choices.push({
        id: v.id, version: v.id, take: null, hash: v.preview.digest,
        label: name + '3D 프리비즈 · ' + v.preview.frames + 'f',
      })
    for (const t of v.results) {
      if (t.kind === 'video')
        choices.push({
          id: t.id, version: v.id, take: t.id, hash: t.hash,
          label: name + t.code + (t.duration > 0 ? ' · ' + t.duration.toFixed(2) + '초' : ''),
        })
    }
  }
  return choices
}

export function LocalVideo() {
  const { shot } = useSession()
  return <VideoPanel key={shot.id} />
}

function VideoPanel() {
  const { modal, notice } = useStudio()
  const { query, job, busy, flags, versions, shot, setVersions, reviewTake } = useSession()
  const [jobs, setJobs] = useState<VideoJob[] | null>(null)
  const [selection, select] = useState('')
  const [probe, setProbe] = useState('')
  const [error, setError] = useState('')
  const [reload, retry] = useState(0)
  const choices = inputs(versions)
  const source = choices.find((v) => v.id === selection) ?? choices[0]
  const find = (s: Source) => jobs?.find((j) => j.version === s.version && j.take === s.take)
  const row = source && find(source)
  const receipt = row?.result
  const take = versions.find((v) => v.id === row?.version)?.results.find((t) => t.id === receipt?.id)
  const waiting = row && ['queued', 'running', 'unknown'].includes(row.state) ? row.job : ''
  const locked = !!busy || !jobs

  function receive(next: VideoJob) {
    setJobs((prev) => [next, ...(prev ?? []).filter((j) => j.job !== next.job)])
    setError('')
  }

  useEffect(() => {
    let live = true
    setError('')
    query<VideoJob[]>({ op: 'local_video', request: { kind: 'list' } })
      .then((items) => {
        if (!live) return
        const rows = items.filter((j) => j.scene === shot.id)
        setJobs(rows)
        const resume = rows.find((j) => !['received', 'failed'].includes(j.state)) ?? rows[0]
        if (resume) select(resume.take ?? resume.version)
      })
      .catch((e) => { if (live) setError(String(e)) })
    return () => { live = false }
  }, [query, shot.id, reload])

  // On re-entry, only look up the original job. A timeout never cancels the shared server.
  useEffect(() => {
    if (!waiting) return
    let live = true
    const until = Date.now() + 240000
    let timer = window.setTimeout(poll, 500)
    async function poll() {
      if (!live) return
      if (Date.now() >= until) {
        setError('자동 조회를 마쳤습니다. 상태 조회로 이어서 확인하세요.')
        return
      }
      if (!flags.current.busy) {
        try {
          const next = await query<VideoJob>({ op: 'local_video', request: { kind: 'status', job: waiting } })
          if (!live) return
          receive(next)
          if (next.state !== 'queued' && next.state !== 'running') return
        } catch (e) {
          if (live) setError(String(e))
          return
        }
      }
      timer = window.setTimeout(poll, 3000)
    }
    return () => { live = false; clearTimeout(timer) }
  }, [query, waiting, flags])

  function check() {
    void job('영상 노드와 모델 확인 중', async () => {
      setProbe('')
      const data = await query<{ model: string; queue: number }>({ op: 'local_video', request: { kind: 'probe' } })
      setProbe(data.model + ' · 대기 및 실행 ' + data.queue + '건')
    })
  }
  function submit(s: Source) {
    modal({
      kind: 'confirm',
      title: '이 영상을 로컬에서 보정할까요?',
      note: s.label + '\nComfyUI에서 앞부분 최대 3초를 축소한 뒤 realesr-general-x4v3.pth로 4배 확대합니다. 원본을 유지하고 무음 480p 테이크 한 건을 추가합니다.',
      action: 'AI 화질 개선 시작',
      run: () => void job('영상 축소 및 로컬 접수 중', async () => {
        const { version, take, hash } = s
        receive(await query<VideoJob>({
          op: 'local_video', request: { kind: 'submit', version, take, hash, approved: true },
        }))
      }),
    })
  }
  function follow(kind: 'status' | 'collect') {
    if (!row) return
    void job(kind === 'status' ? '보정 상태 조회 중' : '보정 영상 확인 및 수령 중', async () => {
      const request = kind === 'status' ? { kind, job: row.job } : { kind, job: row.job, approved: true }
      const next = await query<VideoJob>({ op: 'local_video', request })
      receive(next)
      if (next.result) {
        setVersions((await query<Stored>({ op: 'load' })).versions)
        notice(next.result.code + ' 보정본을 03_테이크에 저장했습니다.')
      }
    })
  }

  return (
    <Group title="로컬 AI 화질 개선" extra={<button id="lv-probe" disabled={!!busy} onClick={check}>모델 확인</button>}>
      <div className="local-video" aria-busy={!!busy}>
        {probe && <p className="p-ok">{probe}</p>}
        {source ? (
          <>
            <label className="p-text">
              보정할 영상
              <select id="lv-source" disabled={locked} value={source.id} onChange={(e) => { select(e.target.value); setError('') }}>
                {choices.map((s) => {
                  const item = find(s)
                  return <option key={s.id} value={s.id}>{s.label}{item && ' · ' + states[item.state]}</option>
                })}
              </select>
            </label>
            <p>앞부분 2~3초를 축소한 뒤 AI로 4배 확대합니다. 원본은 유지하고 무음 480p · 24fps 후처리본을 저장합니다. 로컬 처리 · 0원</p>
            {row && (
              <div className="connect-result" id="lv-state" data-state={row.state} data-job={row.job} aria-live="polite">
                <b className={row.state === 'failed' || row.state === 'unknown' ? 'p-warn' : ''}>
                  {states[row.state]}{receipt && ' · ' + receipt.code}{take && ' · ' + verdicts[take.status]}
                </b>
                <p>{row.clip.width} × {row.clip.height} · {row.clip.frames}프레임</p>
                <small>작업 번호 {row.job}</small>
                {receipt && <small title={receipt.hash}>{receipt.file}</small>}
                {row.state === 'unknown' && <p>다시 제출하지 않고 기존 번호로 확인합니다.</p>}
                {row.state === 'failed' && <p>ComfyUI 이력과 설치 모델을 확인하세요.</p>}
              </div>
            )}
            {(!row || row.state === 'failed') && (
              <button className="btn primary" id="lv-submit" disabled={locked} onClick={() => submit(source)}>
                {row ? '보정 다시 요청' : 'AI 화질 개선'}
              </button>
            )}
            {waiting && (
              <button className="btn" id="lv-status" disabled={locked} onClick={() => follow('status')}>
                <RefreshCw size={14} /> 상태 조회
              </button>
            )}
            {row?.state === 'ready' && (
              <button className="btn primary" id="lv-collect" disabled={locked} onClick={() => follow('collect')}>
                새 테이크로 수령
              </button>
            )}
            {receipt && (
              <button className="btn" id="lv-review" disabled={locked} onClick={() => reviewTake(receipt.id)}>
                05 검수에서 열기
              </button>
            )}
          </>
        ) : <p>03에서 촬영 후 04에서 발행하거나 발행판에 영상 테이크를 연결하세요.</p>}
        {error && <p className="p-warn" role="alert">{error}</p>}
        {!jobs && error && <button className="btn" onClick={() => retry((n) => n + 1)}>작업 목록 다시 읽기</button>}
      </div>
    </Group>
  )
}
