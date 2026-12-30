import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { FileArchive, RefreshCw, Square, X } from 'lucide-react'
import { errorText } from '../model'
import { Busy, IconButton } from '../ui'
import { useStudio } from '../workbench'
import { cueLabel, cueLanguages } from './cues'
import { FPS, stamp } from './production'
import { useSession } from './session'
import { portableSize, runTimeline, type Assembly, type Cue } from './timeline'
import './receive.css'

type Inspection = {
  token: string
  bytes: number
  width: number
  height: number
  frames: number
  clips: number
  languages: { lang: Cue['lang']; count: number }[]
  previews: { index: number; image: string }[]
}
type Saved = { rev: number; timeline: Assembly; backupFailed: boolean; source: string }
type Selection =
  | { step: 'list' | 'empty'; name?: never }
  | { step: 'inspect' | 'commit' | 'stop'; name: string }
  | { step: 'error'; message: string; name?: string }
  | { step: 'ready'; name: string; data: Inspection; approved: boolean }
type Task = { stop?: Promise<string>; dismiss?: boolean }
type Props = { close: () => void; done: (source: string) => void }

const count = (n: number) => n.toLocaleString('ko-KR')
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const previewError = '미리보기를 읽지 못했습니다. 파일을 확인하고 다시 점검하세요.'

async function checked(data: Inspection) {
  const { token, bytes, width, height, frames, clips, languages, previews } = data
  if (typeof token !== 'string' || !token.trim() || ![bytes, width, height, frames, clips].every(positive) ||
    clips > frames || !Array.isArray(languages) ||
    languages.some((c) => !cueLanguages.includes(c.lang) || !Number.isSafeInteger(c.count) || c.count < 0) ||
    new Set(languages.map((c) => c.lang)).size !== languages.length)
    throw Error('영상 정보나 자막 수를 확인할 수 없습니다. 다시 점검하세요.')

  const indices = [...new Set([0, Math.floor(frames / 2), frames - 1])]
  if (!Array.isArray(previews) || previews.length !== indices.length ||
    previews.some(({ index, image }, i) => index !== indices[i] ||
      typeof image !== 'string' || !image.startsWith('data:image/jpeg;base64,')))
    throw Error(previewError)

  // 실제 프레임을 모두 표시할 수 있을 때만 사용 구간을 승인할 수 있다.
  await Promise.all(previews.map(({ image }) => {
    const still = new Image()
    still.src = image
    return still.decode().catch(() => { throw Error(previewError) })
  }))
  return data
}

function Preview({ data, name }: { data: Inspection; name: string }) {
  const { bytes, width, height, frames, clips, languages, previews } = data
  const [position, choose] = useState(0)
  const frame = previews[position]
  const label = (index: number) => index === 0 ? '처음' : index === frames - 1 ? '끝' : '가운데'
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
    const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
    const focused = buttons.indexOf(e.target as HTMLButtonElement)
    const last = buttons.length - 1
    const next = e.key === 'ArrowLeft' ? Math.max(focused - 1, 0)
      : e.key === 'ArrowRight' ? Math.min(focused + 1, last)
      : e.key === 'Home' ? 0 : e.key === 'End' ? last : undefined
    if (next === undefined) return
    e.preventDefault()
    choose(next)
    buttons[next].focus()
  }
  return (
    <div className="receive-content" data-receive="ready" data-frames={frames} data-clips={clips} data-bytes={bytes}>
      <div className="receive-view">
        <div className="receive-screen">
          <img src={frame.image} data-frame={frame.index} alt={label(frame.index) + ' 화면 · ' + frame.index + '번 프레임'} />
          <span className="mono" aria-live="polite">{stamp(frame.index)} · {count(frame.index)} f</span>
        </div>
        <div className="receive-strip" role="group" aria-label="미리보기 프레임" onKeyDown={navigate}>
          {previews.map(({ index, image }, i) => (
            <button key={index} data-receive-frame={index} aria-pressed={i === position}
              aria-label={label(index) + ' · ' + index + '번 프레임'} onClick={() => choose(i)}>
              <img src={image} alt="" />
              <span>{label(index)}<small className="mono">{stamp(index)}</small></span>
            </button>
          ))}
        </div>
      </div>
      <div className="receive-info">
        <h3>{name}</h3>
        <dl>
          <div><dt>파일 크기</dt><dd title={count(bytes) + '바이트'}>{portableSize(bytes)}</dd></div>
          <div><dt>해상도</dt><dd>{width} × {height}</dd></div>
          <div><dt>길이 · {FPS}fps</dt><dd><span className="mono" title="분, 초, 프레임">{stamp(frames)}</span> · {count(frames)}프레임</dd></div>
          <div><dt>컷 수</dt><dd>{count(clips)}컷</dd></div>
          <div>
            <dt>별도 자막</dt>
            <dd>{languages.map(({ lang, count: n }) => cueLabel(lang) + ' ' + count(n) + '개').join(' · ') || '없음'}</dd>
          </div>
        </dl>
        <section>
          <h3>편집 범위</h3>
          <p>최종 영상 한 편을 이 회차에 등록하고 컷별로 나눠 저장합니다. 원본 테이크와 잘라낸 구간은 복원되지 않습니다.</p>
          <p>화면 효과와 입힌 자막은 그대로 남습니다. 원음과 추가 음향은 분리할 수 없습니다.</p>
          {!!languages.length && <p>별도 자막은 구간별로 편집할 수 있습니다. 자막이 겹치지 않도록 다시 입히기는 꺼져 있습니다.</p>}
        </section>
      </div>
    </div>
  )
}

export default function ReceiveEdit({ close, done }: Props) {
  const { query, rev, dirty, flags, busy, body, job, acceptRestored } = useSession()
  const { notice } = useStudio()
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<Task | null>(null)
  const [base] = useState({ query, rev })
  const [files, setFiles] = useState<string[]>([])
  const [attempt, refresh] = useState(0)
  const [selection, setSelection] = useState<Selection>({ step: 'list' })
  const { step, name } = selection
  const edit = body.timeline
  const blocked = !rev || dirty ? '작업판을 저장한 뒤 인계본을 다시 여세요.'
    : rev !== base.rev || query !== base.query ? '회차나 저장판이 바뀌었습니다. 인계본을 다시 여세요.'
    : edit?.clips.length || edit?.cues?.length || edit?.overlays?.length ? '빈 타임라인에서만 열 수 있습니다.' : ''
  const error = blocked || (selection.step === 'error' ? selection.message : '')
  const ready = !blocked && selection.step === 'ready' ? selection : undefined
  const running = step === 'inspect' || step === 'commit' || step === 'stop'
  const locked = !!busy || !!blocked || running || step === 'list'

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => {
      node.close()
      const task = active.current
      if (task && !task.stop) task.stop = requestStop()
    }
  }, [])

  useEffect(() => {
    if (blocked) return
    let live = true
    void runTimeline<string[]>(query, 'receive_list').then((list) => {
      if (!live || !dialog.current?.open) return
      if (!Array.isArray(list) || list.some((file) => typeof file !== 'string' || !file))
        throw Error('인계 파일 목록을 확인할 수 없습니다.')
      setFiles(list)
      if (list.length) run(list[0])
      else setSelection({ step: 'empty' })
    }).catch((e) => {
      if (live) setSelection({ step: 'error', message: errorText(e) || '목록을 읽지 못했습니다.' })
    })
    return () => { live = false }
  }, [query, attempt, blocked])

  useLayoutEffect(() => {
    const node = dialog.current!
    const target = running ? '[data-receive="stop"]' : files.length ? 'select' : '[data-receive="reload"]'
    const control = node.querySelector<HTMLElement>(target + ':enabled') ??
      node.querySelector<HTMLElement>('[data-receive="cancel"]:enabled')
    ;(control ?? node).focus({ preventScroll: true })
    node.querySelector('.dialog-main')?.scrollTo(0, 0)
  }, [step, files, busy, running])

  function requestStop() {
    return runTimeline(query, 'stop').then(() => '', (e) => '중단 요청 실패 · ' + errorText(e))
  }

  function cancel(dismiss: boolean) {
    const task = active.current
    if (!task) {
      if (dismiss) close()
      return
    }
    if (task.stop || !name) return
    task.dismiss = dismiss
    task.stop = requestStop()
    setSelection({ step: 'stop', name })
  }

  function run(file: string, commit = false) {
    if (!file || blocked || active.current || flags.current.dirty) return
    if (flags.current.busy) {
      setSelection({ step: 'error', name: file, message: '진행 중인 작업이 끝나면 다시 점검하세요.' })
      return
    }
    const token = commit && ready?.approved && ready.name === file ? ready.data.token : undefined
    if (commit && !token) return

    void job(commit ? '인계 영상과 소리 확인 후 저장 중' : '인계본 점검 중', async () => {
      const task: Task = {}
      active.current = task
      setSelection({ step: commit ? 'commit' : 'inspect', name: file })
      let saved: Saved | undefined
      let data: Inspection | undefined
      let message = ''
      try {
        if (commit) {
          saved = await runTimeline<Saved>(query, 'receive_edit', { name: file, rev, token, approved: true })
        } else {
          const result = await runTimeline<Inspection>(query, 'inspect_received', { name: file, rev })
          if (!task.stop) data = await checked(result)
        }
      } catch (e) {
        message = errorText(e)
      }
      // 중단 명령이 다음 작업에 도착하지 않도록 두 응답을 모두 기다린다.
      const stopError = task.stop && (await task.stop)
      active.current = null
      if (!dialog.current?.open) return
      if (saved) {
        // 저장이 중단보다 먼저 끝났다면 실제 저장판을 반영한다.
        if (!acceptRestored(rev, saved)) {
          setSelection({ step: 'error', message: '작업판이 바뀌었습니다. 회차를 다시 열어 저장된 편집을 확인하세요.' })
          return
        }
        done(saved.source)
        notice('인계 영상 ' + count(saved.timeline.clips.length) + '컷을 ' + saved.rev + '판으로 저장했습니다.' +
          (saved.backupFailed ? ' 자동 백업 경로를 확인하세요.' : ''), saved.backupFailed)
      } else if (task.stop) {
        if (task.dismiss && !stopError) close()
        else setSelection({
          step: 'error', name: file,
          message: stopError || (commit ? '가져오기를 중단했습니다.' : '점검을 중단했습니다.'),
        })
      } else if (data) {
        setSelection({ step: 'ready', name: file, data, approved: false })
      } else {
        setSelection({ step: 'error', name: file, message: message || '인계본을 확인하지 못했습니다.' })
      }
    })
  }

  function keys(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return
    if (e.key === 'Escape') {
      e.preventDefault()
      cancel(true)
    } else if (e.key === 'Tab') {
      const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,select:enabled,input:enabled'))
      const i = controls.indexOf(e.target as HTMLElement)
      e.preventDefault()
      if (!controls.length) return
      const next = i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + controls.length) % controls.length
      controls[next].focus()
    } else if (e.repeat && e.key === 'Enter') e.preventDefault()
  }

  return createPortal(
    <dialog ref={dialog} className="modal receive-edit" data-receive="dialog" aria-labelledby="receive-title"
      onKeyDown={keys} onCancel={(e) => { e.preventDefault(); cancel(true) }}>
      <div className="dialog-shell">
        <header className="dialog-head row">
          <h2 id="receive-title">인계본 열기</h2>
          <span className="grow muted">저장 {base.rev}판</span>
          <IconButton label="인계 창 닫기" disabled={step === 'stop'} onClick={() => cancel(true)}><X /></IconButton>
        </header>
        <div className="dialog-main">
          <div className="receive-picker">
            <label htmlFor="receive-file">인계 파일</label>
            <select id="receive-file" data-receive="files" value={name ?? ''} title={name}
              disabled={locked || !files.length} onChange={(e) => run(e.currentTarget.value)}>
              {!files.length && <option value="">{step === 'list' ? '목록을 읽는 중' : '선택할 파일이 없습니다'}</option>}
              {files.map((file) => <option key={file} value={file}>{file}</option>)}
            </select>
            <button className="btn" data-receive="reload" disabled={locked}
              onClick={() => {
                setFiles([])
                setSelection({ step: 'list' })
                refresh((n) => n + 1)
              }}>
              <RefreshCw size={15} aria-hidden="true" />새로고침
            </button>
          </div>
          {ready ? <Preview key={ready.name} data={ready.data} name={ready.name} /> : (
            <div className="empty receive-state">
              {error ? (
                <>
                  <p className="error" data-receive="error" role="alert">{error}</p>
                  {name && !blocked && (
                    <>
                      <p>{files.length > 1 ? '다른 파일을 선택하거나 이 파일을 다시 점검하세요.' : '파일을 확인한 뒤 다시 점검하세요.'}</p>
                      <button className="btn" disabled={locked} onClick={() => run(name)}>다시 점검</button>
                    </>
                  )}
                </>
              ) : step === 'empty' ? (
                <>
                  <FileArchive size={32} aria-hidden="true" />
                  <h3>이 회차에 받은 인계본이 없습니다.</h3>
                  <p>여름스튜디오에서 만든 .otioz 파일을 현재 회차의 <strong>03_테이크</strong> 폴더 바로 아래에 넣고 새로고침하세요.</p>
                </>
              ) : (
                <>
                  <Busy>{step === 'list' ? '03_테이크에서 인계본 찾는 중' : step === 'stop' ? '작업을 멈추고 있습니다.'
                    : step === 'commit' ? '영상과 소리를 끝까지 확인하고 저장하는 중' : '컷과 자막을 점검하고 미리보기를 여는 중'}</Busy>
                  {name && <p>{name}</p>}
                </>
              )}
            </div>
          )}
        </div>
        <footer className="dialog-footer row">
          {ready ? (
            <label className="check grow">
              <input type="checkbox" data-receive="approve" disabled={locked} checked={ready.approved}
                onChange={(e) => setSelection({ ...ready, approved: e.currentTarget.checked })} />
              영상 전체 사용 구간(0~{count(ready.data.frames - 1)}번 프레임)을 확인했습니다.
            </label>
          ) : <span className="grow muted">받은 인계 파일은 그대로 유지됩니다.</span>}
          <button className="btn large" data-receive="cancel" disabled={step === 'stop'} onClick={() => cancel(true)}>
            {running ? '중단 후 닫기' : '취소'}
          </button>
          {running ? (
            <button className="btn large" data-receive="stop" disabled={step === 'stop'} onClick={() => cancel(false)}>
              <Square size={14} aria-hidden="true" />{step === 'stop' ? '중단 중' : '중단'}
            </button>
          ) : (
            <button className="btn large primary" data-receive="commit" disabled={locked || !ready?.approved}
              onClick={() => ready && run(ready.name, true)}>편집 시작</button>
          )}
        </footer>
      </div>
    </dialog>,
    document.body
  )
}
