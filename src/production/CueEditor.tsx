import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, Plus, Trash2 } from 'lucide-react'
import { IconButton } from '../ui'
import { Group } from './controls'
import {
  corrections,
  cueLabel,
  cueLanguages,
  cueLength,
  cueProblem,
  cueSelection,
  cutCues,
  moveCue,
  newCue,
  readingTime,
  reviseCues,
  selectedCue,
  suggestCue,
} from './cues'
import { stamp } from './production'
import { spans, type Assembly, type Cue } from './timeline'
import './cues.css'

type Props = {
  assembly: Assembly
  frame: number
  seek: (frame: number) => void
  change: (builder: (v: Assembly) => void, group?: string) => void
}

export function CueEditor(props: Props) {
  const { assembly, change } = props
  if (assembly.cues !== undefined) return <IndependentCues {...props} cues={assembly.cues} />
  return (
    <Group title="독립 자막">
      <p>기존 자막의 시간과 문구를 유지합니다. 전환 후에는 컷과 따로 편집한 자막만 출력합니다.</p>
      <button
        className="btn"
        disabled={!assembly.clips.length}
        onKeyDown={(e) => {
          if (e.code === 'Space') e.stopPropagation()
        }}
        onClick={() =>
          change((v) => {
            v.cues = cutCues(v.clips)
          })
        }
      >
        독립 자막으로 전환
      </button>
    </Group>
  )
}

function Reading({ cue }: { cue: Cue }) {
  const { duration, minimum, missingMs } = readingTime(cue)
  if (!Number.isInteger(duration) || duration <= 0 || !minimum) return null
  return (
    <p className={missingMs ? 'p-warn' : 'p-meta'} role="status">
      {duration}f · 권장 {minimum}f{missingMs > 0 && ` · 읽기 시간 ${missingMs}ms 부족`}
    </p>
  )
}

function IndependentCues({ assembly, cues, frame, seek, change }: Props & { cues: Cue[] }) {
  const frames = useMemo(() => spans(assembly.clips).frames, [assembly.clips])
  const selection = cueSelection(cues)
  const { index, draft, adding, preview } = useSyncExternalStore(
    selection.subscribe,
    selection.current,
    selection.current
  )
  const selected = selectedCue(cues, frame, index)
  const target = adding ? -1 : selected
  const cue = draft ?? cues[selected]
  const pending = !!(draft || preview)
  const problem = cue ? cueProblem(cues, cue, frames, target) : ''
  const candidate = preview?.cue ?? cue
  const warning = preview ? cueProblem(cues, preview.cue, frames, target) : problem
  const canApply = pending && !warning
  const options = useMemo(
    () =>
      cues
        .map((c, i) => ({ c, i }))
        .sort((a, b) => a.c.start - b.c.start)
        .map(({ c, i }) => (
          <option key={i} value={i}>
            {cueLabel(c.lang)} · {c.start}~{c.end - 1}f · {c.text.replace('\n', ' ')}
          </option>
        )),
    [cues]
  )
  const outside = cues.findIndex((c) => c.end > frames || c.start < 0)
  const validRange =
    cue &&
    Number.isInteger(cue.start) &&
    Number.isInteger(cue.end) &&
    cue.start >= 0 &&
    cue.end > cue.start &&
    cue.end <= frames
  const suggestions = useMemo(
    () =>
      validRange && !problem
        ? corrections.map((action) => ({ action, suggestion: suggestCue(cue, action) }))
        : [],
    [cue, validRange, problem]
  )
  const textField = useRef<HTMLTextAreaElement>(null)
  const previewPanel = useRef<HTMLDivElement>(null)
  const previewing = !!preview
  const wasPreviewing = useRef(false)
  useLayoutEffect(() => {
    // Opening the preview removes its trigger. Keep Escape and command-Enter in the editor.
    if (previewing) previewPanel.current?.focus()
    else if (adding || wasPreviewing.current) textField.current?.focus()
    wasPreviewing.current = previewing
  }, [adding, previewing])

  function edit(patch: Partial<Cue>) {
    selection.edit(selected, { ...cue, ...patch })
  }
  function commit(value: Cue | null) {
    const next = reviseCues(cues, frames, target, value)
    change((v) => {
      v.cues = next
    })
    selection.select(selected)
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape' && pending) {
      e.preventDefault()
      selection.cancel()
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      if (canApply) commit(candidate)
    } else if (e.code === 'Space') {
      // Let buttons and text input keep their native action instead of toggling playback.
      e.stopPropagation()
    }
  }
  return (
    <Group
      title="독립 자막"
      extra={
        <span>
          현재 {frame}f · {cues.length}개
        </span>
      }
    >
      <div className="cue-editor" onKeyDown={keys}>
        {outside >= 0 && (
          <button className="p-warn" disabled={pending} onClick={() => selection.select(outside)}>
            영상 밖 자막 확인 · {cueLabel(cues[outside].lang)} {cues[outside].start}f
          </button>
        )}
        <div className="row">
          {cues.length > 0 && (
            <select
              className="grow"
              aria-label="자막 선택"
              disabled={pending}
              value={adding ? -1 : selected}
              onChange={(e) => selection.select(Number(e.target.value))}
            >
              {adding && <option value={-1}>새 자막</option>}
              {options}
            </select>
          )}
          <button
            className={'btn' + (cues.length ? '' : ' grow')}
            disabled={pending || !frames}
            onClick={() => selection.begin(selected, newCue(cues, cue?.lang ?? 'ko', frame, frames))}
          >
            <Plus size={14} />
            자막 추가
          </button>
        </div>
        {!cue ? (
          <p>독립 자막이 없습니다. 시작할 위치에 재생 헤드를 놓고 자막을 추가하세요.</p>
        ) : (
          <>
            <fieldset className="cue-fields" disabled={!!preview}>
              <label className="p-line">
                언어
                <select
                  aria-label="자막 언어"
                  value={cue.lang}
                  onChange={(e) => edit({ lang: e.target.value as Cue['lang'] })}
                >
                  {cueLanguages.map((lang) => (
                    <option key={lang} value={lang}>
                      {cueLabel(lang)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="cue-pair">
                {(['start', 'end'] as const).map((key) => {
                  const first = key === 'start'
                  const label = first ? '자막 시작 프레임' : '자막 끝 프레임'
                  return (
                    <div key={key}>
                      <label className="p-text">
                        {first ? '시작 (f)' : '끝 (f, 제외)'}
                        <input
                          type="number"
                          aria-label={label}
                          step={1}
                          min={first ? 0 : 1}
                          max={first ? frames - 1 : frames}
                          value={Number.isFinite(cue[key]) ? cue[key] : ''}
                          onChange={(e) => edit({ [key]: e.currentTarget.valueAsNumber })}
                        />
                      </label>
                      <button className="link-btn" onClick={() => edit({ [key]: first ? frame : frame + 1 })}>
                        {first ? '현재부터' : '현재까지'}
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="row between cue-move">
                <IconButton
                  label="자막 한 프레임 앞으로"
                  disabled={!validRange || !cue.start}
                  onClick={() => edit(moveCue(cue, cue.start - 1))}
                >
                  <ArrowLeft size={14} />
                </IconButton>
                <button className="link-btn" disabled={!validRange} onClick={() => edit(moveCue(cue, frame))}>
                  재생 위치로 옮기기
                </button>
                <IconButton
                  label="자막 한 프레임 뒤로"
                  disabled={!validRange || cue.end === frames}
                  onClick={() => edit(moveCue(cue, cue.start + 1))}
                >
                  <ArrowRight size={14} />
                </IconButton>
              </div>
              <label className="p-text">
                <span className="row between">
                  문구 <span>최대 2줄 · {cueLength(cue.text)}/160자</span>
                </span>
                <textarea
                  ref={textField}
                  aria-label="자막 문구"
                  lang={cue.lang}
                  rows={2}
                  value={cue.text}
                  onChange={(e) => edit({ text: e.target.value })}
                />
              </label>
            </fieldset>
            {validRange && (
              <div className="cue-pair">
                <button
                  className="link-btn"
                  aria-label="자막 시작으로 이동"
                  onClick={() => seek(candidate.start)}
                >
                  시작 {stamp(candidate.start)}
                </button>
                <button
                  className="link-btn"
                  aria-label="자막 마지막으로 이동"
                  disabled={candidate.end > frames}
                  onClick={() => seek(candidate.end - 1)}
                >
                  마지막 {stamp(candidate.end - 1)}
                </button>
              </div>
            )}
            {preview ? (
              <div
                className="cue-preview"
                role="group"
                aria-label="교정 미리보기"
                ref={previewPanel}
                tabIndex={-1}
              >
                <b>{preview.action} 미리보기</b>
                <span>
                  {candidate.start}~{candidate.end - 1}f · {cueLabel(candidate.lang)}
                </span>
                {preview.action === '문구 단축' ? (
                  <textarea
                    rows={2}
                    aria-label="단축 문구"
                    value={candidate.text}
                    onChange={(e) =>
                      selection.preview(selected, preview.action, { ...candidate, text: e.target.value })
                    }
                  />
                ) : (
                  <span className="cue-copy">{candidate.text}</span>
                )}
                <Reading cue={candidate} />
              </div>
            ) : suggestions.length > 0 ? (
              <>
                <Reading cue={cue} />
                <div className="cue-fixes">
                  {suggestions.map(({ action, suggestion }) => (
                    <button
                      className="btn"
                      key={action}
                      disabled={!suggestion}
                      onClick={() => suggestion && selection.preview(selected, action, suggestion)}
                    >
                      {action}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            {warning && (
              <p className="cue-problem" role="alert">
                {warning}
              </p>
            )}
            <div className="row">
              {!pending ? (
                <button key="delete" className="btn" onClick={() => commit(null)}>
                  <Trash2 size={14} />
                  자막 삭제
                </button>
              ) : (
                <button className="btn" onClick={selection.cancel}>
                  {preview ? '교정 취소' : '편집 취소'}
                </button>
              )}
              <button className="btn primary grow" disabled={!canApply} onClick={() => commit(candidate)}>
                {preview ? '교정 적용' : '자막 적용'}
              </button>
            </div>
            <p className="p-meta">
              {pending ? '⌘Enter 적용 · Esc 취소' : '트랙에서 드래그하거나 ⌥←·→로 이동'}
            </p>
          </>
        )}
        <label className="row">
          <input
            type="checkbox"
            disabled={pending}
            checked={assembly.burn}
            onChange={(e) =>
              change((v) => {
                v.burn = e.target.checked
              })
            }
          />
          전체 영상에 자막 입히기
        </label>
      </div>
    </Group>
  )
}
