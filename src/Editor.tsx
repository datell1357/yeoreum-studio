import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Clapperboard,
  Check,
  ChevronRight,
  FilePenLine,
  FileText,
  History,
  LockKeyhole,
  Plus,
  Save,
  ShieldCheck,
} from 'lucide-react'
import {
  DOCS,
  STATUS,
  basename,
  count,
  dateTime,
  isDirty,
  resolveDoc,
  stem,
  titleOf,
  type Project,
} from './model'
import { useStudio } from './workbench'
import { useSession } from './production/session'
import { Busy, IconButton } from './ui'

export function documentSeed(name: string) {
  if (name === '콘티') return '# 콘티\n\n## 장면 01\n\n화면\n\n행동\n\n대사와 소리\n\n'
  if (name === '샷리스트')
    return '# 샷리스트\n\n| 컷 | 길이 | 화면 | 움직임 | 소리 |\n| --- | --- | --- | --- | --- |\n| 01 | | | | |\n'
  if (name === '대본') return '# 대본\n\n## 장면 01\n\n'
  return '# ' + name + '\n\n'
}
function Status({ p }: { p: Project }) {
  const { open, draft } = useStudio()
  return (
    <div className="progress-card">
      <div className="progress-summary">
        <strong>기획 현황</strong>
        <span>문서 {count(p.card_count)}개</span>
        <span>에셋 {count(p.asset_count)}개</span>
        <span>제작 폴더 {p.slots.filter((n) => n > 0).length}/6 사용 중</span>
      </div>
      <div className="doc-actions">
        {DOCS.map((name) => {
          const file = resolveDoc(p, name)
          return (
            <button
              key={name}
              title={file || name + ' 만들기'}
              data-kind={name}
              onClick={() =>
                file ? open(p, file) : draft(p.id, '01_기획/' + name + '.md', documentSeed(name))
              }
            >
              {file ? <FileText size={17} /> : <FilePenLine size={17} />}
              <span>{name}</span>
              {file ? <ChevronRight size={15} /> : <Plus size={15} />}
            </button>
          )
        })}
      </div>
    </div>
  )
}
function Conflict() {
  const { doc, merge } = useStudio()
  if (!doc?.external) return null
  if (doc.external === 'missing')
    return (
      <div className="conflict">
        <AlertTriangle size={16} />
        원본을 열 수 없습니다. 편집한 글을 복사한 뒤 파일 위치와 권한을 확인하세요.
      </div>
    )
  return (
    <div className="conflict" role="alert">
      <span className="row grow">
        <AlertTriangle size={16} />
        다른 앱에서 파일을 수정했습니다.
      </span>
      <button className="btn" onClick={() => merge('reload')}>
        외부 변경 반영
      </button>
      <button className="btn" onClick={() => merge('keep')} disabled={doc.external.readonly}>
        내 편집 유지
      </button>
      <button className="btn" aria-pressed={!!doc.compare} onClick={() => merge('compare')}>
        {doc.compare ? '비교 닫기' : '나란히 비교'}
      </button>
    </div>
  )
}
export default function Editor({ line }: { line?: number }) {
  const {
    active: p,
    doc,
    home,
    open,
    modal,
    save,
    saving,
    apply,
    report,
    check,
    checking,
    inspect,
    changeTab,
  } = useStudio()
  const production = useSession()
  const editor = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(1)
  useEffect(() => {
    const el = editor.current
    if (!el) return
    el.scrollTop = 0
    setCaret(1)
    if (line && line > 0) {
      const rows = el.value.split('\n')
      const start = rows.slice(0, line - 1).join('\n').length + (line === 1 ? 0 : 1)
      el.focus()
      el.setSelectionRange(start, start + (rows[line - 1]?.length ?? 0))
      el.scrollTop = Math.max(0, (line - 4) * parseFloat(getComputedStyle(el).lineHeight))
    }
  }, [doc?.file.rel, doc?.project, line])
  if (!doc) return null
  const f = doc.file
  const work = doc.project ? p : null
  const rule = !work && f.rel.endsWith('.yaml')
  const changed = isDirty(doc)
  const status = f.rel === STATUS
  return (
    <div className="editor" data-view="editor">
      <div className="editor-head">
        <div className="breadcrumb row">
          <button className="row" onClick={home}>
            <ArrowLeft size={15} />
            라이브러리
          </button>
          <ChevronRight size={13} />
          {work ? (
            <span className="truncate">{titleOf(work)}</span>
          ) : (
            <button onClick={() => changeTab(rule ? '규칙' : '위키')}>{rule ? '규칙 팩' : '위키'}</button>
          )}
          {!work && p && (
            <button className="back-project truncate" onClick={() => open(p)}>
              {titleOf(p)} 돌아가기
            </button>
          )}
        </div>
        <div className="row document-title">
          <h1 title={f.rel} className="truncate grow">
            {status && work ? titleOf(work) : stem(f.rel)}
          </h1>
          {f.readonly && (
            <span className="row muted small">
              <LockKeyhole size={14} />
              읽기 전용
            </span>
          )}
          {work && !doc.compare && (
            <button
              className={changed ? 'btn' : 'btn primary'}
              id="script-start"
              disabled={saving || checking || !!doc.external}
              onClick={() => production.setModal('script')}
            >
              <Clapperboard size={16} />
              대본으로 시작
            </button>
          )}
          {work && (
            <IconButton label="창작 이력" onClick={() => modal({ kind: 'history' })}>
              <History />
            </IconButton>
          )}
          {work && (
            <button
              className="btn"
              id="check"
              disabled={checking || saving}
              onClick={() => {
                inspect(work)
                void check()
              }}
            >
              {checking ? (
                <Busy>검사 중</Busy>
              ) : (
                <>
                  <ShieldCheck size={16} />
                  규칙 검사
                </>
              )}
            </button>
          )}
          {!f.readonly && (
            <button
              className={report && !report.passed ? 'btn' : 'btn primary btn--primary'}
              id="save"
              disabled={saving || checking || !changed || !!doc.external || !!report?.hard}
              onClick={() => void save()}
              title="저장 ⌘S"
            >
              {saving ? (
                <Busy>저장 중</Busy>
              ) : (
                <>
                  <Save size={15} />
                  {report && !report.passed && !report.hard ? '초안 저장' : '저장'}
                </>
              )}
            </button>
          )}
        </div>
        {work ? (
          <div className="doc-switch row">
            <div className="doc-tabs row">
              {work.documents.map((rel) => (
                <button key={rel} title={rel} aria-pressed={rel === f.rel} onClick={() => open(work, rel)}>
                  {rel === STATUS ? <BookOpen size={14} /> : <FileText size={14} />}
                  <span className="truncate">{rel === STATUS ? '상태' : stem(rel)}</span>
                </button>
              ))}
              {!f.hash && (
                <button aria-pressed="true">
                  <FileText size={14} />
                  {stem(f.rel)}
                </button>
              )}
            </div>
            <IconButton label="기획 문서 추가" onClick={() => modal({ kind: 'file', wiki: false })}>
              <Plus size={17} />
            </IconButton>
          </div>
        ) : (
          <p className="muted note truncate" title={f.rel}>
            {f.rel}
          </p>
        )}
      </div>
      <Conflict />
      {work && status && !doc.compare && <Status p={work} />}
      <div className={'paper' + (doc.compare ? ' split' : '')}>
        <div className="writing-pane">
          <div className="paper-bar row">
            <span className="truncate">{doc.compare ? '내 편집' : basename(f.rel)}</span>
            {changed ? (
              <span className="small warning">저장 전</span>
            ) : (
              <span className="muted small row">
                <Check size={13} />
                {dateTime(f.mtime)}
              </span>
            )}
          </div>
          <textarea
            id="document-body"
            ref={editor}
            aria-label="문서 본문"
            readOnly={f.readonly || saving || checking}
            className={rule ? 'code-text' : ''}
            value={doc.body}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            onSelect={(e) =>
              setCaret(e.currentTarget.value.slice(0, e.currentTarget.selectionStart).split('\n').length)
            }
            onChange={(e) => apply(e.target.value)}
          />
        </div>
        {doc.compare && doc.external && doc.external !== 'missing' && (
          <div className="writing-pane external-pane">
            <div className="paper-bar row">
              외부 변경<span>{dateTime(doc.external.mtime)}</span>
            </div>
            <textarea value={doc.external.text} aria-label="외부 파일 본문" readOnly />
          </div>
        )}
      </div>
      <div className="row editor-foot">
        {report && (
          <button
            className={report.passed ? 'good' : report.hard ? 'error' : 'warning'}
            onClick={() => inspect()}
          >
            <ShieldCheck size={14} />
            {report.passed
              ? '검사 통과'
              : report.hard
                ? '차단 ' + report.hard + '건'
                : report.rubrics.length
                  ? 'AI 판정 대기'
                  : '교정 ' + report.soft + '건'}
          </button>
        )}
        <span className="grow truncate">
          {rule ? 'YAML' : f.rel.endsWith('.txt') ? '일반 텍스트' : 'Markdown'}
        </span>
        <span>{count(caret)}행</span>
        <span>{count(Array.from(doc.body).length)}자</span>
      </div>
    </div>
  )
}
