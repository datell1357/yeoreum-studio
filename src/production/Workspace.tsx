import { useEffect, lazy, Suspense } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Clapperboard,
  CalendarDays,
  Copy,
  FolderOpen,
  Layers3,
  PanelRightOpen,
  Plus,
  Redo2,
  Save,
  Undo2,
  X,
} from 'lucide-react'
import { Busy, Empty, IconButton, Modal } from '../ui'
import { titleOf } from '../model'
import { useStudio } from '../workbench'
import { useSession, type Phase } from './session'
import { addScene, listScenes, secs, total } from './production'
import { Sheets, SheetPanel, useSheetDrop } from './Sheets'
import { DirectPanel } from './DirectPanel'
import { PromptWorkspace, PromptPanel } from './Prompts'
import { RevisionReview } from './ReviewActions'
import { Tools } from './Tools'
import './workspace.css'

const DirectionOrders = lazy(() => import('./DirectionOrders'))
const Assembly = lazy(() => import('./Assembly'))
const Review = lazy(() => import('./Review'))
const Direct = lazy(() => import('./Direct'))
const titles = ['', '기획', '시트와 공간', '연출안', '프롬프트와 캔버스', '프레임 검수', '타임라인']
function SceneMenu() {
  const { body, row, edit, choose, setModal } = useSession()
  const close = () => setModal(null)
  function add(block: boolean, copy: boolean) {
    edit((_, p) => addScene(p, block, copy))
    close()
  }
  return (
    <Modal title="블록과 씬" close={close}>
      <div className="dialog-main scene-list">
        <label>
          블록 이름
          <input
            value={row.block.title}
            maxLength={72}
            onChange={(e) =>
              edit((_, p) => {
                p.blocks.find((b) => b.id === row.block.id)!.title = e.target.value
              }, 'block')
            }
          />
        </label>
        <label>
          씬 이름
          <input
            value={row.shot.title}
            maxLength={72}
            onChange={(e) =>
              edit((s) => {
                s.title = e.target.value
              }, 'title')
            }
          />
        </label>
        <div>
          {listScenes(body).map(({ block, shot, code }) => (
            <button
              aria-pressed={shot.id === body.current}
              key={shot.id}
              onClick={() => {
                choose(shot.id)
                close()
              }}
            >
              <span className="mono">{code}</span>
              <b className="truncate">
                {block.title} / {shot.title}
              </b>
              <span>
                {shot.cuts.length}컷 · {secs(total(shot.cuts))}초
              </span>
              {shot.id === body.current && <Check size={15} />}
            </button>
          ))}
        </div>
        <div className="row">
          <button className="btn" onClick={() => add(true, false)}>
            <Layers3 />
            블록 추가
          </button>
          <button className="btn" onClick={() => add(false, true)}>
            <Copy />씬 복제
          </button>
          <button className="btn primary" onClick={() => add(false, false)}>
            <Plus />씬 추가
          </button>
        </div>
      </div>
    </Modal>
  )
}
function ProductionBar() {
  const { dockOpen, active, modal } = useStudio()
  const {
    phase,
    backupFailed,
    move,
    row,
    setModal,
    rev,
    dirty,
    save,
    historyMove,
    undo,
    redo,
    busy,
    showPanel,
    tab,
    setTab,
    versions,
  } = useSession()
  return (
    <header className="production-bar">
      {phase === 6 && active ? (
        <button
          className="scene-picker"
          title="작품 일정과 백업"
          disabled={!!busy}
          onClick={() => modal({ kind: 'schedule' })}
        >
          <CalendarDays size={16} />
          <span className="truncate">{titleOf(active)}</span>
          <ChevronDown size={14} />
        </button>
      ) : (
        <button
          className="scene-picker"
          title="블록과 씬"
          aria-label="블록과 씬"
          disabled={!!busy}
          onClick={() => setModal('scenes')}
        >
          <Clapperboard size={16} />
          <strong className="mono">{row.code}</strong>
          <span className="truncate">{row.shot.title}</span>
          <ChevronDown size={14} />
        </button>
      )}
      {phase === 4 && (
        <div className="p-tabs">
          {(['블록', '캔버스', '버전'] as const).map((k) => (
            <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
              {k}
              {k === '버전' && !!versions.length && <small>{versions.length}</small>}
            </button>
          ))}
        </div>
      )}
      <div className="p-end" />
      <Suspense fallback={null}><DirectionOrders /></Suspense>
      {phase === 3 && (
        <button className="btn" id="block-movie" disabled={!!busy} onClick={() => setModal('script')}>
          블록 시안
        </button>
      )}
      {backupFailed && (
        <button
          className="p-warn"
          onClick={() => modal({ kind: 'schedule', backup: true })}
          disabled={!!busy}
        >
          백업 확인
        </button>
      )}
      {busy ? (
        <Busy>{busy}</Busy>
      ) : (
        <>
          <IconButton label="실행 취소 ⌘Z" disabled={!undo} onClick={() => historyMove()}>
            <Undo2 />
          </IconButton>
          <IconButton label="다시 실행 ⇧⌘Z" disabled={!redo} onClick={() => historyMove(true)}>
            <Redo2 />
          </IconButton>
          <button
            className="btn save-production"
            aria-label="작업 저장"
            title="제작 상태 저장 ⌘S"
            disabled={!dirty && !!rev}
            onClick={save}
          >
            {!dirty && rev ? <Check /> : <Save />}
            {!dirty && rev ? '저장됨' : '저장'}
            {dirty && <i />}
          </button>
          {phase < 6 && (
            <button className="btn forward-production" onClick={() => move((phase + 1) as Phase)}>
              {phase === 2 ? '연출안' : phase === 3 ? '캔버스' : phase === 4 ? '검수' : '타임라인'}
              <ArrowRight size={15} />
            </button>
          )}
          {!dockOpen && (
            <IconButton label="속성 패널 열기" onClick={showPanel}>
              <PanelRightOpen />
            </IconButton>
          )}
        </>
      )}
    </header>
  )
}
export function ProductionMain() {
  const { ready, error, phase, retry, modal, setModal, busy, row } = useSession()
  const drop = useSheetDrop()
  const { active } = useStudio()
  useEffect(() => {
    document.getElementById('main')?.scrollTo(0, 0)
  }, [phase])
  if (!active || error)
    return (
      <Empty title="제작 데이터를 열 수 없습니다" icon={<FolderOpen />}>
        <p>{error || '기획에서 작품을 선택하세요.'}</p>
        <button className="btn" onClick={retry}>
          다시 열기
        </button>
      </Empty>
    )
  if (!ready)
    return (
      <div className="empty">
        <Busy>시트와 연출안 불러오는 중</Busy>
      </div>
    )
  return (
    <div className={'production phase-' + phase} data-scene={row.code} {...(phase === 6 ? {} : drop)}>
      <ProductionBar />
      <Suspense
        fallback={
          <div className="empty">
            <Busy>촬영실을 준비하는 중</Busy>
          </div>
        }
      >
        {phase === 2 ? (
          <Sheets />
        ) : phase === 3 ? (
          <Direct />
        ) : phase === 5 ? (
          <>
            <Review key={row.shot.id} />
            <RevisionReview />
          </>
        ) : phase === 6 ? (
          <Assembly key={active.id} />
        ) : (
          <PromptWorkspace />
        )}
      </Suspense>
      {modal === 'scenes' && <SceneMenu />}
      {modal === 'tools' && (
        <Modal title="제작 도구" close={() => setModal(null)} lock={!!busy}>
          <div className="dialog-main production-panel">
            <Tools />
          </div>
        </Modal>
      )}
    </div>
  )
}
export function ProductionDock({ drawer, close }: { drawer: boolean; close: () => void }) {
  const { ready, phase, panel, setReviewDock } = useSession()
  return (
    <aside
      className={'inspector production-panel' + (drawer ? ' drawer' : '')}
      aria-label={titles[phase] + ' 속성'}
    >
      <header className="inspector-head row">
        <h2>
          {phase === 3
            ? '연출 패널'
            : phase === 4
              ? '제작 설정'
              : phase === 5
                ? '테이크 검수'
                : phase === 6
                  ? '편집 설정'
                  : '시트 설정'}
        </h2>
        {phase === 3 && <span className="p-sub">{panel}</span>}
        <IconButton label="속성 패널 닫기" onClick={close}>
          <X />
        </IconButton>
      </header>
      {ready &&
        (phase === 2 ? (
          <SheetPanel />
        ) : phase === 3 ? (
          <DirectPanel />
        ) : phase >= 5 ? (
          <div ref={setReviewDock} className={phase === 5 ? 'review-dock' : 'assembly-dock'} />
        ) : (
          <PromptPanel />
        ))}
    </aside>
  )
}
