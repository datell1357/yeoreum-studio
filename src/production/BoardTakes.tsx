import { useEffect, useState } from 'react'
import { ArrowRight, GitBranch, Lock, ScanEye } from 'lucide-react'
import { Modal } from '../ui'
import { useSession } from './session'
import { useStudio } from '../workbench'
import { branchDraft, branchNames, sourceVersion, takeQuery, type Subject } from './frames'
import { pad, verdicts, type Lineage, type Shot } from './production'
import { costText, verifiedTake, type Receipt } from './GenerationJobsModel'

export function useBranch() {
  const { notice } = useStudio()
  const { dirty, edit, versions, query, job, setTab, setDock, move, reviewDrafts } = useSession()
  return async function branch(subject: Subject, kind: Lineage) {
    const { take } = subject
    const scores = take.scores
    if (!scores || reviewDrafts.has(take.id)) {
      notice('검수에서 판정을 먼저 저장하세요.', true)
      return
    }
    if (dirty) {
      notice('현재 변경을 저장한 뒤 분기하세요.', true)
      return
    }
    let changed = false
    await job('분기할 원본을 확인하는 중', async () => {
      const from = sourceVersion(subject, kind, versions)
      const basis = await takeQuery<Shot>(query, 'basis', { version: from.id })
      edit((s) => branchDraft(s, { version: from, take }, kind, scores, basis), '', true)
      changed = true
    })
    if (!changed) return
    setTab('블록')
    setDock('검사')
    move(4)
    notice(branchNames[kind] + ' 초안을 열었습니다. 원문과 참조를 검토하세요.')
  }
}
export function canPromote({ version, take }: Subject) {
  return (
    take.locked &&
    take.status === 'passed' &&
    take.kind === 'video' &&
    take.tier === 'draft_480p' &&
    !/seedance|시드?댄스/i.test(version.model.normalize().replace(/[ ._-]/g, ''))
  )
}

export function BoardTakes() {
  const { versions, reviewTake, reviewDrafts, busy, takeId, query, job } = useSession()
  const [open, show] = useState(false)
  const [selected, choose] = useState('')
  const branch = useBranch()
  const subjects = versions
    .flatMap((version) => version.results.map((take) => ({ take, version })))
    .sort((a, b) => b.take.code.localeCompare(a.take.code, undefined, { numeric: true }))
  const locked = subjects.find((x) => x.take.locked)
  const subject = subjects.find((x) => x.take.id === selected) ?? locked ?? subjects[0]
  const [receipts, setReceipts] = useState<Receipt[] | null>(null)
  const official = open && subject?.take.adapter === 'mcp_cli'
  useEffect(() => {
    if (!official) return
    let active = true
    setReceipts(null)
    void query<Receipt[]>({ op: 'connect', request: { kind: 'jobs' } })
      .then((rows) => { if (active) setReceipts(rows) })
      .catch(() => { if (active) setReceipts([]) })
    return () => { active = false }
  }, [official, query])
  if (!subject) return null
  const { take, version } = subject
  const receipt = receipts?.find((r) => r.take === take.id && r.version === version.id && r.scene === version.scene)
  const ready = take.scores && !reviewDrafts.has(take.id)
  async function openReview() {
    if (official) {
      if (!receipt) return
      let verified = ''
      await job('발행판과 수령 원본 확인 중', async () => {
        verified = await verifiedTake(query, receipt)
      })
      if (verified !== take.id) return
    }
    show(false)
    reviewTake(take.id)
  }
  return (
    <>
      <button
        className="btn"
        aria-label="테이크와 분기"
        onClick={() => {
          choose(takeId)
          show(true)
        }}
      >
        {locked ? <Lock size={14} /> : <GitBranch size={14} />}테이크 {subjects.length}
      </button>
      {open && (
        <Modal title="테이크와 분기" close={() => show(false)} lock={!!busy}>
          <div className="dialog-main board-takes">
            <label className="field">
              현재 씬
              <select aria-label="분기할 테이크" value={take.id} onChange={(e) => choose(e.target.value)}>
                {subjects.map((x) => (
                  <option key={x.take.id} value={x.take.id}>
                    {x.take.code} · v{pad(x.version.number)} ·{' '}
                    {x.take.locked ? '확정 잠금' : verdicts[x.take.status]}
                  </option>
                ))}
              </select>
            </label>
            <span className="note muted">
              {version.model} · {take.width} × {take.height} · {take.kind === 'video' ? '영상' : '시트'}
            </span>
            {official && (receipt ? (
              <div className="note muted">
                <p>Dreamina · {receipt.method === 'official' ? '공식 파일 수령' : '사용자 확인'}</p>
                <p>{costText(receipt)}</p>
                <p>접수 {receipt.submit}</p>
                {receipt.blocked && <p className="p-warn">{receipt.blocked}</p>}
              </div>
            ) : (
              <p className="note muted">{receipts ? '일치하는 접수 기록을 찾지 못했습니다.' : '수령 기록 확인 중'}</p>
            ))}
            <div className="row">
              {(['incremental_edit', 'fresh_root', 'upscale_promote'] as const).map((k) =>
                k === 'upscale_promote' && !canPromote(subject) ? null : (
                  <button
                    className="btn"
                    disabled={!ready || !!busy}
                    key={k}
                    onClick={() => {
                      show(false)
                      void branch(subject, k)
                    }}
                  >
                    {k === 'upscale_promote' ? <ArrowRight size={14} /> : <GitBranch size={14} />}
                    {k === 'upscale_promote' ? '1080p 승격' : branchNames[k]}
                  </button>
                )
              )}
            </div>
            <p className="note muted">
              {ready
                ? '작은 수정은 직전 결과를 이어 쓰고, 큰 변경은 처음 발행한 원문과 시트를 불러옵니다. 새 판의 초안만 만듭니다.'
                : '검수에서 판정을 저장한 후 다음 판을 만들 수 있습니다.'}
            </p>
          </div>
          <div className="row dialog-footer">
            <button className="btn" onClick={() => show(false)}>
              닫기
            </button>
            <button
              className="btn primary btn--primary"
              disabled={!!busy || (official && (!receipt || !!receipt.blocked))}
              onClick={openReview}
            >
              <ScanEye size={14} />
              {take.locked ? '확정본 검수' : '검수와 잠금'}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
