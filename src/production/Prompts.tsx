import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  Clipboard,
  Clock3,
  AudioLines,
  FileCheck2,
  FolderOpen,
  History,
  RefreshCw,
  ShieldCheck,
  Undo2,
} from 'lucide-react'
import { useStudio } from '../workbench'
import { readingOf } from './timeline'
import { Empty, IconButton, Modal } from '../ui'
import { automatic, useSession } from './session'
import {
  compile,
  fields,
  headings,
  pad,
  rawOf,
  rawKey,
  roles,
  secs,
  targets,
  total,
  type Sheet,
  type Shot,
  type Version,
} from './production'
import { Group, Segments, Text } from './controls'
import { SheetImage, useReferenceState } from './Sheets'
import { Tools, Target } from './Tools'
import { Board } from './SceneBoard'
import { Still } from './DirectPanel'
import './prompts.css'

function SpeechEditor({ close }: { close: () => void }) {
  const { shot, edit } = useSession()
  const original = shot.cuts
    .map((c) => c.dialogue.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
  const [script, setScript] = useState(shot.speech?.script ?? original)
  const [reading, setReading] = useState(shot.speech?.reading ?? readingOf(original))
  const [include, setInclude] = useState(false)
  const target = shot.mode === 'raw' ? rawOf(shot) : shot.fields.audio_dialogue
  const suggestion = readingOf(script)
  const promptLine = '읽는 법 · ' + reading.trim()
  const canAppend = !!reading.trim() && !target.includes(promptLine)
  function apply() {
    edit((s) => {
      if (!script.trim()) delete s.speech
      else s.speech = { script: script.trim(), reading: reading.trim() }
      if (include && canAppend && script.trim()) {
        const old = '읽는 법 · ' + (shot.speech?.reading ?? '').trim()
        const content = target.split('\n').filter((v) => !shot.speech?.reading || v !== old)
        const value = [...content, promptLine].join('\n').trim()
        if (s.mode === 'raw') s.originals[rawKey(s)] = value
        else s.fields.audio_dialogue = value
      }
    })
    close()
  }
  return (
    <Modal title="대사와 발음" close={close}>
      <div className="dialog-main speech-form">
        <label>
          화면 대사
          <input
            aria-label="화면 대사"
            value={script}
            maxLength={600}
            onChange={(e) => setScript(e.target.value)}
            placeholder="발행판에 남길 대사"
          />
        </label>
        <div className="row between">
          <span>읽는 법</span>
          <button
            className="link-btn"
            disabled={!script.trim() || reading === suggestion}
            onClick={() => setReading(suggestion)}
          >
            발음 제안 적용
          </button>
        </div>
        <input
          aria-label="읽는 법"
          maxLength={600}
          value={reading}
          onChange={(e) => setReading(e.target.value)}
          placeholder="교정한 발음을 직접 입력할 수 있습니다."
        />
        <p className="muted note">
          제안 · {suggestion || '같이 → 가치, 국물 → 궁물'}
          <br />
          자주 쓰는 발음만 제안합니다. 문맥에 맞는지 확인하세요.
        </p>
        <label className="row">
          <input
            type="checkbox"
            checked={include && canAppend}
            disabled={!canAppend}
            onChange={(e) => setInclude(e.target.checked)}
          />
          {shot.mode === 'raw' ? '현재 모델의 원문' : '소리와 대사 블록'}에도 읽는 법 반영
        </label>
        <p className="muted note">
          발행 후 06 타임라인에서 화면 대사로 자막을 만들고 필요한 구간의 발음만 바꿀 수 있습니다.
        </p>
      </div>
      <div className="dialog-footer row">
        <button className="btn" onClick={close}>
          취소
        </button>
        <button
          className="btn primary"
          onClick={apply}
          disabled={script.length > 600 || reading.length > 600 || (!script.trim() && !shot.speech)}
        >
          {!script.trim() && shot.speech ? '대사 연결 해제' : '대사 적용'}
        </button>
      </div>
    </Modal>
  )
}
function BlockEditor() {
  const [speech, openSpeech] = useState(false)
  const { active, modal, notice, fail } = useStudio()
  const { shot, edit, field, setField, busy, move } = useSession()
  const raw = rawOf(shot)
  const gen = automatic(shot, active?.genre ?? '')
  const other = Object.keys(shot.originals).filter((k) => k !== rawKey(shot))
  function refresh() {
    const raw = shot.mode === 'raw'
    modal({
      kind: 'confirm',
      title: raw ? '블록 내용으로 원문을 갱신할까요?' : '촬영값으로 블록을 갱신할까요?',
      note: raw
        ? '이 모델의 원문만 현재 아홉 블록으로 바꿉니다.'
        : '직접 편집한 필드를 포함해 아홉 블록을 다시 만듭니다. 모델별 원문과 발행본은 유지됩니다.',
      action: '갱신',
      run: () =>
        edit((s) => {
          if (raw) s.originals[rawKey(s)] = compile(s.fields)
          else s.fields = gen
        }),
    })
  }
  function mode(next: Shot['mode']) {
    if (shot.mode === next) return
    edit((s) => {
      s.mode = next
      if (next === 'raw') s.originals[rawKey(s)] ??= compile(s.fields)
    })
  }
  return (
    <div className="block-editor">
      <header className="p-prompt-top">
        <div className="p-tabs" role="group" aria-label="편집 방식">
          <button aria-pressed={shot.mode === 'blocks'} onClick={() => mode('blocks')}>
            구조 편집
          </button>
          <button aria-pressed={shot.mode === 'raw'} onClick={() => mode('raw')}>
            원문
          </button>
        </div>
        <span className="p-sub">{raw.length.toLocaleString()}자</span>
        <span className="p-end" />
        <button
          className="btn"
          onClick={() => openSpeech(true)}
          disabled={!!busy}
          title={shot.speech?.reading}
        >
          <AudioLines size={15} />
          대사와 발음{shot.speech && <Check size={14} />}
        </button>
        {speech && <SpeechEditor key={shot.id} close={() => openSpeech(false)} />}
        <button className="btn" onClick={refresh} disabled={!!busy}>
          <RefreshCw size={14} />
          {shot.mode === 'raw' ? '블록에서 갱신' : '촬영값 불러오기'}
        </button>
        <IconButton
          label="프롬프트 복사"
          onClick={() =>
            navigator.clipboard
              .writeText(raw)
              .then(() => notice('원문을 복사했습니다.'))
              .catch(fail)
          }
        >
          <Clipboard />
        </IconButton>
      </header>
      {shot.mode === 'blocks' ? (
        <div className="p-fields">
          <nav aria-label="프롬프트 블록">
            {fields.map((k, i) => (
              <button key={k} aria-current={k === field ? 'true' : undefined} onClick={() => setField(k)}>
                <span className="mono">{pad(i + 1)}</span>
                {headings[k][0]}
                {shot.fields[k].trim() && <Check size={13} />}
              </button>
            ))}
          </nav>
          <div className="p-editing">
            <div className="field-heading">
              <h2>{headings[field][0]}</h2>
              <span>{headings[field][1]}</span>
              <span className="p-end" />
              <button
                className="link-btn"
                onClick={() =>
                  edit((s) => {
                    s.fields[field] = gen[field]
                  })
                }
                disabled={!!busy || shot.fields[field] === gen[field]}
              >
                {shot.fields[field] === gen[field] ? '촬영값 연동' : '직접 편집 · 되돌리기'}
              </button>
            </div>
            <textarea
              key={field}
              aria-label={headings[field][0] + ' 블록'}
              value={shot.fields[field]}
              disabled={!!busy}
              spellCheck={false}
              placeholder="이 블록에 적용할 내용을 작성하세요."
              onChange={(e) =>
                edit((s) => {
                  s.fields[field] = e.target.value
                }, 'field/' + field)
              }
            />
            <div className="block-compiled">
              <h3>
                조립한 원문<span>{shot.model}</span>
              </h3>
              <pre>{raw || '작성한 블록이 여기에 표시됩니다.'}</pre>
            </div>
          </div>
        </div>
      ) : (
        <div className="raw-box">
          <div className="raw-switch">
            <button aria-pressed="true">
              {targets[shot.platform]} · {shot.model}
            </button>
            {other.map((k) => (
              <button
                key={k}
                onClick={() =>
                  edit((s) => {
                    const [platform, ...model] = k.split('/')
                    s.platform = platform as Shot['platform']
                    s.web = !['local', 'dreamina', 'newtake'].includes(platform)
                    s.model = model.join('/')
                  })
                }
              >
                {k}
              </button>
            ))}
          </div>
          <textarea
            aria-label="모델 원문"
            value={raw}
            spellCheck={false}
            disabled={!!busy}
            onChange={(e) =>
              edit(
                (s) => {
                  s.originals[rawKey(s)] = e.target.value
                },
                'raw/' + rawKey(shot)
              )
            }
          />
        </div>
      )}
      <footer className="prompt-foot">
        <button onClick={() => move(2)}>
          {shot.refs.slice(0, 4).map((r) => (
            <SheetImage key={r.id} item={r} />
          ))}
          참조 {shot.refs.length}개<ChevronRight size={13} />
        </button>
        <span className="p-end" />
        <button onClick={() => move(3)}>
          <Clock3 size={14} />
          {shot.cuts.length}컷 · {secs(total(shot.cuts))}초<ArrowUpRight size={14} />
        </button>
      </footer>
    </div>
  )
}
function VersionRef({ item, index }: { item: Sheet; index: number }) {
  const stale = useReferenceState(item)
  return (
    <figure>
      {stale === false ? (
        <SheetImage item={item} />
      ) : (
        <span className="thumb historical-change">{stale ? '원본 변경' : '확인 중'}</span>
      )}
      <figcaption>
        <b>
          {pad(index + 1)} · {roles[item.role]}
        </b>
        {item.name}
        <small title={item.hash}>{item.hash.slice(0, 12)}</small>
      </figcaption>
    </figure>
  )
}
function VersionContent({ item: v }: { item: Version }) {
  const { modal } = useStudio()
  const { edit, setTab, reveal, reviewTake } = useSession()
  const [style, select] = useState<'변경 비교' | '원문'>('변경 비교')
  const [cursor, jump] = useState(0)
  const diff = useRef<HTMLPreElement>(null)
  const changes = v.delta.filter(([k], i) => k !== '=' && (i === 0 || v.delta[i - 1][0] === '=')).length
  useLayoutEffect(() => {
    const box = diff.current
    if (!box) return
    const target =
      style === '변경 비교' && v.number > 1 && box.querySelectorAll<HTMLElement>('[data-change]')[cursor]
    if (!target) {
      box.scrollTop = 0
      return
    }
    box.scrollTop +=
      target.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * 0.35
  }, [cursor, style, v])
  function restore() {
    modal({
      kind: 'confirm',
      title: 'v' + pad(v.number) + '의 원문과 참조를 불러올까요?',
      note: '현재 촬영값은 유지합니다. 복원한 참조는 원본을 다시 확인한 뒤 승인하세요.',
      action: '초안으로 불러오기',
      run: () => {
        edit((s) => {
          s.platform = v.platform
          s.web = v.web ?? false
          delete s.branch
          s.model = v.model
          if (v.speech) s.speech = structuredClone(v.speech)
          else delete s.speech
          s.fields = structuredClone(v.fields)
          s.originals[rawKey(s)] = v.raw
          s.mode = v.mode
          s.refs = v.refs.map((r) => ({ ...r, approved: false }))
        })
        setTab('블록')
      },
    })
  }
  return (
    <article className="version-doc">
      <div className="version-title">
        <h2>v{pad(v.number)}</h2>
        <span className="p-sub">
          {v.model} · {new Date(v.created).toLocaleString('ko-KR')}
        </span>
        <span className="p-end" />
        <IconButton label="발행 파일 보기" onClick={() => reveal(v.file)}>
          <FolderOpen />
        </IconButton>
        <button className="btn" onClick={restore}>
          <Undo2 size={14} />
          초안으로
        </button>
      </div>
      <strong className="change-line">{v.summary}</strong>
      <div className="version-diff">
        <Segments options={['변경 비교', '원문'] as const} label="버전 보기" value={style} choose={select} />
        {style === '변경 비교' && v.number > 1 && changes > 0 && (
          <span className="change-jump">
            <IconButton
              label="이전 변경점"
              disabled={changes < 2}
              onClick={() => jump((cursor + changes - 1) % changes)}
            >
              <ChevronRight style={{ transform: 'rotate(180deg)' }} />
            </IconButton>
            {cursor + 1} / {changes}
            <IconButton
              label="다음 변경점"
              disabled={changes < 2}
              onClick={() => jump((cursor + 1) % changes)}
            >
              <ChevronRight />
            </IconButton>
          </span>
        )}
        {style === '변경 비교' && (
          <span>
            {v.number === 1 ? '첫 발행본' : 'v' + pad(v.number - 1) + ' 대비'}
            <ins>추가</ins>
            <del>삭제</del>
          </span>
        )}
      </div>
      <pre className="delta" ref={diff}>
        {style === '원문'
          ? v.raw
          : v.delta.map(([k, t], i) => {
              const start = i === 0 || v.delta[i - 1][0] === '=' ? '' : undefined
              return k === '+' ? (
                <ins data-change={start} key={i}>
                  {t}
                </ins>
              ) : k === '-' ? (
                <del data-change={start} key={i}>
                  {t}
                </del>
              ) : (
                <span key={i}>{t}</span>
              )
            })}
      </pre>
      <h3>발행 당시 참조 · {v.refs.length}</h3>
      <div className="version-refs">
        {v.refs.map((r, i) => (
          <VersionRef key={r.id} item={r} index={i} />
        ))}
      </div>
      <h3>테이크 · {v.results.length}</h3>
      <div className="version-refs">
        {v.results.map((r) => (
          <figure key={r.code}>
            <button className="take-result" onClick={() => reviewTake(r.id)} title={r.code + ' 검수 열기'}>
              {r.kind === 'image' ? (
                <SheetImage item={{ rel: r.file, name: r.code }} />
              ) : (
                <>
                  <Clock3 size={18} />
                  검수 열기
                </>
              )}
            </button>
            <figcaption>
              {r.code} ·{' '}
              {r.locked
                ? '확정'
                : r.status === 'passed'
                  ? '채택'
                  : r.status === 'needs_edit'
                    ? '수정'
                    : r.status === 'rejected'
                      ? '기각'
                      : '검수 전'}
            </figcaption>
          </figure>
        ))}
      </div>
    </article>
  )
}
function Versions() {
  const { versions, setTab } = useSession()
  const [id, select] = useState('')
  const v = versions.find((t) => t.id === id) ?? versions[0]
  return !v ? (
    <Empty icon={<History />} title="아직 발행한 버전이 없습니다">
      <p>현재 씬의 원문을 검사하고 첫 버전을 발행하세요.</p>
      <button className="btn" onClick={() => setTab('블록')}>
        블록 편집
      </button>
    </Empty>
  ) : (
    <div className="version-pane">
      <nav>
        {versions.map((r) => (
          <button key={r.id} onClick={() => select(r.id)} aria-pressed={r.id === v.id}>
            <b>v{pad(r.number)}</b>
            <span className="truncate">{r.model}</span>
            <small>{r.summary}</small>
          </button>
        ))}
      </nav>
      <VersionContent key={v.id} item={v} />
    </div>
  )
}
export function PromptWorkspace() {
  const { tab, shot } = useSession()
  return tab === '블록' ? <BlockEditor /> : tab === '버전' ? <Versions key={shot.id} /> : <Board />
}

function Inspection() {
  const { modal, titles } = useStudio()
  const { shot, audit, edit, busy, check, publish, versions, exceptions, dirty, move } = useSession()
  const [summary, setSummary] = useState(''),
    [reasons, set] = useState<Record<string, string>>({})
  const r = audit?.report
  const pending = shot.refs.filter((r) => !r.approved).length
  const canPublish = !!r && !r.hard && !r.rubrics.length && !pending && !dirty && !busy
  useEffect(() => {
    setSummary('')
  }, [shot.id, versions.length])
  function ask(op: 'judge' | 'correct') {
    modal({
      kind: 'confirm',
      title: op === 'judge' ? 'AI 판정을 요청할까요?' : '교정안을 받을까요?',
      note: '설정된 AI에 원문과 근거를 한 번 보냅니다. 구독 한도나 API 요금이 적용될 수 있습니다.',
      action: '한 번 요청',
      run: () => void check(op),
    })
  }
  function issue() {
    if (!canPublish) return
    const run = () => void publish(summary)
    if (r.soft)
      modal({
        kind: 'confirm',
        title: '권장 사항을 확인했나요?',
        note: '권장 사항 ' + r.soft + '건과 함께 새 판을 발행합니다. 발행한 원문은 덮어쓰지 않습니다.',
        action: '확인 후 발행',
        run,
      })
    else run()
  }
  return (
    <>
      <Group title="대상 모델">
        <Target />
        <Text
          label="모델 이름"
          value={shot.model}
          max={128}
          change={(v) =>
            edit((s) => {
              s.model = v
            }, 'model')
          }
        />
        {(['guide', 'focus'] as const).map((k) => (
          <label key={k} className="p-text">
            {k === 'guide' ? '모델 가이드' : '장르·캐릭터 근거'}
            <select
              value={shot[k]}
              onChange={(e) =>
                edit((s) => {
                  s[k] = e.target.value
                })
              }
            >
              <option value="">위키에서 자동 선택</option>
              {titles
                .filter((t) => (k === 'guide' ? t.rel.includes('guides/') : !t.rel.includes('guides/')))
                .map((t) => (
                  <option key={t.rel} value={t.rel}>
                    {t.title}
                  </option>
                ))}
            </select>
          </label>
        ))}
        <button
          className={'btn ' + (!audit ? 'primary' : '')}
          disabled={!!busy || !rawOf(shot).trim()}
          onClick={() => check('inspect', [])}
        >
          <ShieldCheck />
          저장하고 검사
        </button>
      </Group>
      {!!pending && (
        <Group title={'참조 승인 대기 ' + pending + '개'}>
          <button className="btn" onClick={() => move(2)}>
            시트에서 확인
          </button>
        </Group>
      )}
      {audit && r && (
        <Group
          title={r.hard ? '발행 차단' : r.rubrics.length ? '판정 대기' : r.soft ? '권장 사항' : '검사 통과'}
          extra={
            <span className={r.hard ? 'p-warn' : 'p-ok'}>
              필수 {r.hard} · 권장 {r.soft}
            </span>
          }
        >
          {r.issues.map((t) => (
            <div className="gate-issue" key={t.id}>
              <b>{t.title}</b>
              <p>{t.message}</p>
              {t.can_override && (
                <>
                  <Text
                    label="이번 예외 사유"
                    max={160}
                    value={reasons[t.id] ?? ''}
                    change={(v) => set((s) => ({ ...s, [t.id]: v }))}
                  />
                  <button
                    className="btn"
                    disabled={!reasons[t.id]?.trim()}
                    onClick={() =>
                      check('inspect', [...exceptions, { id: t.id, reason: reasons[t.id], checked: true }])
                    }
                  >
                    이 내용에만 예외 적용
                  </button>
                </>
              )}
            </div>
          ))}
          {r.overrides.length > 0 && <p>이번 판 예외 · {r.overrides.join(', ')}</p>}
          {!!r.rubrics.length && (
            <button className="btn" onClick={() => ask('judge')}>
              AI 판정 {r.rubrics.length}건
            </button>
          )}
          {!!r.soft && !r.hard && r.suggestion == null && !r.rubrics.length && (
            <button className="btn" onClick={() => ask('correct')}>
              교정안 요청
            </button>
          )}
          {r.suggestion != null && (
            <details open>
              <summary>교정안 검토</summary>
              <pre>{r.suggestion}</pre>
              <button
                className="btn"
                onClick={() =>
                  edit((s) => {
                    s.mode = 'raw'
                    s.originals[rawKey(s)] = r.suggestion!
                  })
                }
              >
                원문에 반영
              </button>
            </details>
          )}
          <details className="audit-read">
            <summary>
              <BookOpen size={14} />
              위키 근거 · {audit.context.read.length}개
            </summary>
            {audit.context.read.map((s) => (
              <p key={s}>{s}</p>
            ))}
            {[audit.context.l0, audit.context.l1, audit.context.l2].map((v, i) => (
              <details key={i}>
                <summary>
                  L{i} · {audit.context.bounds[i]} / {[750, 500, 4000][i]}
                </summary>
                <pre>{v}</pre>
              </details>
            ))}
          </details>
          <Text
            label="달라진 점 한 줄"
            value={summary}
            max={180}
            hint="비워 두면 자동으로 요약합니다"
            change={setSummary}
          />
          <button className="btn primary" disabled={!canPublish} onClick={issue}>
            <FileCheck2 />v{pad((versions[0]?.number ?? 0) + 1)} 발행
          </button>
        </Group>
      )}
    </>
  )
}
function SceneInfo() {
  const { shot, edit, move, output, reveal } = useSession()
  return (
    <>
      <Group title="씬 정보">
        <Text
          label="씬 이름"
          value={shot.title}
          change={(v) =>
            edit((s) => {
              s.title = v
            }, 'title')
          }
        />
        <p>
          {shot.cuts.length}컷 · {shot.aspect} · {secs(total(shot.cuts))}초
        </p>
        <Text
          label="편집 메모"
          value={shot.notes}
          lines={5}
          max={8192}
          change={(v) =>
            edit((s) => {
              s.notes = v
            }, 'notes')
          }
        />
      </Group>
      <Group title="프리비즈">
        {output && (
          <>
            <div className="p-render">
              <Still file={output.still} alt="촬영 스틸" />
            </div>
            <button className="btn" onClick={() => reveal(output.file)}>
              <FolderOpen />
              영상 보기
            </button>
          </>
        )}
        <button className="btn" onClick={() => move(3)}>
          연출안 열기
        </button>
      </Group>
    </>
  )
}
export function PromptPanel() {
  const { dock, setDock, shot, busy } = useSession()
  return (
    <>
      <Segments
        options={['검사', '제작 도구', '씬 정보'] as const}
        label="프롬프트 패널"
        value={dock}
        choose={setDock}
      />
      <div className="p-scroll" key={dock + shot.id}>
        <fieldset disabled={!!busy}>
          {dock === '검사' ? <Inspection /> : dock === '씬 정보' ? <SceneInfo /> : <Tools />}
        </fieldset>
      </div>
    </>
  )
}
