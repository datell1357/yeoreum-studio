import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  FileArchive,
  Check,
  ChevronRight,
  Copy,
  Download,
  FileCheck2,
  FolderOpen,
  Headphones,
  Plus,
  Redo2,
  ScanText,
  Scissors,
  Settings2,
  Trash2,
  X,
} from 'lucide-react'
import { IconButton } from '../ui'
import { basename, dateTime, errorText } from '../model'
import { useStudio } from '../workbench'
import { Group, Numeric, Segments } from './controls'
import { pad, secs, stamp } from './production'
import { useSession } from './session'
import {
  actions,
  checkPatch,
  draftOnly,
  languages,
  playable,
  portableSize,
  readingOf,
  retainPlan,
  retainResult,
  runTimeline,
  trimRange,
  type Assembly,
  type Catalog,
  type Clip,
  type Patch,
  type Product,
  type Receipt,
  type RetainMode,
  type Sound,
  type Source,
  type point,
} from './timeline'

import { cueLabel } from './cues'
import { CueEditor } from './CueEditor'
import { ReviewNotes } from './ReviewNotes'
import { Changes } from './Changes.tsx'
import { RestoreEdit } from './RestoreEdit'
import { Editions } from './Editions'
import { EffectsPanel } from './EffectsPanel'
import { RevisionPlan } from './RevisionPlan'
import { speechWindow } from './revision'
export type Panel = '편집' | '대사' | '자막' | '효과' | '출력'
type Props = {
  catalog: Catalog
  assembly: Assembly
  hit?: ReturnType<typeof point>
  source?: Source
  panel: Panel
  setPanel: (p: Panel) => void
  change: (builder: (v: Assembly) => void, group?: string) => void
  split: () => void
  move: (from: number, to: number, operation?: 'remove' | 'copy') => void
  replace: (s: Source) => void
  produce: (key: Product) => void
  onDelivered: () => void
  seek: (n: number) => void
}
type Update = (fn: (clip: Clip) => void, group?: string) => void

function SoundPicker({
  value,
  set,
  label,
}: {
  value: Sound | null
  set: (s: Sound | null) => void
  label: string
}) {
  const { query } = useSession()
  const [search, input] = useState(''),
    [error, fail] = useState('')
  const [items, show] = useState<(Sound & { duration: number | null })[]>()
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      runTimeline<(Sound & { duration: number | null })[]>(query, 'sounds', { query: search })
        .then((rows) => {
          if (current) {
            show(rows)
            fail('')
          }
        })
        .catch((e) => {
          if (current) fail(errorText(e))
        })
    }, 150)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [search, query])
  return (
    <div className="sound-picker">
      <input
        value={search}
        aria-label={label + ' 검색'}
        placeholder="에셋에서 소리 찾기"
        onChange={(e) => input(e.target.value)}
      />
      <select
        aria-label={label}
        value={value?.rel || ''}
        title={value?.rel}
        onChange={(e) => {
          const s = items?.find((v) => v.rel === e.target.value)
          set(s?.hash ? { rel: s.rel, hash: s.hash } : null)
        }}
      >
        <option value="">연결 안 함</option>
        {value && !items?.some((v) => v.rel === value.rel) && (
          <option value={value.rel}>{basename(value.rel)}</option>
        )}
        {items?.map((s) => (
          <option key={s.rel} value={s.rel} disabled={!s.hash}>
            {s.rel}
            {s.duration ? ' · ' + s.duration.toFixed(1) + '초' : ''}
            {s.hash ? '' : ' · 확인 중'}
          </option>
        ))}
      </select>
      {error ? (
        <p className="p-warn">{error}</p>
      ) : (
        !items?.length &&
        !value && (
          <p>{items ? '연결할 오디오가 없습니다. 에셋 폴더를 확인하세요.' : '소리를 찾고 있습니다.'}</p>
        )
      )}
    </div>
  )
}

function SpeechPanel({
  clip,
  source,
  position,
  startHere,
  patch,
  seek,
}: {
  clip: Clip
  source: Source
  position: number
  startHere: boolean
  patch: Update
  seek: (n: number) => void
}) {
  const [recording, custom] = useState(false)
  const [selection, select] = useState('')
  const { start, end, existing } = speechWindow(clip, position)
  function draft(): Patch {
    const word = (selection || clip.script).trim().slice(0, 300)
    const reading =
      word === source.speech?.script && source.speech.reading ? source.speech.reading : readingOf(word)
    return { start, end: existing ? clip.end : end, word, reading: reading.slice(0, 300), sound: null }
  }
  const [part, set] = useState<Patch | null>(() =>
    startHere && !existing && clip.script.trim() ? draft() : null
  )
  const problem = !part
    ? ''
    : part.start < source.first || part.end > source.frames
      ? '확인한 원본 구간 안에서만 교체할 수 있습니다.'
      : recording && !part.sound
        ? '교체할 녹음을 고르세요.'
        : checkPatch(clip, part)
  function begin() {
    set(draft())
    custom(false)
  }
  return (
    <>
      <Group title="대본 대조용 원문">
        <textarea
          aria-label="클립 대사"
          placeholder="녹음한 원문을 입력하세요."
          value={clip.script}
          maxLength={600}
          onSelect={(e) => {
            const field = e.currentTarget
            select(field.value.slice(field.selectionStart, field.selectionEnd))
          }}
          onChange={(e) => {
            const next = e.target.value.replace(/[\r\n\t]+/g, ' ')
            patch((c) => (c.script = next), 'script')
          }}
        />
        {!!source.speech?.reading && <p>발행한 읽는 법 · {source.speech.reading}</p>}
        {clip.patches.some((p) => !clip.script.includes(p.word)) && (
          <p role="alert" className="p-warn">
            대본에서 사라진 말을 확인하고 교체 구간을 다시 지정하세요.
          </p>
        )}
      </Group>
      <Group title="발음 구간 교체" extra={<span>원본 {position} f</span>}>
        {clip.patches.map((p) => (
          <div className="row patch-row" key={p.start}>
            <button
              className="truncate"
              data-patch-start={p.start}
              onClick={() => seek(p.start)}
              title={p.word + ' → ' + (p.sound?.rel ?? p.reading)}
            >
              <b>
                {p.start} ~ {p.end} f
              </b>
              <span className="truncate">
                {p.word} → {p.sound ? basename(p.sound.rel) : p.reading}
              </span>
            </button>
            <IconButton
              label={p.start + '프레임 교체 해제'}
              onClick={() => patch((c) => (c.patches = c.patches.filter((v) => v.start !== p.start)))}
            >
              <X />
            </IconButton>
          </div>
        ))}
        {!part ? (
          <>
            <p>대본에서 바꿀 말을 선택한 뒤 재생 헤드를 시작점에 놓으세요. 구간 밖의 원음은 유지합니다.</p>
            <button className="btn" onClick={begin} disabled={!clip.script.trim()}>
              <Plus size={15} />
              교체 구간 추가
            </button>
          </>
        ) : (
          <>
            <label className="p-text">
              바꿀 말
              <input
                aria-label="바꿀 말"
                maxLength={300}
                value={part.word}
                onChange={(e) => set({ ...part, word: e.target.value })}
              />
            </label>
            <Segments
              options={['Mac 음성', '녹음 파일']}
              label="교체 방식"
              value={recording ? '녹음 파일' : 'Mac 음성'}
              choose={(mode) => {
                custom(mode === '녹음 파일')
                set({ ...part, sound: null })
              }}
            />
            {recording ? (
              <SoundPicker label="교체할 녹음" value={part.sound} set={(sound) => set({ ...part, sound })} />
            ) : (
              <>
                <label className="p-text">
                  읽을 말
                  <input
                    aria-label="읽을 말"
                    maxLength={300}
                    value={part.reading}
                    onChange={(e) => set({ ...part, reading: e.target.value })}
                  />
                </label>
                <button className="link-btn" onClick={() => set({ ...part, reading: readingOf(part.word) })}>
                  발음 제안 적용
                </button>
              </>
            )}
            <Numeric
              label="교체 시작"
              min={clip.start}
              max={clip.end - 1}
              value={part.start}
              change={(start) => set({ ...part, start })}
              unit="f"
            />
            <Numeric
              label="교체 끝"
              min={clip.start + 1}
              max={clip.end}
              value={part.end}
              change={(end) => set({ ...part, end })}
              unit="f"
            />
            <div className="row between">
              <button className="link-btn" onClick={() => set({ ...part, start: position })}>
                현재부터
              </button>
              <button className="link-btn" onClick={() => set({ ...part, end: position + 1 })}>
                현재까지
              </button>
            </div>
            {problem ? (
              <p className="p-warn">{problem}</p>
            ) : (
              <p>
                {secs(part.end - part.start)}초 · 끝 프레임 제외.{' '}
                {recording ? '녹음을 사용합니다.' : '이 Mac의 유나 음성으로 합성합니다.'}
              </p>
            )}
            <div className="row">
              <button className="btn" onClick={() => set(null)}>
                취소
              </button>
              <button
                className="btn primary grow"
                disabled={!!problem}
                onClick={() => {
                  patch((c) => {
                    c.patches.push({ ...part, reading: recording ? '' : part.reading })
                    c.patches.sort((a, b) => a.start - b.start)
                  })
                  set(null)
                  select('')
                }}
              >
                <Check size={15} />
                구간 적용
              </button>
            </div>
          </>
        )}
      </Group>
    </>
  )
}

function OutputRow({ id, receipt }: { id: Product; receipt: Receipt }) {
  const { query } = useSession()
  const { fail } = useStudio()
  return (
    <div className="output-entry">
      <button
        title={receipt.file}
        onClick={() => runTimeline(query, 'reveal', { key: id, hash: receipt.hash }).catch(fail)}
      >
        <FolderOpen size={15} />
        <span className="truncate">
          {actions[id]} · {dateTime(receipt.time)}
        </span>
        <ChevronRight size={13} />
      </button>
      {receipt.notes.map((v) => (
        <p key={v} className="p-warn">
          {v}
        </p>
      ))}
    </div>
  )
}

const retainLabels = {
  master: '인계 MP4 그대로 복사',
  video: '화면 유지, 소리만 다시 출력',
  render: '전체 렌더',
}

type DeliverProps = Pick<Props, 'assembly' | 'catalog' | 'change' | 'produce' | 'seek' | 'onDelivered'> & {
  frame: number
  plan: ReturnType<typeof retainPlan>
  result?: { mode: RetainMode; rev: number }
}

function Deliver({
  assembly,
  catalog,
  plan,
  result,
  change,
  produce,
  frame,
  seek,
  onDelivered,
}: DeliverProps) {
  const { query, job, delivery, setDelivery, saveNow, dirty } = useSession()
  const { modal, notice } = useStudio()
  const { final, preview, verify, listen, exchange, portable, evidence } = delivery
  const { voice } = catalog
  const canSpeak = assembly.clips.some((c) => c.script.trim())
  const restricted = catalog.list.some(
    (s) =>
      draftOnly(s.model) && [...assembly.clips, ...(assembly.overlays ?? [])].some((c) => c.take === s.id)
  )
  const listenNow = () => {
    if (!final) return
    modal({
      kind: 'confirm',
      title: '최종 음성을 직접 들으셨나요?',
      note: final.file + '\n대본과 비교해 발음, 누락과 싱크를 확인한 경우에만 기록하세요.',
      action: '청취 확인 기록',
      run: () =>
        job('확인 기록 중', async () => {
          const rev = await saveNow()
          setDelivery(await runTimeline(query, 'listen', { rev, hash: final.hash, approved: true }))
          notice('직접 청취한 확인을 기록했습니다.')
        }),
    })
  }
  return (
    <>
      <Group title="영상 출력" extra={<span>24fps · 48kHz</span>}>
        <ReviewNotes frame={frame} seek={seek} />
        <Segments
          options={['16:9', '9:16', '1:1']}
          value={assembly.aspect}
          choose={(a) => change((v) => (v.aspect = a))}
          label="출력 화면비"
        />
        <select
          aria-label="출력 크기"
          value={assembly.size}
          onChange={(e) => change((v) => (v.size = Number(e.target.value) as Assembly['size']))}
        >
          {[480, 720, 1080].map((size) => (
            <option disabled={restricted && size !== 480} key={size} value={size}>
              {size}p{size === 480 ? ' · 초안' : ''}
            </option>
          ))}
        </select>
        <label className="row">
          <input
            type="checkbox"
            checked={assembly.burn}
            onChange={(e) => change((v) => (v.burn = e.target.checked))}
          />
          입력한 자막을 영상에 입히기
        </label>
        <p>
          H.264 · AAC · MP4와 언어별 SRT를 저장합니다.{restricted ? ' 이 모델은 480p 초안만 지원합니다.' : ''}
        </p>
        {plan && (
          <p role="status" data-retain-plan={plan.mode}>
            <strong>현재 예상 · {retainLabels[plan.mode]}</strong>
            <br />
            {plan.reason}
          </p>
        )}
        <button className="btn primary" data-produce="final" onClick={() => produce('final')}>
          <Download size={15} />
          최종 영상 렌더
        </button>
        {result && (
          <p role="status" className="p-ok" data-retain-result={result.mode}>
            마지막 출력 · {result.rev}판 · {retainLabels[result.mode]}
          </p>
        )}
        <Changes frame={frame} seek={seek} />
        <RestoreEdit frame={frame} seek={seek} />
        <Editions frame={frame} seek={seek} onDelivered={onDelivered} />
        {final && (
          <>
            <p className="p-ok">
              {final.width} × {final.height} · {final.frames}프레임 · 자막 {final.captions.length}개
            </p>
            <OutputRow id="final" receipt={final} />
          </>
        )}
        {preview && <OutputRow id="preview" receipt={preview} />}
      </Group>
      <Group
        title="대본과 실제 발음"
        extra={
          <button onClick={() => modal({ kind: 'settings', tab: '런타임 및 애드온' })}>
            <Settings2 size={14} />
            설정
          </button>
        }
      >
        <p>
          {!voice.installed
            ? 'whisper-cli를 먼저 연결하세요.'
            : !voice.model
              ? '다국어 인식 모델을 선택하세요.'
              : '한국어 · 로컬 인식 · ' + voice.model}
          {!final ? ' 최종 영상이 필요합니다.' : !canSpeak ? ' 대사 탭에서 원문을 입력하세요.' : ''}
        </p>
        <button
          className="btn"
          data-produce="verify"
          disabled={!voice.installed || !voice.model || !final || !canSpeak}
          onClick={() => produce('verify')}
        >
          <ScanText size={15} />
          최종 음성 대조
        </button>
        {verify && (
          <div className="comparison" data-match={verify.matched}>
            <strong className={verify.matched ? 'p-ok' : 'p-warn'}>
              {verify.matched
                ? '전사 일치 · ' + verify.characters + '자'
                : '불일치 · ' + (verify.start + 1) + '번째 글자부터'}
            </strong>
            <p>대본</p>
            <div>{verify.script}</div>
            <p>실제 전사</p>
            <div>{verify.transcript}</div>
            {!verify.matched && (
              <p className="p-warn">
                대본 “{verify.expected || '없음'}” → 전사 “{verify.heard || '없음'}”
              </p>
            )}
            <OutputRow id="verify" receipt={verify} />
          </div>
        )}
        <button className="btn" disabled={!final || !!listen} onClick={listenNow}>
          <Headphones size={15} />
          {listen ? '직접 청취 확인 · ' + dateTime(listen.time) : '직접 청취 확인'}
        </button>
      </Group>
      <Group title="외부 편집과 증적">
        <p>
          저장한 편집판에서 화면 효과와 혼합 음향, 자막을 컷별로 확인합니다. 현재 발행한 화면도 함께 보낼 수 있습니다.
        </p>
        {dirty && <p className="p-warn">인계를 점검하려면 편집 내용을 먼저 저장하세요.</p>}
        <button className="btn" disabled={dirty} data-produce="exchange" onClick={() => produce('exchange')}>
          <Download size={15} />
          OTIO · FCPXML 인계 점검
        </button>
        {exchange && (
          <>
            {exchange.handoff && (
              <p data-export-screen={exchange.handoff.screen?.id ?? 'original'}>
                {exchange.handoff.screen
                  ? '원본 편집본과 발행 화면 #' + exchange.handoff.screen.id + ' 포함'
                  : '원본 편집본만 포함'}
              </p>
            )}
            <OutputRow id="exchange" receipt={exchange} />
          </>
        )}
        <p>발행 영상과 컷 정보, 선택한 자막을 한 파일에 담습니다.</p>
        <button className="btn" disabled={dirty} data-produce="portable" onClick={() => produce('portable')}>
          <FileArchive size={15} />
          한 파일로 인계
        </button>
        {portable && (
          <>
            <p
              data-portable-id={portable.bundle.final.id}
              data-bytes={portable.bundle.bytes}
              data-languages={portable.bundle.languages.join(',')}
            >
              발행 #{portable.bundle.final.id} ·{' '}
              {portable.bundle.languages.map(cueLabel).join(' · ') || '별도 자막 없음'}{' '}
              · {portableSize(portable.bundle.bytes)}
            </p>
            <OutputRow id="portable" receipt={portable} />
          </>
        )}
        <p>기획부터 현재 편집판까지 제작 기록과 파일 목록을 묶습니다. 미확인 자료는 따로 표시합니다.</p>
        <button className="btn" data-produce="evidence" onClick={() => produce('evidence')}>
          <FileCheck2 size={15} />
          소명자료 만들기
        </button>
        {evidence && <OutputRow id="evidence" receipt={evidence} />}
        <button className="btn" onClick={() => modal({ kind: 'schedule' })}>
          <CalendarDays size={15} />
          일정과 백업
        </button>
      </Group>
    </>
  )
}

export function AssemblyPanel(props: Props) {
  const { panel, setPanel, hit, source, catalog, assembly, change, move, replace, seek } = props
  const { busy, move: go, query, delivery, dirty } = useSession()
  const { final } = delivery
  const plan = useMemo(() => retainPlan(assembly, catalog.list), [assembly, catalog.list])
  const mode = retainResult(final, !!plan)
  // 미저장 편집 중에는 세션이 현재판의 영수증을 숨긴다. 직전 판의 표시만 보존한다.
  const [last, setLast] = useState<{ query: typeof query; mode: RetainMode; rev: number }>()
  useEffect(() => {
    if (!final && dirty) return
    setLast(final && mode ? { query, mode, rev: final.rev } : undefined)
  }, [query, final, mode, dirty])
  const previous = !final && dirty && plan && last?.query === query ? last : undefined
  const result = final && mode ? { mode, rev: final.rev } : previous
  const clip = hit?.clip
  const scroll = useRef<HTMLDivElement>(null)
  const [startHere, setStartHere] = useState(false)
  function focusControl(selector: string) {
    const control = scroll.current?.querySelector<HTMLElement>(selector)
    control?.focus({ preventScroll: true })
    control?.scrollIntoView({ block: 'center' })
  }
  useLayoutEffect(() => {
    if (!startHere || !hit) return
    focusControl(
      hit.clip.script.trim()
        ? `[data-patch-start="${hit.source}"], input[aria-label="바꿀 말"]`
        : 'textarea[aria-label="클립 대사"]'
    )
    setStartHere(false)
  }, [startHere, hit])
  const range = source && clip ? trimRange(clip, source) : null
  const patch: Update = (fn, group = '') => {
    if (hit) change((v) => fn(v.clips[hit.index]), group ? 'clip/' + hit.index + '/' + group : '')
  }
  return (
    <>
      <Segments
        options={['편집', '대사', '자막', '효과', '출력']}
        value={panel}
        choose={setPanel}
        label="타임라인 설정"
      />
      <div className="p-scroll" key={panel} ref={scroll}>
        <fieldset disabled={!!busy}>
          {!hit || !clip ? (
            <Group title="확정 영상">
              {panel === '출력' && <ReviewNotes frame={0} seek={seek} />}
              <p>05 검수에서 채택하고 잠근 영상을 골라 타임라인에 추가하세요.</p>
              <button className="btn" onClick={() => go(5)}>
                검수 열기
              </button>
            </Group>
          ) : panel === '출력' ? (
            <Deliver {...props} frame={hit.frame} plan={plan} result={result} />
          ) : (
            <>
              <Group
                title={pad(hit.index + 1) + '번 컷'}
                extra={
                  <span className="mono">
                    {stamp(hit.start)} · {secs(hit.length)}초
                  </span>
                }
              >
                <select
                  aria-label="선택한 테이크 교체"
                  value={clip.take}
                  onChange={(e) => {
                    const s = catalog.list.find((row) => row.id === e.target.value)
                    if (s) replace(s)
                  }}
                >
                  {!source && <option value={clip.take}>원본 확인 필요</option>}
                  {catalog.list.map((s) => (
                    <option disabled={!playable(s)} key={s.id} value={s.id}>
                      {s.label} · {s.camera ? s.model : s.code + ' · v' + pad(s.version)}
                    </option>
                  ))}
                </select>
                {panel === '편집' && (
                  <>
                    {(!!assembly.cues?.length || !!assembly.overlays?.length) && (
                      <p>컷을 옮기거나 트림해도 독립 자막과 겹침 영상은 원래 시각에 남습니다.</p>
                    )}
                    <div className="row between clip-actions">
                      <IconButton
                        label="컷 앞으로"
                        disabled={hit.index === 0}
                        onClick={() => move(hit.index, hit.index - 1)}
                      >
                        <ArrowLeft />
                      </IconButton>
                      <IconButton
                        label="컷 뒤로"
                        disabled={hit.index + 1 >= assembly.clips.length}
                        onClick={() => move(hit.index, hit.index + 1)}
                      >
                        <ArrowRight />
                      </IconButton>
                      <IconButton
                        label="재생 위치에서 분할 (S)"
                        disabled={hit.source === clip.start || assembly.clips.length >= 512}
                        onClick={props.split}
                      >
                        <Scissors />
                      </IconButton>
                      <IconButton
                        label="컷 복제"
                        disabled={assembly.clips.length >= 512}
                        onClick={() => move(hit.index, hit.index + 1, 'copy')}
                      >
                        <Copy />
                      </IconButton>
                      <IconButton
                        label="타임라인에서 제거"
                        onClick={() => move(hit.index, hit.index, 'remove')}
                      >
                        <Trash2 />
                      </IconButton>
                    </div>
                    {source && (
                      <p>
                        {source.model} · {source.width} × {source.height} · {source.frames - source.first} f
                      </p>
                    )}
                  </>
                )}
              </Group>
              {panel === '편집' && source && range && (
                <>
                  <RevisionPlan
                    hit={hit}
                    source={source}
                    trim={() => {
                      seek(hit.start + hit.source - clip.start)
                      focusControl('input[aria-label="시작"]')
                    }}
                    speech={(start) => {
                      seek(hit.start + start - clip.start)
                      setStartHere(true)
                      setPanel('대사')
                    }}
                  />
                  <Group
                    title="원본 트림"
                    extra={
                      <button
                        onClick={() =>
                          patch((c) => {
                            c.start = source.first
                            c.end = source.frames
                          })
                        }
                      >
                        <Redo2 size={14} />
                        기본 구간
                      </button>
                    }
                  >
                    {source.camera && (
                      <p>
                        직접 확인한 구간 {source.first} ~ {source.frames} f
                      </p>
                    )}
                    {!source.camera && source.first > 0 && (
                      <p className="cut-reference">참조 앞컷 0.5초 · 12프레임 자동 제외</p>
                    )}
                    <Numeric
                      label="시작"
                      min={range.min}
                      max={Math.min(range.latestStart, clip.end - 1)}
                      value={clip.start}
                      unit="f"
                      change={(n) => patch((c) => (c.start = n), 'start')}
                    />
                    <Numeric
                      label="끝"
                      min={Math.max(range.earliestEnd, clip.start + 1)}
                      max={range.max}
                      value={clip.end}
                      unit="f"
                      change={(n) => patch((c) => (c.end = n), 'end')}
                    />
                    <div className="row between">
                      <button
                        className="link-btn"
                        disabled={hit.source < range.min || hit.source > range.latestStart}
                        onClick={() => patch((c) => (c.start = hit.source))}
                      >
                        현재부터
                      </button>
                      <span className="p-sub mono">{hit.source} f</span>
                      <button
                        className="link-btn"
                        disabled={hit.source + 1 < range.earliestEnd || hit.source >= range.max}
                        onClick={() => patch((c) => (c.end = hit.source + 1))}
                      >
                        현재까지
                      </button>
                    </div>
                    <p>
                      시작을 포함하고 끝은 제외합니다.
                      {clip.patches.length ? ' 교체한 음성 구간은 유지됩니다.' : ''}
                    </p>
                  </Group>
                  <Group
                    title="소리"
                    extra={
                      <button onClick={() => patch((c) => (c.volume = c.volume ? 0 : 100))}>
                        {clip.volume ? '원음 끄기' : '원음 켜기'}
                      </button>
                    }
                  >
                    <Numeric
                      label="원음"
                      slider
                      min={0}
                      max={150}
                      unit="%"
                      value={clip.volume}
                      change={(n) => patch((c) => (c.volume = n), 'volume')}
                    />
                    <SoundPicker
                      label="추가 음향"
                      value={clip.sound}
                      set={(sound) => patch((c) => (c.sound = sound))}
                    />
                    {clip.sound && (
                      <Numeric
                        label="추가"
                        slider
                        min={0}
                        max={150}
                        unit="%"
                        value={clip.level}
                        change={(n) => patch((c) => (c.level = n), 'level')}
                      />
                    )}
                  </Group>
                </>
              )}
              {panel === '대사' && source && (
                <SpeechPanel
                  key={clip.take + '/' + hit.index + '/' + clip.start + '/' + clip.end}
                  source={source}
                  clip={clip}
                  position={hit.source}
                  startHere={startHere}
                  patch={patch}
                  seek={(n) => seek(hit.start + n - clip.start)}
                />
              )}
              {panel === '효과' && (
                <EffectsPanel
                  assembly={assembly}
                  hit={hit}
                  catalog={catalog}
                  change={change}
                  seek={seek}
                  frame={hit.start + hit.source - clip.start}
                />
              )}
              {panel === '자막' && (
                <CueEditor
                  assembly={assembly}
                  frame={hit.start + hit.source - clip.start}
                  seek={seek}
                  change={change}
                />
              )}
              {panel === '자막' && !assembly.cues && (
                <Group
                  title="언어별 자막"
                  extra={
                    <button
                      disabled={!clip.script || clip.script.length > 160}
                      onClick={() => patch((c) => (c.captions[0] = c.script))}
                    >
                      대사 가져오기
                    </button>
                  }
                >
                  {languages.map((lang, i) => (
                    <label className="p-text" key={lang}>
                      {lang}
                      <textarea
                        aria-label={lang + ' 자막'}
                        rows={2}
                        maxLength={160}
                        value={clip.captions[i]}
                        onChange={(e) => {
                          const value = e.target.value.replace(/[\r\n\t]+/g, ' ')
                          patch((c) => (c.captions[i] = value), 'caption' + i)
                        }}
                      />
                    </label>
                  ))}
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={assembly.burn}
                      onChange={(e) => change((v) => (v.burn = e.target.checked))}
                    />
                    전체 영상에 자막 입히기
                  </label>
                  <p>각 컷과 같은 길이로 표시합니다. 비워 둔 언어는 건너뜁니다.</p>
                </Group>
              )}
            </>
          )}
        </fieldset>
      </div>
    </>
  )
}
