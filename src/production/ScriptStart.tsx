import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Film, FolderOpen, Play, Undo2 } from 'lucide-react'
import { Busy, Modal } from '../ui'
import { errorText, STATUS } from '../model'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { pad, poses, secs, total } from './production'
import type { Aspect } from './scene-types'
import { fromScript, insertScript, parseScript, sampleScript } from './script-plan'
import './script-start.css'

type Reel = {
  file: string
  digest: string
  block: string
  frames: number
  rev: number
  cues: { scene: string; start: number; end: number; text: string }[]
}

function bytes(value: string) {
  return Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0)).buffer
}

export default function ScriptStart() {
  const { doc, active } = useStudio()
  const s = useSession()
  const { body, ready, row, job, query, saveNow, busy, rev, dirty } = s
  const [text, input] = useState(() =>
    doc?.file.rel !== STATUS && doc?.project === active?.id ? doc?.body ?? '' : ''
  )
  const [seconds, length] = useState(3)
  const [aspect, ratio] = useState<Aspect>('16:9')
  const [view, show] = useState<'input' | 'block' | 'watch'>(s.phase === 3 ? 'block' : 'input')
  const [edited, added] = useState('')
  const [last, remember] = useState<Reel | null>(null)
  const [problem, warn] = useState('')
  const [done, progress] = useState(0)
  const [movie, play] = useState('')
  const [frame, seek] = useState(0)
  const [paused, pause] = useState(true)
  const [still, freeze] = useState<{ frame: number; src: string } | null>(null)
  const stop = useRef(false)
  const host = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const plan = useMemo(() => parseScript(text, seconds), [text, seconds])
  const shots = row.block.scenes
  const count = shots.reduce((n, scene) => n + total(scene.cuts), 0)
  const mixed = shots.some((scene) => scene.aspect !== row.shot.aspect)
  const valid = !mixed && count <= 1440 && shots.length <= 24
  const pending = !!edited && row.block.id === edited && dirty
  useEffect(() => {
    let live = true
    if (ready) query<Reel | null>({ op: 'latest_rough' })
      .then((value) => { if (live) remember(value) })
      .catch((e) => { if (live) warn(errorText(e)) })
    return () => { live = false }
  }, [ready, query])
  useEffect(() => () => { if (movie) URL.revokeObjectURL(movie) }, [movie])
  useEffect(() => {
    if (!last || !paused || !movie || view !== 'watch') return
    let live = true
    const timer = window.setTimeout(() => {
      query<string>({ op: 'play_rough', digest: last.digest, frame })
        .then((src) => { if (live) freeze({ frame, src }) })
        .catch(() => { if (live) freeze(null) })
    }, 80)
    return () => { live = false; window.clearTimeout(timer) }
  }, [last, paused, movie, frame, view, query])
  useEffect(() => () => { stop.current = true }, [])

  function close() {
    if (busy) return
    if (pending) s.move(3)
    else s.setModal(null)
  }
  function apply() {
    if (!ready || dirty || busy || plan.error || s.latest.current !== body) return
    try {
      const block = fromScript(plan.beats, aspect, active?.genre ?? '')
      s.edit((_, next) => insertScript(next, block, !rev))
      added(block.id)
      show('block')
      warn('')
    } catch (e) { warn(errorText(e)) }
  }
  async function watch(value: Reel) {
    const data = await query<string>({ op: 'play_rough', digest: value.digest })
    play(URL.createObjectURL(new Blob([bytes(data)], { type: 'video/mp4' })))
    pause(true)
    freeze(null)
    seek(0)
    show('watch')
  }
  function jump(index: number) {
    if (video.current) {
      video.current.currentTime = index / 24
      seek(index)
    }
  }
  function openLast() {
    if (!last) return
    warn('')
    void job('영상을 확인하는 중', async () => {
      try { await watch(last) } catch (e) { warn(errorText(e)) }
    })
  }
  function render() {
    if (!valid || !host.current || s.latest.current !== body) return
    const target = host.current
    warn('')
    stop.current = false
    progress(0)
    void job('시안 출력 중', async () => {
      let token = ''
      let stage: import('./stage3d').Stage3D | undefined
      let error = ''
      try {
        const { Stage3D } = await import('./stage3d')
        stage = new Stage3D(target, async (hash) => bytes(await query<string>({ op: 'model', hash })),
          () => {}, (why) => { error = why })
        await stage.prepare(shots.flatMap((shot) => shot.cuts))
        if (stop.current || error) throw Error(error || '출력을 취소했습니다.')
        const saved = await saveNow()
        const start = await query<{ job: string; frames: number }>({ op: 'begin_rough', rev: saved })
        token = start.job
        if (start.frames !== count) throw Error('씬 길이가 달라졌습니다. 다시 열어 주세요.')
        let index = 0
        for (const scene of shots) {
          for (const cut of scene.cuts) {
            for (let f = 0; f < cut.frames; f++) {
              if (stop.current || error) throw Error(error || '출력을 취소했습니다. 저장한 씬은 유지됩니다.')
              const color = stage.capture(cut, f, scene.aspect, false)
              await query({ op: 'frame', job: token, index, color, depth: null })
              progress(++index)
            }
          }
        }
        if (stop.current) throw Error('출력을 취소했습니다. 저장한 씬은 유지됩니다.')
        const result = await query<Reel>({ op: 'finish', job: token })
        token = ''
        remember(result)
        await watch(result)
      } catch (e) {
        if (token) await query({ op: 'cancel', job: token }).catch(() => {})
        warn(errorText(e))
      } finally { stage?.dispose() }
    })
  }
  return (
    <Modal wide title={view === 'input' ? '대본으로 시작' : view === 'watch' ? '영상 시안' : '블록 시안'} close={close} lock={!!busy}>
      <div className="dialog-main script-start" data-view={view}>
        {!ready ? s.error ? (
          <div role="alert">{s.error} <button className="btn" onClick={s.retry}>다시 열기</button></div>
        ) : <Busy>작품을 여는 중</Busy> : view === 'input' ? (
          <>
            <div className="row">
              <label htmlFor="script-text">한 줄이 한 장면입니다</label>
              <button className="btn" onClick={() => input(sampleScript)} disabled={!!text.trim()}>예시 넣기</button>
            </div>
            <textarea id="script-text" value={text} onChange={(e) => input(e.target.value)}
              placeholder="대본을 붙여 넣으세요. 줄 앞에 [2초]처럼 길이를 적을 수 있습니다." />
            <div className="row script-choices">
              <label>화면비
                <select value={aspect} onChange={(e) => ratio(e.target.value as Aspect)}>
                  <option>16:9</option><option>9:16</option><option>1:1</option>
                </select>
              </label>
              <label>기본 길이
                <select value={seconds} onChange={(e) => length(Number(e.target.value))}>
                  {[1,2,3,4,5,6,8,10,12].map((n) => <option value={n} key={n}>{n}초</option>)}
                </select>
              </label>
              <span aria-live="polite">{plan.beats.length}장면 · {secs(plan.frames)}초</span>
            </div>
            {plan.error ? <p role="status">{plan.error}</p> :
              <ol className="script-beats">{plan.beats.map((b,i) => (
                <li key={i}><span>{pad(i+1)}</span><span>{b.text}</span><span>{poses[b.pose]}</span><span>{secs(b.frames)}초</span></li>
              ))}</ol>}
            <p>동작 단어로 기본 자세를 잡습니다. 최대 24장면, 총 60초까지 무음 3D 시안과 대본 자막을 만듭니다.</p>
            {dirty && <p role="alert">먼저 연출안에서 진행 중인 작업을 저장하세요.</p>}
          </>
        ) : view === 'block' ? (
          <>
            <div className="row"><strong className="truncate">{row.block.title}</strong><span>{row.shot.aspect} · {secs(count)}초 · 24fps</span></div>
            <ol className="script-beats">{shots.map((shot,i) => (
              <li key={shot.id}><span>{pad(i+1)}</span><span>{shot.scriptLine || shot.title}</span><span>{shot.cuts.length}컷</span><span>{secs(total(shot.cuts))}초</span></li>
            ))}</ol>
            {!valid && <p role="alert">같은 화면비의 24장면, 총 60초 이내로 맞춰 주세요.</p>}
            <p>{dirty ? '현재 연출안을 저장한 뒤 ' : ''}03_테이크에 이 블록의 MP4와 SRT를 새로 만듭니다. 기존 테이크와 편집판은 유지됩니다.</p>
            <div className="script-stage" ref={host} hidden={!busy} />
            {busy && <div className="row" role="status"><Busy>{done === count ? '영상 확인 중' : busy}</Busy>
              <progress max={count} value={done}/><span>{done} / {count}</span></div>}
          </>
        ) : last && (
          <>
            <div className="rough-player">
              <video playsInline preload="auto" ref={video} src={movie}
                onClick={() => video.current?.pause()}
                onPlay={() => pause(false)} onPause={() => pause(true)}
                onTimeUpdate={(e) => seek(Math.min(last.frames - 1, Math.floor(e.currentTarget.currentTime * 24)))}
                onError={() => warn('시안 재생에 실패했습니다. 저장한 파일을 확인하세요.')} />
              {paused && still?.frame === frame && (
                <button className="rough-play" aria-label="시안 재생"
                  onClick={() => void video.current?.play().catch(() => warn('재생을 시작할 수 없습니다.'))}>
                  <img src={still.src} alt={frame + '번 프레임'} />
                  <Play size={44} />
                </button>
              )}
            </div>
            <div className="row rough-seek">
              <button className="btn" onClick={() => {
                const v = video.current
                if (v?.paused) void v.play().catch(() => warn('재생을 시작할 수 없습니다.'))
                else v?.pause()
              }}>{paused ? '재생' : '일시정지'}</button>
              <input type="range" aria-label="시안 프레임" min={0} max={last.frames - 1} value={frame}
                onChange={(e) => jump(Number(e.target.value))} />
              <span>{frame + 1} / {last.frames}f</span>
            </div>
            <div className="row"><span>무음 시안 · {last.cues.length}장면 · {secs(last.frames)}초</span>
              <button className="btn" onClick={() => s.reveal(last.file)}><FolderOpen/>파일 보기</button>
            </div>
            <ol className="script-cues">{last.cues.map((cue,i) => (
              <li key={cue.scene}><button aria-current={cue.start <= frame && frame < cue.end ? 'true' : undefined}
                onClick={() => jump(cue.start)}>
                <span>{pad(i+1)}</span><span>{cue.text}</span><span>{secs(cue.start)}초</span></button></li>
            ))}</ol>
          </>
        )}
        {problem && <p role="alert">{problem}</p>}
      </div>
      {ready && <footer className="row dialog-footer script-footer">
        {busy ? <button className="btn" disabled={done === count || view !== 'block'} onClick={() => { stop.current = true }}>출력 취소</button> :
          view === 'input' ? <>
            {last && <button className="btn" onClick={openLast}><Play/>최근 시안</button>}
            <button className="btn primary" id="script-apply" disabled={!!plan.error || dirty} onClick={apply}>
              {rev ? '새 블록으로 추가' : '장면 나누기'}<ArrowRight/>
            </button>
          </> : view === 'block' ? <>
            {pending && <button className="btn" onClick={() => { s.historyMove(); added(''); show('input'); warn('') }}><Undo2/>다시 나누기</button>}
            <button className="btn" onClick={() => s.move(3)}>연출안에서 수정</button>
            <button className="btn primary" id="script-render" disabled={!valid} onClick={render}><Film/>{dirty ? '저장하고 영상 만들기' : '영상 만들기'}</button>
          </> : <>
            <button className="btn" onClick={close}>닫기</button>
            <button className="btn primary" onClick={() => s.move(3)}>연출안 열기<ArrowRight/></button>
          </>}
      </footer>}
    </Modal>
  )
}
