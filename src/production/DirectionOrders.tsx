import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { errorText, titleOf } from '../model'
import { Busy, Modal } from '../ui'
import { useStudio } from '../workbench'
import { previewOrders, type OrderContext, type Proposal } from './direction-orders'
import { listScenes } from './production'
import { useSession } from './session'
import './direction-orders.css'

function Differences({ report }: { report: Proposal['report'] }) {
  const [limit, more] = useState(32)
  const { changes, scenes, cuts, clips, same, automatic, keptScenes, keptClips } = report
  return (
    <section className="orders-comparison" data-qa="orders-diff" aria-label="변경 전후">
      <h3>{changes.length}개 변경 · {scenes}개 씬의 촬영 {cuts}컷 · 타임라인 {clips}컷</h3>
      <p className="muted" data-qa="orders-kept">
        나머지 {keptScenes}개 씬과 편집 {keptClips}컷은 그대로 둡니다.
        {same > 0 && ' 이미 같은 값 ' + same + '개도 유지합니다.'}
      </p>
      <table>
        <thead><tr><th>대상</th><th>항목</th><th>변경 전</th><th>변경 후</th></tr></thead>
        <tbody>
          {changes.slice(0, limit).map(({ target, field, before, after }, i) => (
            <tr key={i} data-qa="orders-change">
              <th scope="row">{target}</th>
              <td>{field}</td>
              <td>{before || '비어 있음'}</td>
              <td>{after}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {changes.length > limit && (
        <button className="btn" onClick={() => more(limit + 32)}>
          변경 더 보기 ({limit} / {changes.length})
        </button>
      )}
      <div className="orders-notes">
        {scenes > 0 && <p>{automatic ? '촬영 설정과 자동 작성 블록 ' + automatic + '개를' : '촬영 설정만'} 바꿉니다. 직접 쓴 문장과 원문은 유지합니다.</p>}
        {clips > 0 && <p>편집판의 원음만 조절합니다. 추가 음향과 교체한 발음은 유지합니다.</p>}
        <p>참조, 발행본, 잠금과 검수 기록은 유지합니다. 저장과 발행은 작업 화면에서 따로 진행하세요.</p>
      </div>
    </section>
  )
}

function OrderDialog({ close }: { close: () => void }) {
  const { active, state, notice } = useStudio()
  const session = useSession()
  const live = useRef<OrderContext | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const main = useRef<HTMLDivElement>(null)
  const pending = useRef(false)
  const id = useId()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [proposal, setProposal] = useState<Proposal>()
  const [applied, setApplied] = useState<{ undo: () => void }>()
  useLayoutEffect(() => {
    live.current = active && {
      profile: state.profile.id, project: active.id, genre: active.genre, revision: state.revision, session,
    }
    return () => { live.current = null }
  })
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0
    if (error && !applied) input.current?.focus()
    else if (proposal) main.current?.focus()
  }, [error, proposal, applied])

  const scenes = listScenes(session.body)
  const clips = session.body.timeline?.clips.length ?? 0
  const subject = scenes.length > 1 ? '1~' + Math.min(3, scenes.length) + '번 씬' : '첫 씬'
  const samples = [
    subject + '의 각 컷은 렌즈를 50mm로 바꾸고 길이는 3초로 맞춰 줘.',
    '첫 장면의 첫 컷은 카메라를 고정하고 ' +
      (scenes[0].shot.cuts[0].actors.length ? '1번 배우가 뛰게 해 줘.' : '조명 강도를 3으로 맞춰 줘.'),
  ]
  if (clips) samples.push(subject + '은 35mm로 하고 타임라인 마지막 컷은 원음을 꺼 줘.')
  function dismiss() {
    live.current = null
    close()
  }
  function change(value: string) {
    setText(value)
    setError('')
    setProposal(undefined)
  }
  async function submit() {
    if (pending.current || applied) return
    pending.current = true
    setWorking(true)
    setError('')
    try {
      if (proposal) {
        const undo = await proposal.apply()
        if (live.current) setApplied({ undo })
      } else {
        const plan = await previewOrders(text, () => live.current)
        if (live.current) setProposal(plan)
      }
    } catch (e) {
      if (live.current) {
        setProposal(undefined)
        setError(errorText(e))
      }
    } finally {
      pending.current = false
      if (live.current) setWorking(false)
    }
  }
  function undo() {
    try {
      applied?.undo()
      dismiss()
      notice('지시로 바꾼 내용을 한 번에 되돌렸습니다.')
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <Modal title="지시로 수정" wide close={dismiss}>
      <div className="dialog-main orders-main" data-qa="orders-dialog" ref={main} tabIndex={-1}>
        <div className="orders-work">
          <strong className="truncate">{active && titleOf(active)}</strong>
          <span>씬 {scenes.length}개 · 타임라인 {clips}컷</span>
        </div>
        {applied ? (
          <p role="status" className="orders-success" data-qa="orders-applied">
            작업 초안에 반영했습니다. 아직 저장하지 않았습니다.
          </p>
        ) : (
          <div className="orders-input">
            <label htmlFor={id}>바꿀 씬이나 컷과 원하는 설정</label>
            <textarea
              id={id} data-qa="orders-input" ref={input} value={text} rows={3} readOnly={working}
              aria-invalid={!!error} aria-describedby={error ? id + '-error' : id + '-help'}
              placeholder={samples[0]}
              onChange={(e) => change(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.metaKey && !proposal && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <p id={id + '-help'} className="muted">씬 번호는 작품 순서, 편집 컷 번호는 타임라인 순서입니다. 둘 다 1부터 셉니다.</p>
          </div>
        )}
        {error && <p role="alert" id={id + '-error'} className="error" data-qa="orders-error">{error}</p>}
        {proposal ? <Differences report={proposal.report} /> : (
          <>
            <div className="orders-examples">
              <h3>예문 넣기</h3>
              {samples.map((sample) => (
                <button key={sample} data-qa="orders-example" disabled={working}
                  onClick={() => { change(sample); input.current?.focus() }}>
                  {sample}
                </button>
              ))}
            </div>
            <details className="orders-guide">
              <summary>지원하는 지시와 한계</summary>
              <p>‘첫 장면’, ‘1번과 3번 씬’, ‘B01-S02’, ‘현재 씬’, ‘모든 씬’으로 지정하세요. 여러 지시는 쉼표나 ‘하고’로 이으세요.</p>
              <p>기본은 씬 안의 모든 촬영 컷입니다. 여러 컷의 길이는 ‘각 컷’이나 ‘2번 컷’으로 지정하세요. 24fps 기준 컷당 1~1,440프레임, 씬당 최대 10분입니다.</p>
              <p>렌즈 8~300mm, 카메라 고정·전진·후진·횡이동·상승, 조명 강도 0~12를 지원합니다. ‘클로즈업’, ‘전신 샷’은 구도 설명을 바꿉니다.</p>
              <p>서기·걷기·뛰기·앉기·손 내밀기는 배우 자세만 바꿉니다. 여러 명이면 배우 번호를 적어 주세요.</p>
              <p>‘타임라인 1~2번 컷은 음소거’, ‘마지막 컷 원음을 60%로’처럼 원음을 0~150%로 조절합니다. 음소거 해제는 100%입니다.</p>
              <p>1,000자 이내로 적어 주세요. 조건이나 부정, 불분명한 대상이나 지원하지 않는 표현이 있으면 전체를 보류합니다.</p>
            </details>
          </>
        )}
      </div>
      <div className="row dialog-footer orders-footer">
        <span className="muted" data-qa="orders-cost">로컬 규칙 · 모델 호출 없음 · 0원</span>
        {applied ? (
          <>
            <button className="btn" data-qa="orders-undo" disabled={!!error} onClick={undo}>
              <Undo2 size={16} aria-hidden />되돌리기
            </button>
            <button className="btn primary" data-qa="orders-done" onClick={dismiss}>작업으로 돌아가기</button>
          </>
        ) : (
          <>
            <button className="btn" data-qa="orders-cancel" onClick={dismiss}>취소</button>
            <button className="btn primary" key={proposal ? 'apply' : 'preview'}
              data-qa={proposal ? 'orders-apply' : 'orders-preview'}
              disabled={working || !!session.busy || !text.trim()} onClick={() => void submit()}>
              {working ? <Busy>확인 중</Busy> : proposal ? '한 번에 적용' : '변경 비교'}
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}

export default function DirectionOrders() {
  const { ready, busy, time } = useSession()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="btn orders-open" data-qa="orders-open" aria-haspopup="dialog"
        disabled={!ready || !!busy} onClick={() => { time.stop(); setOpen(true) }}>
        지시로 수정
      </button>
      {open && <OrderDialog close={() => setOpen(false)} />}
    </>
  )
}
