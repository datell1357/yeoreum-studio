import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  Lock,
  LockOpen,
  MessageSquarePlus,
  FilePlus2,
  BookOpenCheck,
  Film,
  AlertTriangle,
  Check,
  X,
  GitBranch,
} from 'lucide-react'
import { Busy, Empty, IconButton } from '../ui'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { pad, stamp, verdicts, type Take, type Version } from './production'
import {
  takeQuery,
  checks,
  scoreLabels,
  failures,
  branchNames,
  startScores,
  type Feedback,
  type Subject,
} from './frames'
import { Group } from './controls'
import { useBranch, canPromote } from './BoardTakes'
import { ReviewPlayer, type Controller } from './ReviewPlayer'
import { ReviewChanges, type Selection } from './ReviewChanges'
import { ContinuityDialog } from './ContinuityDialog'
import { firstUsable, savedRange, tailRequest, usage, type Choice, type ReviewProof } from './ReviewRange'
import { FeedbackDialog, ImportTake } from './ReviewActions'
import './review.css'

function Inspection({ subject, changed, controller, inspected }: {
  subject: Subject
  changed: () => void
  controller: RefObject<Controller | null>
  inspected: (takeId: string) => void
}) {
  const { take, version } = subject
  const { active, notice, modal, update, state } = useStudio()
  const { query, setVersions, reviewDock, job, busy, versions, reviewDrafts } = useSession()
  const initial = take.locked ? null : reviewDrafts.get(take.id)
  const [meta, ready] = useState<ReviewProof | null>(null),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0)
  const [scores, set] = useState(
    () => initial?.scores ?? startScores(take, !!active?.genre.includes('애니메이션'))
  )
  const [anchor, pin] = useState<number | null>(initial?.anchor ?? null)
  const [note, type] = useState(initial?.note ?? ''),
    [failure, classify] = useState(initial?.failure ?? take.failure ?? 'none'),
    [refund, memo] = useState(initial?.refund ?? take.refund ?? '')
  const [status, judge] = useState<Take['status']>(initial?.status ?? take.status)
  const [choice, choose] = useState<Choice | null>(null)
  const [endReceipt, confirmEnd] = useState<string | null>(null)
  const [selection, selectRegion] = useState<Selection | null>(null)
  const locked = take.locked
  const hasTail = !!meta && meta.right > meta.count
  const standalone = take.kind === 'video' && meta?.left === 0
  const needsRange = hasTail || standalone
  const first = firstUsable(version.model)
  const saved = savedRange(take, version.id, meta)
  const tail = meta && needsRange && status === 'passed' ? tailRequest(meta, choice, endReceipt) : null
  const savedEnd = saved?.end ?? meta?.count ?? 0
  const stale =
    !!meta &&
    take.status === 'passed' &&
    (meta.needsReview || (take.scores as { proof?: string } | null)?.proof !== meta.proof)
  const parent = versions.flatMap((v) => v.results).find((t) => t.id === take.parent)
  const scale = Object.keys(scoreLabels) as (keyof typeof scoreLabels)[]
  const canPass =
    !!meta && (!standalone || !!endReceipt) && (!scores.animation || scores.animation.every(Boolean))
  const unsaved =
    (choice !== null && status === 'passed') ||
    stale ||
    !!note.trim() ||
    status !== take.status ||
    failure !== (take.failure ?? 'none') ||
    refund !== (take.refund ?? '') ||
    JSON.stringify(scores) !== JSON.stringify(startScores(take, !!active?.genre.includes('애니메이션')))
  useEffect(() => {
    if (unsaved && !locked) reviewDrafts.set(take.id, { scores, status, note, anchor, failure, refund })
    else reviewDrafts.delete(take.id)
  }, [reviewDrafts, take.id, unsaved, locked, scores, status, note, anchor, failure, refund])
  const valid =
    !!meta &&
    status !== 'pending' &&
    scale.every((k) => scores[k] > 0) &&
    (status === 'passed' ? canPass && (!needsRange || !!tail) : !!scores.notes.length)
  useEffect(() => {
    let mounted = true
    inspected('')
    ready(null)
    choose(null)
    confirmEnd(null)
    fail('')
    let timer = 0
    const inspect = () => {
      if (mounted)
        takeQuery<ReviewProof>(query, 'inspect', { id: take.id, refresh: attempt > 0 && !locked })
          .then((result) => {
            if (mounted) {
              ready(result)
              inspected(take.id)
            }
          })
          .catch((e) => {
            if (!mounted) return
            if (String(e).includes('진행 중인 추출 또는 생성')) timer = window.setTimeout(inspect, 500)
            else {
              fail(String(e))
              inspected(take.id)
            }
          })
    }
    timer = window.setTimeout(inspect, 60)
    return () => {
      mounted = false
      clearTimeout(timer)
    }
  }, [take.id, query, attempt, inspected])
  function record() {
    if (!valid || !meta) return
    controller.current?.pause()
    void job('판정 기록 중', async () => {
      const data = await takeQuery<Version[]>(query, 'record', {
        id: take.id,
        proof: meta.proof,
        scores,
        status,
        tail,
        failure: failure === 'none' ? null : failure,
        refund: refund.trim() || null,
      })
      reviewDrafts.delete(take.id)
      if (meta.needsReview) ready({ ...meta, needsReview: false })
      choose(null)
      confirmEnd(null)
      setVersions(data)
      changed()
      update({ ...state })
      notice('판정을 저장했습니다. 위키에 반영할 교정 3건을 검토하세요.')
    })
  }
  const branch = useBranch()
  function lock() {
    controller.current?.pause()
    modal({
      kind: 'confirm',
      title: locked ? '확정본 잠금 해제' : '채택한 테이크 확정',
      destructive: locked,
      note:
        take.code +
        ' · v' +
        pad(version.number) +
        ' · ' +
        take.hash.slice(0, 12) +
        '\n' +
        (standalone ? '결과 영상 단독 검수\n' : '') +
        (needsRange ? '사용 범위 ' + usage(first, savedEnd) + '\n' : '') +
        (locked
          ? '판정을 다시 변경할 수 있습니다. 잠금 해제 이력이 남습니다.'
          : '원본과 검수 자료를 다시 대조하고 판정을 잠급니다. 수정은 새 판에서 이어갈 수 있습니다.'),
      action: locked ? '잠금 해제' : '확정하고 잠금',
      run: () =>
        void job('원본 대조 중', async () => {
          setVersions(
            await takeQuery<Version[]>(query, 'lock', {
              id: take.id,
              locked: !locked,
              hash: take.hash,
              approved: true,
              review: saved?.id,
            })
          )
          choose(null)
          confirmEnd(null)
          if (locked && error) reload()
          notice(locked ? '확정본 잠금을 해제했습니다.' : '원본과 판정을 잠갔습니다.')
        }),
    })
  }
  function add() {
    if (!note.trim() || !controller.current) return
    const frame = anchor ?? controller.current.position()
    controller.current.pause()
    set({
      ...scores,
      notes: [...scores.notes, { frame, text: note.trim() }].sort((a, b) => a.frame - b.frame),
    })
    type('')
    pin(null)
  }
  const reload = () => retry((n) => n + 1)
  function rangeStatus(proof: ReviewProof) {
    if (locked) return (saved ? '확정' : '이전 잠금 · 공통 구간만 사용') + ' · ' + usage(first, savedEnd)
    if (status === 'needs_edit' || status === 'rejected') return '끝부분 선택은 채택할 때만 반영됩니다.'
    if (choice === 'include' && endReceipt) return '결과 끝 확인 · 포함 선택'
    if (choice === 'exclude') return '미대조 구간을 제외합니다.'
    if (!unsaved && saved) return '저장한 범위 · ' + usage(first, savedEnd)
    if (endReceipt) return '결과 끝을 확인했습니다. 사용 범위를 선택하세요.'
    return '포함하려면 결과 끝 ' + (proof.right - 1) + '번을 먼저 확인하세요.'
  }
  return (
    <>
      {error ? (
        <Empty title="검수 자료를 열 수 없습니다" icon={<AlertTriangle />}>
          <p>{error}</p>
          <button className="btn" onClick={reload}>
            {locked ? '다시 확인' : '다시 추출'}
          </button>
        </Empty>
      ) : meta ? (
        <ReviewPlayer
          key={needsRange ? [meta.folder, locked, saved?.id, take.status].join('/') : meta.folder}
          subject={subject}
          meta={meta}
          control={controller}
          selection={selection}
          notes={scores.notes}
          reload={reload}
          onEndFrame={confirmEnd}
        />
      ) : (
        <div className="empty">
          <Busy>원본 확인과 프레임 추출 중</Busy>
        </div>
      )}
      {reviewDock &&
        createPortal(
          <div className="p-scroll review-detail">
            <Group
              title={take.code + ' · ' + (locked ? '확정본' : verdicts[take.status])}
              extra={
                <button
                  className="take-lock"
                  onClick={lock}
                  disabled={
                    !!busy ||
                    (!locked && (!meta || take.status !== 'passed' || unsaved || (needsRange && !saved)))
                  }
                >
                  {locked ? <LockOpen size={14} /> : <Lock size={14} />}
                  {locked ? '잠금 해제' : '확정 잠금'}
                </button>
              }
            >
              <div className="take-file">
                <span className="truncate" title={take.file}>
                  {take.file.split('/').pop()}
                </span>
                <small>
                  v{pad(version.number)} · {parent ? parent.code + '에서 ' : ''}
                  {take.lineage === 'fresh_root' ? '원본 시작' : branchNames[take.lineage]} ·{' '}
                  {take.hash.slice(0, 10)}
                </small>
              </div>
              {meta?.scan && (
                <div className="technical">
                  <span>
                    {take.kind === 'video' ? '0.1초 표본 ' + meta.scan.samples + '장' : '시트 1장'} ·{' '}
                    {meta.scan.notes.length
                      ? '확인할 곳 ' + meta.scan.notes.length + '개'
                      : '기술 검사 이상 없음'}
                  </span>
                  {meta.scan.notes.map(({ frame, text }) => (
                    <button
                      className="scan-note"
                      key={text}
                      title={locked ? '이 시각으로 이동' : '이동하고 프레임 메모에 입력'}
                      onClick={() => {
                        controller.current?.seek(frame)
                        if (
                          !locked &&
                          !note.trim() &&
                          !scores.notes.some((n) => n.frame === frame && n.text === text)
                        ) {
                          pin(frame)
                          type(text)
                        }
                      }}
                    >
                      <time>{stamp(frame)}</time>
                      {text}
                    </button>
                  ))}
                </div>
              )}
              {stale && <p className="p-warn">검수 자료가 달라졌습니다. 다시 판정하세요.</p>}
            </Group>
            {standalone && (
              <Group title="결과 영상 단독 검수" extra={<span>프리비즈 없음</span>}>
                <div className="review-tail">
                  {first > 0 && <small>Kling 4.5 · 앞 12프레임 제외</small>}
                  <small>사용 범위 {usage(first, meta.right)}</small>
                  <p role="status">
                    {saved && !unsaved
                      ? '마지막 프레임 확인 · ' + (locked ? '확정' : '채택 저장됨')
                      : endReceipt
                        ? '마지막 프레임을 확인했습니다.'
                        : '채택하려면 영상의 마지막 프레임을 확인하세요.'}
                  </p>
                  {!locked && !endReceipt && (unsaved || !saved) && (
                    <button disabled={!!busy} onClick={() => controller.current?.seek(meta.right - 1)}>
                      <b>마지막 프레임 보기</b>
                      <span>{meta.right - 1}번</span>
                    </button>
                  )}
                </div>
              </Group>
            )}
            {meta && hasTail && (
              <Group
                title="미대조 구간"
                extra={
                  <span>
                    {meta.count}~{meta.right - 1}번 · {meta.right - meta.count}프레임
                  </span>
                }
              >
                <div
                  className="review-tail"
                  role="group"
                  aria-label="끝부분 처리"
                  data-seen={!!endReceipt}
                  data-choice={choice ?? ''}
                  data-saved={saved?.choice ?? ''}
                  data-end={take.status === 'passed' && !stale ? savedEnd : undefined}
                >
                  {first > 0 && <small>Kling 4.5 · 앞 12프레임 제외</small>}
                  {(['exclude', 'include'] as const).map((value) => {
                    const include = value === 'include'
                    const end = include ? meta.right : meta.count
                    const label = include ? '확인 후 포함' : '끝부분 제외'
                    return (
                      <button
                        key={value}
                        aria-label={label}
                        data-choice={value}
                        aria-pressed={(choice ?? (!unsaved && saved?.choice)) === value}
                        disabled={locked || !!busy || (include && !endReceipt)}
                        onClick={() => {
                          controller.current?.pause()
                          choose(value)
                        }}
                      >
                        <b>{label}</b>
                        <span>{usage(first, end)}</span>
                      </button>
                    )
                  })}
                  <p role="status">{rangeStatus(meta)}</p>
                </div>
              </Group>
            )}
            {meta && take.kind === 'video' && (
              <ReviewChanges key={meta.folder} meta={meta} control={controller} selectRegion={selectRegion} />
            )}
            <Group title="화면 평가" extra={<span>5점 기준</span>}>
              {scale.map((k) => (
                <div key={k} className="score-row" role="group" aria-label={scoreLabels[k]}>
                  <span>{scoreLabels[k]}</span>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      disabled={locked}
                      aria-label={scoreLabels[k] + ' ' + n + '점'}
                      aria-pressed={scores[k] === n}
                      onClick={() => set({ ...scores, [k]: n })}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              ))}
              {scores.animation && (
                <div className="review-gates">
                  {checks.map((name, i) => (
                    <label key={name}>
                      <input
                        type="checkbox"
                        checked={scores.animation![i]}
                        disabled={locked}
                        onChange={(e) =>
                          set({
                            ...scores,
                            animation: scores.animation!.map((v, j) => (j === i ? e.target.checked : v)),
                          })
                        }
                      />
                      {name}
                    </label>
                  ))}
                </div>
              )}
            </Group>
            <Group
              title="프레임 메모"
              extra={<span>{anchor === null ? scores.notes.length + '건' : stamp(anchor)}</span>}
            >
              {scores.notes.map((a, i) => (
                <div className="review-marker" key={i}>
                  <button onClick={() => controller.current?.seek(a.frame)}>
                    <b className="mono">{stamp(a.frame)}</b>
                    {a.text}
                  </button>
                  {!locked && (
                    <IconButton
                      label="메모 삭제"
                      onClick={() => set({ ...scores, notes: scores.notes.filter((_, j) => j !== i) })}
                    >
                      <X />
                    </IconButton>
                  )}
                </div>
              ))}
              {!locked && (
                <div className="note-entry">
                  <input
                    aria-label="프레임 메모"
                    value={note}
                    maxLength={300}
                    onFocus={() => controller.current?.pause()}
                    onChange={(e) => {
                      pin(e.target.value.trim() ? (anchor ?? controller.current?.position() ?? null) : null)
                      type(e.target.value)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) add()
                    }}
                    placeholder="이 시각에서 수정할 점"
                  />
                  <IconButton label="현재 프레임에 메모" disabled={!meta || !note.trim()} onClick={add}>
                    <MessageSquarePlus />
                  </IconButton>
                </div>
              )}
              <textarea
                aria-label="판정 의견"
                value={scores.comment}
                maxLength={500}
                onChange={(e) => set({ ...scores, comment: e.target.value })}
                disabled={locked}
                placeholder="유지할 점이나 다음 판의 방향"
                rows={2}
              />
              <details>
                <summary>실패 분류와 환불 확인</summary>
                <select
                  aria-label="실패 분류"
                  value={failure}
                  disabled={locked}
                  onChange={(e) => classify(e.target.value)}
                >
                  {Object.entries(failures).map(([key, value]) => (
                    <option key={key} value={key}>
                      {value}
                    </option>
                  ))}
                </select>
                <textarea
                  aria-label="환불 확인"
                  value={refund}
                  maxLength={300}
                  disabled={locked}
                  onChange={(e) => memo(e.target.value)}
                  placeholder="환불 확인 내용"
                  rows={2}
                />
              </details>
            </Group>
            {!locked && (
              <Group title="판정">
                <div className="review-verdict">
                  {(['passed', 'needs_edit', 'rejected'] as const).map((k) => (
                    <button
                      key={k}
                      disabled={k === 'passed' && !canPass}
                      aria-pressed={status === k}
                      onClick={() => {
                        judge(k)
                        if (k !== 'passed') choose(null)
                      }}
                    >
                      {verdicts[k]}
                    </button>
                  ))}
                </div>
                {(status === 'needs_edit' || status === 'rejected') && !scores.notes.length && (
                  <p className="p-warn">문제 시각에 메모를 추가하세요.</p>
                )}
                {standalone && !endReceipt && (unsaved || !saved) && status !== 'needs_edit' && status !== 'rejected' && (
                  <p className="p-warn">단독 검수에서 마지막 프레임을 확인하세요.</p>
                )}
                {hasTail && status === 'passed' && !tail && (unsaved || !saved) && (
                  <p className="p-warn">미대조 구간에서 제외 또는 포함을 선택하세요.</p>
                )}
                <button
                  className="btn primary btn--primary"
                  disabled={!valid || !unsaved || !!note.trim() || !!busy}
                  onClick={record}
                >
                  <Check />
                  판정 저장
                </button>
              </Group>
            )}
            <Group title="다음 판">
              <div className="review-branches">
                {(['incremental_edit', 'fresh_root', 'upscale_promote'] as const).map((k) =>
                  k === 'upscale_promote' && !canPromote(subject) ? null : (
                    <button
                      key={k}
                      className="btn"
                      disabled={!!busy || !meta || !take.scores || unsaved}
                      onClick={() => {
                        controller.current?.pause()
                        void branch(subject, k)
                      }}
                    >
                      <GitBranch />
                      {branchNames[k]}
                    </button>
                  )
                )}
              </div>
              {unsaved && (
                <p className="p-warn">
                  이 작품을 여는 동안 임시 보관합니다. 판정을 저장하면 새 판을 만들 수 있습니다.
                </p>
              )}
              <p>
                작은 수정은 이 결과에서, 큰 변경은 처음 발행한 원문과 시트에서 시작합니다. 발행 당시의
                촬영값을 복원합니다.
              </p>
            </Group>
          </div>,
          reviewDock
        )}
    </>
  )
}
export default function Review() {
  const { query, takeId, selectTake, versions, busy, job, move, reviewDock } = useSession()
  const { fail, active } = useStudio()
  const controller = useRef<Controller>(null)
  const [continuity, compare] = useState(false)
  const [inspectedId, inspected] = useState('')
  const [files, show] = useState<string[] | null>(null),
    [queue, list] = useState<Feedback[]>([]),
    [open, dialog] = useState(false)
  const subjects = versions
    .flatMap((version) => version.results.map((take) => ({ version, take })))
    .sort((a, b) => b.take.code.localeCompare(a.take.code, undefined, { numeric: true }))
  const subject = subjects.find((s) => s.take.id === takeId) ?? subjects[0]
  // The automatic inspection and pair inspection share a native extraction lock.
  const preparing = !!subject && inspectedId !== subject.take.id
  const changed = () => void takeQuery<Feedback[]>(query, 'queue').then(list).catch(fail)
  useEffect(changed, [query])
  function incoming() {
    void job('폴더 확인 중', async () => show(await takeQuery<string[]>(query, 'files')))
  }
  return (
    <section className="review">
      <div className="review-top">
        {subject ? (
          <select
            aria-label="검수 테이크"
            disabled={!!busy}
            value={subject.take.id}
            onChange={(e) => selectTake(e.target.value)}
          >
            {subjects.map(({ take, version }) => (
              <option key={take.id} value={take.id}>
                {take.code} · v{pad(version.number)} · {take.locked ? '확정' : verdicts[take.status]}
              </option>
            ))}
          </select>
        ) : (
          <b>테이크</b>
        )}
        <span className="p-sub">{subjects.length}개</span>
        <div className="p-end" />
        <button
          className="btn"
          data-continuity="open"
          aria-busy={preparing}
          title={preparing ? '현재 테이크의 프레임을 확인한 후 열 수 있습니다.' : undefined}
          disabled={!!busy || preparing}
          onClick={() => {
            controller.current?.pause()
            compare(true)
          }}
        >
          씬 사이 검수
        </button>
        <button className="btn" onClick={incoming} disabled={!versions.length || !!busy}>
          <FilePlus2 />
          파일 등록
        </button>
        <button
          className={'btn feedback-open' + (queue.length ? ' waiting' : '')}
          disabled={!queue.length}
          onClick={() => dialog(true)}
        >
          <BookOpenCheck />
          교정 승인 {queue.length}
        </button>
      </div>
      {subject ? (
        <Inspection
          subject={subject}
          inspected={inspected}
          controller={controller}
          key={[subject.version.id, subject.take.id, subject.take.hash].join('/')}
          changed={changed}
        />
      ) : (
        <>
          <Empty title="이 씬에 등록한 테이크가 없습니다" icon={<Film />}>
            <p>
              {versions.length
                ? '04에서 생성 결과를 회수하거나, 03_테이크 폴더의 MP4를 등록하세요.'
                : '프리비즈를 촬영하고 04에서 프롬프트를 발행하세요.'}
            </p>
            <button className="btn" onClick={() => move(4)}>
              04 프롬프트 열기
            </button>
          </Empty>
          {reviewDock &&
            createPortal(
              <div className="p-scroll">
                <Group title="검수 기준">
                  <p>프리비즈와 같은 시각의 결과를 비교하고 마스터 시트, 동작, 구도를 확인하세요.</p>
                </Group>
              </div>,
              reviewDock
            )}
        </>
      )}
      {continuity && (
        <ContinuityDialog key={active?.id} current={subject?.take.id ?? ''} close={() => compare(false)} />
      )}
      {files && <ImportTake files={files} close={() => show(null)} />}
      {open && <FeedbackDialog list={queue} change={list} close={() => dialog(false)} />}
    </section>
  )
}
