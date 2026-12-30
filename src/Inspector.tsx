import { useEffect, useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronRight,
  FileText,
  FolderOpen,
  Images,
  PanelRightClose,
  Plus,
  ShieldCheck,
  UserRound,
  WandSparkles,
} from 'lucide-react'
import { InspectorEmpty, Slots } from './Library'
import { wikiLinks } from './Sidebar'
import { Busy, IconButton, Thumb } from './ui'
import { useStudio } from './workbench'
import { count, stem, titleOf, type Exception, type Issue, type Project, type WikiContext } from './model'

function Override({ issue, accept }: { issue: Issue; accept: (exception: Exception) => void }) {
  const [reason, setReason] = useState(''),
    [checked, setChecked] = useState(false)
  return (
    <details className="override">
      <summary>이번 원고만 예외 요청</summary>
      <textarea
        aria-label="예외 사유"
        value={reason}
        maxLength={300}
        onChange={(e) => setReason(e.target.value)}
        placeholder="예외 사유를 입력하세요"
      />
      <label className="check">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        이번 저장에만 적용합니다.
      </label>
      <button
        className="btn"
        disabled={!reason.trim() || !checked}
        onClick={() => accept({ id: issue.id, reason, checked })}
      >
        예외 적용 후 다시 검사
      </button>
    </details>
  )
}
function Preflight() {
  const { state, checking, report, check, doc, apply, wiki, send, fail, modal } = useStudio()
  const [exceptions, setExceptions] = useState<Exception[]>([])
  useEffect(() => setExceptions([]), [doc?.body, state.revision])
  if (!doc?.project || (!report && !checking)) return null
  const propose = (op: 'judge' | 'correct') => {
    if (!state.profile.prefs.provider) {
      modal({ kind: 'settings', tab: 'AI 연결' })
      return
    }
    modal({
      kind: 'confirm',
      title: op === 'judge' ? 'AI 판정을 받을까요?' : 'AI 교정안을 받을까요?',
      note: '선택한 AI에 현재 원고와 관련 위키 내용을 한 번 보냅니다. 구독 한도나 API 사용료가 발생할 수 있습니다. 결과를 확인한 뒤 직접 적용하세요.',
      action: '한 번 보내기',
      run: () => void check(op, exceptions),
    })
  }
  if (checking)
    return (
      <div className="inspector-section">
        <Busy>원고를 검사하는 중</Busy>
        <button className="btn" onClick={() => send({ type: 'stop' }).catch(fail)}>
          중지
        </button>
      </div>
    )
  if (!report) return null
  const suggestion = report.suggestion
  return (
    <div className="inspector-section preflight" data-pass={String(report.passed)}>
      <h3 className="row">
        <ShieldCheck size={17} />
        규칙 검사
        <span className={report.passed ? 'good' : report.hard ? 'error' : 'warning'}>
          {report.passed
            ? '통과'
            : report.hard
              ? '차단 ' + report.hard + '건'
              : report.soft
                ? '교정 ' + report.soft + '건'
                : '판정 대기'}
        </span>
      </h3>
      {report.passed && (
        <p className="row">
          <Check size={15} />
          현재 원고가 활성 규칙을 통과했습니다.
        </p>
      )}
      {report.overrides.length > 0 && <p className="warning">이번 원고 예외 {report.overrides.length}건</p>}
      {report.issues.map((r) => (
        <div className="issue" key={r.id}>
          <b>
            <span className={'severity ' + r.severity}>{r.severity === 'hard' ? '필수' : '교정'}</span>
            {r.title}
          </b>
          <p>{r.message}</p>
          {r.hint && <p>{r.hint}</p>}
          {r.source && (
            <button className="link-btn" title={r.source} onClick={() => wiki(r.source!)}>
              <BookOpen size={14} />
              {stem(r.source)}
            </button>
          )}
          {r.can_override && (
            <Override
              issue={r}
              accept={(ex) => {
                const next = [...exceptions.filter((v) => v.id !== ex.id), ex]
                setExceptions(next)
                void check('inspect', next)
              }}
            />
          )}
        </div>
      ))}
      {!!report.rubrics.length && (
        <button className="btn" onClick={() => propose('judge')}>
          AI 판정 {report.rubrics.length}건 요청
        </button>
      )}
      {suggestion !== null && (
        <>
          <details className="patch" open>
            <summary>교정안 미리보기</summary>
            <div>{suggestion || '미정 표시만 있어 빈 문서가 됩니다.'}</div>
          </details>
          <button
            className="btn primary btn--primary"
            id="apply-fix"
            onClick={() => {
              apply(suggestion)
              void check('inspect', [], suggestion)
            }}
          >
            교정안 적용 후 재검사
          </button>
        </>
      )}
      {!report.hard && !!report.soft && !report.rubrics.length && (
        <button className="btn" onClick={() => propose('correct')}>
          <WandSparkles size={15} />
          AI 교정안 받기
        </button>
      )}
    </div>
  )
}
function ProjectInfo({ p }: { p: Project }) {
  const { active, send, state, titles, wiki, changeTab, modal, open } = useStudio()
  const [ctx, setCtx] = useState<WikiContext | null>(null)
  useEffect(() => {
    let live = true
    setCtx(null)
    send<WikiContext>({ type: 'context', project: p.id, query: { text: p.title } })
      .then((r) => {
        if (live) setCtx(r)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [p.id, p.title, send, state.revision])
  const related = wikiLinks(titles, p.title)
  const assets = p.covers.filter((cover) => cover.source === 'asset')
  const bibles = titles
    .filter(
      (t) =>
        /캐릭터|바이블|인물/.test(t.rel) &&
        [p.title, p.title.replaceAll(' ', '_')].some(
          (title) => t.rel.includes(title) || t.summary.includes(title)
        )
    )
    .slice(0, 3)
  const lessons = ctx?.l0
    .split('\n')
    .find((s) => s.startsWith('교훈 '))
    ?.slice(3)
  return (
    <>
      <div className="inspector-section selected-work">
        <div className="row between">
          <span className="small muted">{p.genre}</span>
          {p.episode_code && <span className="episode">{p.episode_code}</span>}
        </div>
        <h2>{p.title}</h2>
        {p.summary && <p className="clamp">{p.summary}</p>}
        {active?.id !== p.id ? (
          <button className="btn" onClick={() => open(p)}>
            <FileText size={15} />
            상태 문서 열기
          </button>
        ) : (
          p.series_group && (
            <button
              className="btn"
              onClick={() => modal({ kind: 'create', seed: { parent: p.id, title: p.title, series: true } })}
            >
              <Plus size={15} />
              다음 회차 만들기
            </button>
          )
        )}
      </div>
      <div className="inspector-section">
        <h3 className="row">
          <UserRound size={16} />
          캐릭터 바이블
        </h3>
        {bibles.map((t) => (
          <button className="resource-link" key={t.rel} onClick={() => wiki(t.rel)}>
            <BookOpen size={15} />
            <span className="truncate">{t.title}</span>
            <ChevronRight size={14} />
          </button>
        ))}
        {!bibles.length && <p>연결된 인물 문서가 없습니다.</p>}
        {!!assets.length && (
          <button
            title="연결된 에셋 찾기"
            className="character-strip"
            onClick={() => changeTab('에셋', p.title)}
          >
            {assets.map((c) => (
              <Thumb
                key={c.rel}
                send={send}
                profile={state.profile.id}
                project={p.id}
                source={c.source}
                stamp={state.revision}
                rel={c.rel}
              />
            ))}
          </button>
        )}
        <button className="resource-link" onClick={() => changeTab('에셋', p.title)}>
          <Images size={15} />
          <span>원본 에셋 {count(p.asset_count)}개</span>
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="inspector-section">
        <h3 className="row">
          <BookOpen size={16} />
          작품 위키
        </h3>
        {lessons && <p>{lessons}</p>}
        {related.map((t) => (
          <button className="resource-link" key={t.rel} title={t.rel} onClick={() => wiki(t.rel)}>
            <FileText size={15} />
            <span className="truncate">{t.title}</span>
            <ChevronRight size={14} />
          </button>
        ))}
        {!lessons && !related.length && <p>작품명으로 위키 문서를 만들면 이곳에 표시됩니다.</p>}
        <button className="link-btn" onClick={() => modal({ kind: 'file', wiki: true })}>
          <Plus size={14} />
          문서 만들기
        </button>
      </div>
      <div className="inspector-section">
        <h3 className="row">
          <FolderOpen size={16} />
          제작 폴더
        </h3>
        <Slots p={p} />
      </div>
    </>
  )
}
export default function Inspector({ close, drawer }: { close: () => void; drawer: boolean }) {
  const { selected, doc, active } = useStudio()
  const p = active ?? selected
  return (
    <aside className={'inspector' + (drawer ? ' drawer' : '')} aria-label="작품 정보">
      <div className="row inspector-head">
        <h2>작품 정보</h2>
        <IconButton label="작품 정보 닫기 ⌘]" onClick={close}>
          <PanelRightClose />
        </IconButton>
      </div>
      {p ? (
        <div className="inspector-body" key={p.id + doc?.file.rel} aria-label={titleOf(p)}>
          <Preflight />
          <ProjectInfo p={p} />
        </div>
      ) : (
        <InspectorEmpty />
      )}
    </aside>
  )
}
