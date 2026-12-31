import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Download, FileArchive, Folder, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { errorText } from '../model'
import { Busy, IconButton } from '../ui'
import { cueLabel, cueLanguages } from './cues'
import { FPS, stamp } from './production'
import { useSession } from './session'
import { portableSize, runTimeline } from './timeline'
import './portable-review.css'

type Lang = (typeof cueLanguages)[number]
type Option = { languages: Lang[]; bytes: number; token: string }
type Inspection = {
  rev: number
  frames: number
  clips: number
  width: number
  height: number
  burned: boolean
  final: { id: number; rev: number; hash: string } | null
  unavailable: 'missing' | 'damaged' | null
  options: Option[]
}
type Props = { close: () => void; confirm: (token: string) => void }

const count = (n: number) => n.toLocaleString('ko-KR')
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const present = (v: unknown) => typeof v === 'string' && !!v.trim()
const malformed = '발행 정보와 자막 목록을 확인할 수 없습니다. 다시 점검하세요.'

function checked(data: Inspection, rev: number) {
  if (!data || data.rev !== rev) throw Error('저장판이 바뀌었습니다. 다시 점검하세요.')
  const { frames, clips, width, height, burned, final, unavailable, options } = data
  if (![frames, clips, width, height].every(positive) || clips > frames ||
    typeof burned !== 'boolean' || !Array.isArray(options)) throw Error(malformed)

  if (unavailable === 'missing' || unavailable === 'damaged') {
    if (final !== null || options.length) throw Error(malformed)
    return data
  }
  if (unavailable !== null || !final || !positive(final.id) || !positive(final.rev) || !present(final.hash) ||
    !options.length || options.length > 2 ** cueLanguages.length || options[0]?.languages?.length !== 0) throw Error(malformed)

  // 같은 언어 조합과 승인 지문은 한 번씩만 허용한다.
  const combinations = new Set<string>()
  const tokens = new Set<string>()
  const available = new Set<Lang>()
  for (const option of options) {
    if (!option || !Array.isArray(option.languages) || !positive(option.bytes) || !present(option.token))
      throw Error(malformed)
    const ordered = cueLanguages.filter((lang) => option.languages.includes(lang))
    if (ordered.length !== option.languages.length || ordered.some((lang, i) => lang !== option.languages[i]))
      throw Error(malformed)
    for (const lang of ordered) available.add(lang)
    combinations.add(ordered.join())
    tokens.add(option.token)
  }
  if (combinations.size !== options.length || tokens.size !== options.length ||
    options.length !== 2 ** available.size) throw Error(malformed)
  return data
}

function Details({ data }: { data: Inspection }) {
  return (
    <dl className="pack-details">
      <div>
        <dt>최종 발행본</dt>
        <dd>{data.final ? <>발행 #{data.final.id} <span>{data.final.rev}판</span></>
          : data.unavailable === 'missing' ? '없음' : '확인 불가'}</dd>
      </div>
      <div>
        <dt>해상도</dt>
        <dd>{data.width} × {data.height}</dd>
      </div>
      <div>
        <dt>길이 · {FPS}fps</dt>
        <dd><b className="mono" title="분, 초, 프레임">{stamp(data.frames)}</b> <span>{count(data.frames)}프레임</span></dd>
      </div>
      <div>
        <dt>전체 컷</dt>
        <dd>{count(data.clips)}컷</dd>
      </div>
    </dl>
  )
}

function Contents({ option }: { option: Option }) {
  return (
    <section className="pack-contents" aria-label="인계 파일 구성">
      <div className="row between pack-file" aria-live="polite" aria-atomic="true">
        <FileArchive size={24} aria-hidden="true" />
        <div className="grow">
          <h3>발행본.otioz</h3>
          <span>내부 파일 {3 + option.languages.length}개</span>
        </div>
        <div data-pack="size" data-bytes={option.bytes}>
          <strong>예상 {portableSize(option.bytes)}</strong>
          <span>{count(option.bytes)}바이트</span>
        </div>
      </div>
      <ul className="pack-files" aria-label="포함 파일">
        <li><span>최종 영상과 혼합 소리</span><code>media/final.mp4</code></li>
        <li><span>컷 위치와 소리 1트랙</span><code>content.otio</code></li>
        <li><span>OTIOZ 1.0.0</span><code>version.txt</code></li>
        {option.languages.map((lang) => (
          <li key={lang}><span>{cueLabel(lang)} 자막</span><code>captions/{lang}.srt</code></li>
        ))}
      </ul>
      <p className="pack-open">OTIOZ를 지원하는 편집기에서 열거나 빈 폴더에 압축을 풀어 content.otio와 media 폴더를 함께 사용하세요.</p>
      <div className="pack-excluded">
        <h3>포함하지 않는 자료</h3>
        <p>원본 테이크, 재사용 에셋, 별도 음원, 대본, 프롬프트, 검토 메모와 선택하지 않은 자막 파일</p>
      </div>
    </section>
  )
}

function Choices({ data, option, toggle }: {
  data: Inspection
  option: Option
  toggle: (lang: Lang, on: boolean) => void
}) {
  const available = cueLanguages.filter((lang) => data.options.some((item) => item.languages.includes(lang)))
  return (
    <div className="pack-choices">
      <section>
        <div className="row between">
          <h3 id="pack-captions">별도 자막 파일 (SRT)</h3>
          {!!available.length && <span className="muted">{option.languages.length}개 선택</span>}
        </div>
        {available.length ? (
          <div className="pack-languages" role="group" aria-labelledby="pack-captions" aria-describedby="pack-burn">
            {available.map((lang) => (
              <label key={lang} className="row">
                <input type="checkbox" data-pack="language" data-lang={lang} checked={option.languages.includes(lang)}
                  onChange={(e) => toggle(lang, e.target.checked)} />
                {cueLabel(lang)}
              </label>
            ))}
          </div>
        ) : <p>이 발행본에는 별도로 담을 자막 파일이 없습니다.</p>}
        {data.burned ? (
          <p className="pack-warning" id="pack-burn">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>영상에 입힌 자막은 선택을 모두 해제해도 보입니다. SRT를 함께 켜면 자막이 겹칠 수 있습니다.</span>
          </p>
        ) : (
          <p id="pack-burn">영상에 입힌 자막은 없습니다.{!!available.length && ' 선택한 언어의 SRT만 담습니다.'}</p>
        )}
      </section>
      <section>
        <h3>편집 범위</h3>
        <p>최종 영상의 화질과 소리를 유지한 채 컷별로 다시 편집할 수 있습니다. 화면 효과를 분리하거나 원음과 추가 음향을 따로 조절할 수 없습니다.</p>
        <p>잘라낸 원본 구간이나 개별 효과·음향이 필요하면 ‘OTIO · FCPXML 인계 점검’에서 원본 편집본을 준비하세요.</p>
      </section>
      <section>
        <h3>전달 전 확인</h3>
        <p>최종 MP4를 그대로 담아 대사와 화면 속 정보, 파일 메타데이터가 남습니다. 개인 정보를 가리거나 파일을 암호화하지 않습니다.</p>
      </section>
    </div>
  )
}

export function PortableReview({ close, confirm }: Props) {
  const { rev, query, dirty, busy, flags } = useSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const finished = useRef(false)
  const [request, retry] = useState({ rev, query })
  const [result, setResult] = useState<{ request: typeof request; data?: Inspection; error?: string }>()
  const [selected, setSelected] = useState<Lang[]>([])
  const blocked = dirty || !positive(rev) ? '편집 내용을 저장한 뒤 다시 점검하세요.'
    : rev !== request.rev || query !== request.query ? '회차나 저장판이 바뀌었습니다. 다시 점검하세요.' : ''
  const current = !busy && !blocked && result?.request === request ? result : undefined
  const data = current?.data
  const error = blocked || current?.error
  const option = data?.options.find((item) => item.languages.join() === selected.join())

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  useLayoutEffect(() => {
    setSelected([])
    setResult(undefined)
    if (busy || blocked) return
    let active = true
    async function inspect() {
      try {
        const response = await runTimeline<Inspection>(request.query, 'inspect_portable', { rev: request.rev })
        if (active && !finished.current) setResult({ request, data: checked(response, request.rev) })
      } catch (e) {
        if (active && !finished.current)
          setResult({ request, error: errorText(e) || '발행본을 점검하지 못했습니다.' })
      }
    }
    void inspect()
    return () => { active = false }
  }, [request, busy, blocked])

  function toggle(lang: Lang, on: boolean) {
    setSelected((previous) => cueLanguages.filter((key) => key === lang ? on : previous.includes(key)))
  }

  function cancel() {
    if (finished.current) return
    finished.current = true
    close()
  }

  function submit() {
    if (!data?.final || !option || finished.current || flags.current.busy || flags.current.dirty) return
    finished.current = true
    confirm(option.token)
  }

  function keyboard(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return
    if (e.key === 'Escape') {
      e.preventDefault()
      cancel()
    } else if (e.key === 'Enter' && e.repeat) {
      e.preventDefault()
    } else if (e.key === 'Tab') {
      const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled'))
      const index = controls.indexOf(e.target as HTMLElement)
      const next = index < 0 ? 0 : (index + (e.shiftKey ? -1 : 1) + controls.length) % controls.length
      e.preventDefault()
      controls[next]?.focus()
    }
  }

  return createPortal(
    <dialog ref={dialog} className="modal portable-review" aria-labelledby="pack-title"
      onKeyDown={keyboard} onCancel={(e) => { e.preventDefault(); cancel() }}>
      <div className="dialog-shell">
        <header className="dialog-head row">
          <h2 id="pack-title">한 파일로 인계</h2>
          <span className="grow muted">OTIOZ</span>
          {data && <span>저장 {data.rev}판</span>}
          <IconButton data-pack="close" label="인계 창 닫기" onClick={cancel}><X /></IconButton>
        </header>
        {data ? (
          <div className="pack-body" data-pack="ready" data-clips={data.clips}>
            <Details data={data} />
            {option ? (
              <div className="pack-columns">
                <Choices data={data} option={option} toggle={toggle} />
                <Contents option={option} />
              </div>
            ) : (
              <div className="empty pack-state" role="status" data-pack="blocked">
                <TriangleAlert className="warning" size={24} aria-hidden="true" />
                <h3>{data.unavailable === 'missing'
                  ? '현재 저장판의 최종 영상이 없습니다.'
                  : '최종 영상이나 자막 등 발행 파일을 확인할 수 없습니다.'}</h3>
                <p>
                  {data.unavailable === 'damaged' && '파일이 손상되었거나 발행 기록과 다릅니다. '}
                  창을 닫고 출력 패널에서 ‘최종 영상 렌더’를 실행한 뒤 다시 ‘한 파일로 인계’를 여세요.
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="empty pack-state">
            {error ? (
              <>
                <h3>인계 점검을 마치지 못했습니다.</h3>
                <p className="error" role="alert" data-pack="error">{error}</p>
                <button type="button" className="btn" data-pack="retry" disabled={dirty || !!busy || !positive(rev)}
                  onClick={() => retry({ rev, query })}>
                  <RefreshCw size={16} />다시 점검
                </button>
              </>
            ) : <Busy>{busy || '저장판과 최종 영상, 자막 확인 중'}</Busy>}
          </div>
        )}
        <footer className="dialog-footer row">
          <div className="grow">
            <strong className="row"><Folder size={16} aria-hidden="true" />04_편집 › 새 이동인계 폴더 › 발행본.otioz</strong>
            <p className="muted">외부 전송 없이 이 Mac에 저장합니다. 발행본.otioz 하나만 전달하세요.</p>
          </div>
          <button type="button" className="btn large" onClick={cancel}>취소</button>
          <button type="button" className="btn large primary" data-pack="submit" disabled={!option} onClick={submit}>
            <Download size={16} />인계 파일 만들기
          </button>
        </footer>
      </div>
    </dialog>,
    document.body
  )
}
