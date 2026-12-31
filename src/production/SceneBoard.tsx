import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCircle2,
  Clapperboard,
  FileText,
  Film,
  Focus,
  Image,
  Maximize,
  Minus,
  MonitorPlay,
  Plus,
  UserRound,
  Video,
} from 'lucide-react'
import { useSession } from './session'
import { RenderedStill } from './Tracks'
import { spans } from './timeline'
import { BoardTakes } from './BoardTakes'
import { useStudio } from '../workbench'
import { checkBoard, columns, type Tile } from './board'
import {
  listScenes,
  isWeb,
  pad,
  rawOf,
  roles,
  secs,
  stageKey,
  stamp,
  targets,
  total,
  type Shot,
  type Version,
} from './production'
import { SheetImage } from './Sheets'
import { IconButton, Thumb } from '../ui'
import { Still } from './DirectPanel'
import './board.css'

const icons = [UserRound, Image, FileText, Video, Clapperboard, Film]
function Node({ tile, shot, versions }: { tile: Tile; shot: Shot; versions: Version[] }) {
  const {
    choose,
    move,
    delivery,
    body,
    setTab,
    setSheet,
    setDock,
    showPanel,
    outputs,
    openLibrary,
    setSheetTab,
  } = useSession()
  const { active, send, state } = useStudio()
  const asset = shot.refs.find((x) => x.id === tile.ref)
  const latest = versions[0]
  const output = outputs.find((o) => o.scene === shot.id)
  const length = total(shot.cuts),
    step = tile.step
  const takes = versions.flatMap((v) => v.results)
  const Icon = icons[step - 1]
  const assembled = step>=5&&body.timeline?spans(body.timeline.clips).entries.filter(e=>takes.some(t=>t.id===e.clip.take)):[]
  const first=assembled[0]
  const at=first ? first.start+Math.floor(first.length/3) : 0
  const preview=first&&delivery.preview
  const final=first&&delivery.final
  const movie=body.timeline ? final?.file : active?.final_video
  function open() {
    choose(shot.id)
    if (step < 3) {
      setSheet(asset?.id ?? '')
      openLibrary(!asset)
      setSheetTab('원본')
      move(2)
    } else if (step === 3) setTab('블록')
    else if (step === 4) {
      setDock('제작 도구')
      showPanel()
    } else if (step === 5 && preview) {
      move(6)
    } else if (step === 5 && takes.length) {
      move(5)
    } else if (step === 5) {
      setDock('씬 정보')
      showPanel()
    } else move(6)
  }
  return (
    <button
      className={'board-node bn-' + step}
      data-node={tile.id}
      data-step={step}
      title={asset?.name ?? columns[step - 1]}
      onClick={open}
      style={{ width: tile.width, height: tile.height, left: tile.x, top: tile.y }}
    >
      <span className="node-head">
        <Icon size={15} />
        <span>{pad(step)}</span>
        {columns[step - 1]}
      </span>
      {step <= 2 ? (
        asset ? (
          <>
            <div className="node-image">
              <SheetImage item={asset} />
            </div>
            <span className="node-info truncate">
              {asset.approved && <CheckCircle2 size={12} />}
              {roles[asset.role]} · {asset.name}
            </span>
          </>
        ) : (
          <span className="node-ghost">
            <Plus size={19} />
            연결하기
          </span>
        )
      ) : null}
      {step === 3 && (
        <>
          <div className="node-body">
            <div className="node-title">
              <b>{latest ? 'v' + pad(latest.number) : '초안'}</b>
              <span>
                {shot.cuts.length}컷 · {shot.refs.length}개 참조
              </span>
            </div>
            <p className="node-preview">
              {rawOf(shot)
                .replace(/\[[^\]]+\]\s*/g, '')
                .trim() || '원문 작성'}
            </p>
          </div>
          <span className="node-time mono">00:00:00 ~ {stamp(length)}</span>
        </>
      )}
      {step === 4 && (
        <div className="node-body">
          <b className="node-model truncate">{shot.model}</b>
          <span>
            {targets[shot.platform]} ·{' '}
            {isWeb(shot)
              ? '웹'
              : shot.platform === 'local'
                ? '로컬'
                : shot.platform === 'dreamina'
                  ? 'CLI'
                  : 'MCP'}
          </span>
          <span>
            {shot.aspect} · {shot.branch?.kind === 'upscale_promote' ? '승격 초안' : '480p 초안'}
          </span>
          <span>{shot.cuts.some((c) => c.sound || c.dialogue) ? '소리 지시 있음' : '무음'}</span>
          <div className="p-end" />
          <strong className="node-count">
            테이크 {takes.length}
            {takes.some((t) => t.locked) ? ' · 확정 잠금' : ''}
          </strong>
        </div>
      )}
      {step === 5 && (
        <>
          {preview && active ? (
            <div className="node-still">
              <RenderedStill key={preview.hash+at} name="preview" board hash={preview.hash} index={at} />
            </div>
          ) : output ? (
            <div className="node-still">
              <Still file={output.still} alt="프리비즈 출력" />
            </div>
          ) : (
            <div className="node-place">
              <Focus />
              프리비즈 대기
            </div>
          )}
          <div className="node-details">
            <b>
              {preview
                ? '가편집 · ' + assembled.length + '컷'
                : output
                  ? (output.basis === stageKey(shot) ? '프리비즈 · ' : '이전 출력 · ') +
                    secs(output.frames) +
                    '초'
                  : '예상 길이 ' + secs(length) + '초'}
            </b>
            <span className="truncate">
              {takes.length ? '검수 열기 · ' + takes.length + '개' : shot.notes || '편집 메모 추가'}
            </span>
          </div>
        </>
      )}
      {step === 6 && (
        <>
          {active && movie ? (
            <div className="node-still" title={movie}>
              {final?<RenderedStill key={final.hash+at} name="final" board hash={final.hash} index={at} />:<Thumb
                source="work"
                send={send}
                profile={state.profile.id}
                project={active.id}
                rel={movie}
                stamp={delivery.final?.time ?? active.final_mtime}
                alt="회차 최종 영상"
              />}
            </div>
          ) : (
            <div className="node-place">
              <MonitorPlay size={24} />
              완성본 대기
            </div>
          )}
          <div className="node-details">
            <b className="truncate">{active?.title}</b>
            <span>
              {delivery.final
                ? '최종 ' + secs(delivery.final.frames) + '초 · '
                : movie
                  ? '회차 영상 ' + active!.final_count + '개 · '
                  : ''}
              {latest ? '원문 v' + pad(latest.number) : '발행 전'}
            </span>
          </div>
        </>
      )}
    </button>
  )
}
export function Board() {
  const { body, board, allVersions, row } = useSession()
  const container = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(0),
    [fit, setFit] = useState(1)
  const rows = useMemo(() => listScenes(body), [body])
  const result = useMemo(() => checkBoard(board), [board])
  const lookup = useMemo(() => new Map(board.nodes.map((n) => [n.id, n])), [board])
  const rowVersions = useMemo(
    () => rows.map(({ shot }) => allVersions.filter((v) => v.scene === shot.id)),
    [rows, allVersions]
  )
  const scale = zoom || fit
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = container.current!
    function resize() {
      const width = (el.clientWidth - 48) / board.width
      const height = (el.clientHeight - 36) / board.height
      setFit(Math.max(0.004, Math.min(width, height, 1)))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [board])
  function adjust(factor: number) {
    const el = container.current!
    const z = Math.max(Math.min(fit, 0.2), Math.min(2.5, scale * factor))
    setZoom(z)
    const { scrollLeft, scrollTop, clientWidth, clientHeight } = el
    requestAnimationFrame(() => {
      el.scrollLeft = ((scrollLeft + clientWidth * 0.5) * z) / scale - clientWidth * 0.5
      el.scrollTop = ((scrollTop + clientHeight * 0.5) * z) / scale - clientHeight * 0.5
    })
  }
  return (
    <div className="board-shell">
      <header className="board-header">
        <div className={result.valid ? 'board-status' : 'p-warn'}>
          <CheckCircle2 size={16} />
          {result.valid ? '정렬 확인' : '배치 확인 필요'}
        </div>
        <span className="p-sub board-count">
          겹침 {result.overlap} · 역방향 {result.reverse} · 고립 {result.orphan}
        </span>
        <span className="p-end" />
        <BoardTakes />
        <button
          className="btn"
          title="현재 씬에 맞추기"
          onClick={() => {
            const el = container.current!
            const nodes = board.nodes.filter((n) => n.scene === row.shot.id)
            const y = Math.min(...nodes.map((n) => n.y)) - 48
            const h = Math.max(...nodes.map((n) => n.y + n.height)) - y + 16
            const next = Math.min((el.clientWidth - 48) / board.width, (el.clientHeight - 36) / h, 1)
            setZoom(next)
            requestAnimationFrame(() => el.scrollTo(0, y * next))
          }}
        >
          현재 씬
        </button>
        <IconButton label="캔버스 축소" onClick={() => adjust(0.8)}>
          <Minus />
        </IconButton>
        <button className="zoom-label mono" onClick={() => setZoom(1)}>
          {Math.round(scale * 100)}%
        </button>
        <IconButton label="캔버스 확대" onClick={() => adjust(1.25)}>
          <Plus />
        </IconButton>
        <IconButton
          label="캔버스 맞춤"
          onClick={() => {
            setZoom(0)
            container.current?.scrollTo(0, 0)
          }}
        >
          <Maximize />
        </IconButton>
      </header>
      <div
        ref={container}
        className="board-scroll"
        aria-label="5열 6단계 캔버스"
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as Element).closest('button')) return
          const el = e.currentTarget
          drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
          el.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          e.currentTarget.scrollTo(d.left + d.x - e.clientX, d.top + d.y - e.clientY)
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        <div className="board-frame" style={{ width: board.width * scale, height: board.height * scale }}>
          <div
            className="board-plane"
            style={{ transform: 'scale(' + scale + ')', width: board.width, height: board.height }}
          >
            {rows.map(({ block, code, shot }, i) => (
              <div
                key={shot.id}
                className={'board-label' + (shot.id === body.current ? ' active' : '')}
                style={{ top: (board.nodes.find((n) => n.row === i)?.y ?? 0) - 40 }}
              >
                <strong>{code}</strong>
                <span>
                  {block.title} / {shot.title}
                </span>
              </div>
            ))}
            {board.edges.map(([from, to]) => {
              const a = lookup.get(from)!,
                b = lookup.get(to)!
              const y1 = a.y + a.height / 2,
                y2 = b.y + b.height / 2
              return (
                <div
                  className="board-link"
                  data-from={from}
                  data-to={to}
                  key={from}
                  style={{ left: a.x + a.width, top: y1, width: b.x - a.x - a.width }}
                >
                  <i />
                  <i style={{ top: Math.min(0, y2 - y1), height: Math.abs(y2 - y1) }} />
                  <i style={{ top: y2 - y1 }} />
                </div>
              )
            })}
            {board.nodes.map((n) => (
              <Node key={n.id} tile={n} shot={rows[n.row].shot} versions={rowVersions[n.row]} />
            ))}
          </div>
        </div>
      </div>
      <footer className="board-footer">
        <span>
          블록 {body.blocks.length} · 씬 {rows.length}
        </span>
        <span>
          노드 {board.nodes.length} · 연결 {board.edges.length}
        </span>
      </footer>
    </div>
  )
}
