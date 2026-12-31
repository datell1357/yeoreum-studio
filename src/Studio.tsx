import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Hand,
  Zap,
  ShieldAlert,
  MessageCircle,
  PanelLeft,
  PanelRight,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react'
import { client } from './bridge'
import {
  STATUS,
  chosenUpdate,
  errorText,
  isDirty,
  layout,
  mergeUpdate,
  newDoc,
  titleOf,
  type Budget,
  type Editing,
  type Exception,
  type FileDoc,
  type Project,
  type Reference,
  type Report,
  type SidebarTab,
  type Studio as Snapshot,
  type WikiTitle,
} from './model'
import { Workbench, type Dialog } from './workbench'
import { Busy, IconButton } from './ui'
import Chat from './Chat'
import Dialogs from './Dialogs'
import Editor from './Editor'
import Inspector from './Inspector'
import Library from './Library'
import Sidebar from './Sidebar'
import UpdateButton from './UpdateButton'
import './studio.css'
import { ProductionContext, useProductionState, type Phase } from './production/session'
import { ProductionMain, ProductionDock } from './production/Workspace'

const ScriptStart = lazy(() => import('./production/ScriptStart'))
const steps = ['기획', '시트', '연출안', '캔버스', '검수', '타임라인']
type Change = {
  id: string
  error: string | null
  changes: { rescan: boolean; rules: boolean; assets: boolean; wiki: string[]; works: string[] }
}
type Toast = { text: string; bad: boolean }
function Topbar({
  name,
  toggleLeft,
  toggleInfo,
  chat,
  openChat,
  pick,
  budget,
  phase,
  navigate,
  settings,
  rules,
  problem,
  info,
}: {
  name: string
  toggleLeft: () => void
  toggleInfo: () => void
  chat: boolean
  openChat: () => void
  pick: () => void
  budget: { value: Budget | null; open: () => void }
  phase: Phase
  navigate: (next: Phase) => void
  settings: () => void
  rules: () => void
  problem: boolean
  info: boolean
}) {
  return (
    <header className="topbar" id="topbar">
      <div className="row top-brand">
        <IconButton label="왼쪽 패널 전환 ⌘[" onClick={toggleLeft}>
          <PanelLeft />
        </IconButton>
        <button id="profile" title="작업 공간과 작품" onClick={pick}>
          <img src="/studio.png" alt="" width="32" height="32" />
          <span className="truncate">{name}</span>
          <ChevronDown size={14} />
        </button>
      </div>
      <nav className="steps" aria-label="제작 단계">
        {steps.map((name, i) => (
          <div className="step" key={name}>
            {!!i && <ChevronRight size={12} />}
            <button
              aria-current={i + 1 === phase ? 'step' : undefined}
              onClick={() => navigate((i + 1) as Phase)}
              title={name + ' ⌘' + (i + 1)}
            >
              <span className="mono">0{i + 1}</span>
              <span>{name}</span>
            </button>
          </div>
        ))}
      </nav>
      <div className="row top-actions">
        <button
          className="mode"
          data-mode={budget.value?.mode ?? 'manual'}
          onClick={budget.open}
          title={budget.value?.stopped || '실행 모드와 작품 예산'}
        >
          {budget.value?.mode === 'unattended' ? (
            <ShieldAlert size={15} />
          ) : budget.value?.mode === 'auto' ? (
            <Zap size={15} />
          ) : (
            <Hand size={15} />
          )}
          {budget.value?.stopped
            ? '중단'
            : budget.value?.mode === 'auto'
              ? '자동'
              : budget.value?.mode === 'unattended'
                ? '무승인'
                : '수동'}
          {budget.value?.remaining != null && <span className="truncate">{budget.value.remaining}</span>}
        </button>
        <IconButton
          label={problem ? '위키와 규칙 확인 필요' : '위키와 규칙 확인'}
          className={'gate-light' + (problem ? ' problem' : '')}
          onClick={rules}
        >
          <ShieldCheck />
          <i />
        </IconButton>
        <IconButton
          label={phase === 1 ? '기획 채팅 ⌘J' : '제작 채팅 ⌘J'}
          aria-pressed={chat}
          onClick={openChat}
        >
          <MessageCircle />
        </IconButton>
        <IconButton label="설정 ⌘," onClick={settings}>
          <Settings />
        </IconButton>
        <UpdateButton />
        <IconButton label="작품 정보 전환 ⌘]" aria-pressed={info} onClick={toggleInfo}>
          <PanelRight />
        </IconButton>
      </div>
    </header>
  )
}

export default function Studio({
  initial,
  activate,
}: {
  initial: Snapshot
  activate: (s: Snapshot) => void
}) {
  const [state, update] = useState(initial)
  const send = useMemo(() => client(initial.profile.id), [initial.profile.id])
  const measured = useRef(innerWidth)
  const [width, setWidth] = useState(innerWidth),
    [left, setLeft] = useState(true),
    [right, setRight] = useState(innerWidth >= 1440),
    [sheet, setSheet] = useState(false)
  const [tab, setTab] = useState<SidebarTab>('위키'),
    [assetScope, setAssetScope] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(null),
    [toast, setToast] = useState<Toast | null>(null)
  const [chat, setChat] = useState(false),
    [ref, setRef] = useState<Reference | null>(null),
    [dictate, setDictate] = useState(0)
  const [doc, setDoc] = useState<Editing | null>(null),
    [line, setLine] = useState<number>(),
    [loading, setLoading] = useState(false)
  const [report, setReport] = useState<Report | null>(null),
    [checking, setChecking] = useState(false),
    [saving, setSaving] = useState(false)
  const [titles, setTitles] = useState<WikiTitle[]>([]),
    [budget, setBudget] = useState<Budget | null>(null)
  const [activeId, setActive] = useState(initial.profile.prefs.project),
    [selectedId, select] = useState<string | null>(null)
  const active = state.projects.find((p) => p.id === activeId) ?? null
  const selected = active ?? state.projects.find((p) => p.id === selectedId) ?? state.projects[0] ?? null
  const documentRef = useRef(doc),
    step = useRef(0),
    block = useRef(false),
    pendingSave = useRef(false)
  const stage = useRef<HTMLElement>(null)
  documentRef.current = doc
  block.current = checking || saving || loading
  const notice = useCallback((text: string, bad = false) => setToast({ text, bad }), [])
  const fail = useCallback((e: unknown) => notice(errorText(e), true), [notice])
  const production = useProductionState({
    project: active,
    send,
    revision: state.revision,
    notice,
    fail,
    showPanel: () => {
      setRight(true)
      setSheet(false)
    },
  })
  const { phase, flags } = production
  const editing = phase > 1
  const sizes = layout(width, left, right)
  if (editing && right && width >= 1088) {
    sizes.dock = true
    sizes.drawer = false
  }
  function navigate(next: Phase) {
    if (loading || production.busy) return
    if (next === 1 && phase === 1) {
      home()
      return
    }
    if (next > 1 && !active) {
      if (!selected) {
        notice('새 작품을 먼저 만들거나 작업 폴더를 연결하세요.')
        return
      }
      guard(() => void read(selected.id, STATUS, next))
      return
    }
    production.move(next)
    if (next === 1 && innerWidth < 1440) setRight(false)
  }
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.bad ? 6800 : 3200)
    return () => clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    const resize = () => {
      const next = innerWidth
      if (next >= 1440 !== measured.current >= 1440)
        setRight(next >= 1440 || (next >= 1088 && !!document.querySelector('.production')))
      if (next >= 1280) setSheet(false)
      measured.current = next
      setWidth(next)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(document.documentElement)
    const stop = getCurrentWindow().onResized(resize)
    window.addEventListener('resize', resize)
    window.addEventListener('focus', resize)
    resize()
    return () => {
      observer.disconnect()
      void stop.then((off) => off())
      window.removeEventListener('resize', resize)
      window.removeEventListener('focus', resize)
    }
  }, [])
  useEffect(() => {
    let live = true
    send<WikiTitle[]>({ type: 'wiki_titles' })
      .then((ts) => {
        if (live) setTitles(ts)
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [send, state.revision, state.wikiCount, fail])
  useEffect(() => {
    let live = true
    if (active)
      send<Budget>({ type: 'budget', project: active.id })
        .then((b) => {
          if (live) setBudget(b)
        })
        .catch(fail)
    else setBudget(null)
    return () => {
      live = false
    }
  }, [send, active, state, fail, dialog?.kind])
  const seenStop = useRef('')
  useEffect(() => {
    const mark = budget?.stopped ? budget.epoch + ' ' + budget.stopped : ''
    // Opening the budget manually can be what first reveals the stop.
    // Consume that alert too, before the next balance request finishes.
    if (mark && seenStop.current !== mark && dialog?.kind !== 'budget') {
      if (dialog || document.querySelector('dialog[open]')) return
      setDialog({ kind: 'budget' })
    }
    seenStop.current = mark
  }, [budget, dialog])
  function guard(run: () => void) {
    if (block.current || flags.current.busy) {
      notice('진행 중인 작업을 먼저 마치세요.')
      return
    }
    if (isDirty(documentRef.current) || flags.current.dirty) {
      setDialog({
        kind: 'confirm',
        title: '저장하지 않은 변경이 있습니다',
        note: '이동하면 편집한 내용이 사라집니다. 변경을 남기려면 취소한 뒤 먼저 저장하세요.',
        destructive: true,
        action: '저장하지 않고 이동',
        run: () => {
          if (flags.current.dirty) production.restore()
          run()
        },
      })
    } else run()
  }
  function modal(d: Dialog | null) {
    if (d) setToast(null)
    if (d?.kind === 'create' || d?.kind === 'connect') {
      guard(() => setDialog(d))
      return
    }
    setDialog(d)
  }
  function resetView() {
    setToast(null)
    setReport(null)
    setSheet(false)
    setDialog(null)
    setLine(undefined)
    if (innerWidth < 1440) setRight(false)
    stage.current?.scrollTo({ top: 0 })
  }
  function view(next: Editing | null, at?: number) {
    production.move(1)
    resetView()
    setDoc(next)
    documentRef.current = next
    setLine(at)
  }
  async function read(project: string | null, rel: string, after: Phase = 1, at?: number) {
    const seq = ++step.current
    setLoading(true)
    try {
      const file = await send<FileDoc>({ type: 'read', project, rel })
      if (seq !== step.current) return
      if (project) {
        await send({ type: 'select', project, document: file.rel })
        if (seq !== step.current) return
        if (activeId !== project) {
          setChat(false)
          setRef(null)
        }
        setActive(project)
        select(project)
      }
      view({ file, body: file.text, project }, at)
      if (after !== 1) production.move(after)
    } catch (e) {
      fail(e)
    } finally {
      if (seq === step.current) setLoading(false)
    }
  }
  useEffect(() => {
    const start = initial.projects.find((p) => p.id === initial.profile.prefs.project)
    if (start) {
      const last = initial.profile.prefs.document
      void read(start.id, last && start.documents.includes(last) ? last : STATUS)
    }
    return () => {
      step.current++
    }
  }, [initial.profile.id])
  function open(p: Project, rel = STATUS) {
    if (doc?.project === p.id && doc.file.rel === rel) {
      production.move(1)
      setDialog(null)
      setSheet(false)
      return
    }
    guard(() => void read(p.id, rel))
  }
  function home() {
    guard(() => {
      void send({ type: 'select', project: null, document: null })
        .then(() => {
          step.current++
          setActive(null)
          setChat(false)
          setRef(null)
          view(null)
        })
        .catch(fail)
    })
  }
  function wiki(rel: string, at?: number) {
    if (doc?.project === null && doc.file.rel === rel) {
      production.move(1)
      setLine(at)
      setDialog(null)
      setSheet(false)
      return
    }
    guard(() => void read(null, rel, 1, at))
  }
  function draft(project: string | null, rel: string, body: string) {
    guard(() => {
      const f = newDoc(rel)
      view({ project, file: f, body })
      requestAnimationFrame(() => document.getElementById('document-body')?.focus())
    })
  }
  function mention(r: Reference) {
    setRef({ ...r })
    setChat(true)
    setSheet(false)
  }
  function apply(body: string) {
    setToast(null)
    setDoc((d) => (d ? { ...d, body } : d))
    setReport(null)
  }
  function inspect(p?: Project) {
    if (p) select(p.id)
    setRight(true)
    setSheet(false)
  }
  function changeTab(t: SidebarTab, work?: string) {
    setTab(t)
    if (t === '에셋' && work !== undefined) setAssetScope(work)
    if (width < 1280) setSheet(true)
    else setLeft(true)
    if (width < 1440) setRight(false)
  }
  function toggleLeft() {
    if (width < 1280) {
      setSheet((v) => !v)
      setRight(false)
    } else if (sizes.drawer || (editing && width < 1440 && right)) {
      setRight(false)
      setLeft(true)
    } else setLeft((v) => !v)
  }
  function toggleRight() {
    setRight((v) => !v)
    setSheet(false)
  }
  const external = useCallback(
    async (changes?: Change['changes']) => {
      const d = documentRef.current
      if (!d || pendingSave.current) return
      if (changes && !changes.rescan) {
        if (d.project && !changes.works.some((r) => r === d.file.rel || r.endsWith('/' + d.file.rel))) return
        if (!d.project && !changes.rules && !changes.wiki.includes(d.file.rel)) return
      }
      try {
        const f = await send<FileDoc>({ type: 'read', project: d.project, rel: d.file.rel })
        if (pendingSave.current) return
        setDoc((live) =>
          live && live.project === d.project && live.file.hash === d.file.hash ? mergeUpdate(live, f) : live
        )
      } catch {
        if (d.file.hash) setDoc((live) => (live?.file === d.file ? { ...live, external: 'missing' } : live))
      }
    },
    [send]
  )
  async function refresh() {
    try {
      const current = await send<Snapshot>({ type: 'refresh' })
      update(current)
      setReport(null)
      await external()
      notice('폴더와 위키를 다시 읽었습니다.')
    } catch (e) {
      fail(e)
    }
  }
  useEffect(() => {
    let live = true
    const changed = listen<Change>('workspace-changed', ({ payload }) => {
      if (payload.id !== initial.profile.id || !live) return
      if (payload.error) fail(payload.error)
      send<Snapshot>({ type: 'snapshot' })
        .then((s) => {
          if (!live) return
          update((current) => (current.revision > s.revision ? current : s))
          setReport(null)
          void external(payload.changes)
        })
        .catch(fail)
    })
    const hashed = listen<{ id: string; failed: number }>('assets-ready', ({ payload }) => {
      if (payload.id === initial.profile.id && live) {
        update((current) => ({ ...current }))
        if (payload.failed)
          notice('원본 ' + payload.failed + '개를 확인할 수 없습니다. 폴더 권한을 확인하세요.', true)
      }
    })
    const close = getCurrentWindow().onCloseRequested((e) => {
      if (pendingSave.current || flags.current.busy) {
        e.preventDefault()
        notice('저장 중입니다.')
        return
      }
      if (isDirty(documentRef.current) || flags.current.dirty) {
        e.preventDefault()
        setDialog({
          kind: 'confirm',
          title: '저장하지 않고 닫을까요?',
          note: '현재 작품에 저장하지 않은 변경이 남아 있습니다.',
          action: '저장하지 않고 닫기',
          destructive: true,
          run: () => void getCurrentWindow().destroy().catch(fail),
        })
      }
    })
    return () => {
      live = false
      void Promise.all([changed, hashed, close])
        .then((list) => list.forEach((stop) => stop()))
        .catch(() => {})
    }
  }, [send, initial.profile.id, external, notice, fail])
  async function check(
    op: 'inspect' | 'judge' | 'correct' = 'inspect',
    exceptions: Exception[] = [],
    value?: string
  ) {
    if (!doc?.project || checking) return
    setChecking(true)
    inspect()
    try {
      const r = await send<Report>({
        type: 'inspect',
        check: {
          project: doc.project,
          document: doc.file.rel,
          op,
          input: { step: 1, text: value ?? doc.body },
          exceptions,
        },
      })
      setReport(r)
      requestAnimationFrame(() => document.querySelector('.inspector-body')?.scrollTo({ top: 0 }))
    } catch (e) {
      fail(e)
    } finally {
      setChecking(false)
    }
  }
  async function persist(d: Editing) {
    if (pendingSave.current) return
    pendingSave.current = true
    setSaving(true)
    try {
      const result = await send<{ snapshot: Snapshot; file: FileDoc }>({
        type: 'save',
        project: d.project,
        rel: d.file.rel,
        expected: d.file.hash,
        text: d.body,
      })
      update(result.snapshot)
      setDoc({ ...d, file: result.file, body: result.file.text, external: undefined, compare: false })
      setReport(null)
      notice('저장했습니다.')
    } catch (e) {
      pendingSave.current = false
      if (errorText(e).includes('외부 변경') || errorText(e).includes('같은 이름')) await external()
      else if (d.project) void check()
      fail(e)
    } finally {
      pendingSave.current = false
      setSaving(false)
    }
  }
  async function save() {
    if (!doc || doc.file.readonly || !isDirty(doc) || block.current || report?.hard) return
    if (doc.external) {
      notice('외부 변경을 먼저 확인하세요.', true)
      return
    }
    if (!doc.project) {
      const rule = doc.file.rel.endsWith('.yaml')
      setDialog({
        kind: 'confirm',
        title: rule ? '규칙 팩을 저장할까요?' : '위키에 저장할까요?',
        note:
          doc.file.rel +
          '\n' +
          (rule
            ? '검사 조건을 확인한 뒤 이 작업 공간에 적용합니다.'
            : '연결된 위키의 원문 파일에 편집한 내용을 반영합니다.'),
        action: '저장',
        run: () => void persist(doc),
      })
    } else await persist(doc)
  }
  function merge(choice: 'keep' | 'compare' | 'reload') {
    setDoc((d) => (d ? chosenUpdate(d, choice) : d))
    setReport(null)
  }
  // Keyboard commands must see the same dialog, document and phase as the just-committed view.
  useLayoutEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing || dialog || document.querySelector('dialog[open]') || e.defaultPrevented) return
      const key = e.key.toLowerCase()
      if (e.altKey && e.code === 'Space') {
        e.preventDefault()
        setChat(true)
        setDictate((n) => n + 1)
        return
      }
      if (key === 'escape') {
        if (sheet) setSheet(false)
        else if (chat) setChat(false)
        else if (sizes.drawer) setRight(false)
        return
      }
      if (!e.metaKey || e.ctrlKey || e.altKey) return
      const shortcuts: Record<string, () => void> = {
        KeyS: () => void (editing ? production.save() : save()),
        ...(editing &&
        !(e.target instanceof HTMLElement && e.target.closest('textarea,input,select,[contenteditable]'))
          ? { KeyZ: () => production.historyMove(e.shiftKey) }
          : {}),
        KeyJ: () => setChat((v) => !v),
        KeyK: () => modal({ kind: 'palette' }),
        Comma: () => modal({ kind: 'settings', tab: '작업 공간' }),
        Digit1: () => navigate(1),
        Digit2: () => navigate(2),
        Digit3: () => navigate(3),
        Digit4: () => navigate(4),
        Digit5: () => navigate(5),
        Digit6: () => navigate(6),
        BracketLeft: toggleLeft,
        BracketRight: toggleRight,
      }
      if (shortcuts[e.code]) {
        e.preventDefault()
        shortcuts[e.code]()
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  return (
    <Workbench.Provider
      value={{
        state,
        budget,
        syncDocument: () => external(),
        send,
        active,
        selected,
        titles,
        doc,
        tab,
        changeTab,
        dockOpen: right,
        inspect,
        open,
        home,
        wiki,
        draft,
        modal,
        notice,
        fail,
        update,
        refresh,
        apply,
        mention,
        assetScope,
        setAssetScope,
        report,
        check,
        checking,
        save,
        saving,
        merge,
        guard,
        mark: (p) => select(p.id),
      }}
    >
      <ProductionContext.Provider value={production}>
        <div className="studio" data-workspace={state.profile.id} data-phase={phase}>
          {production.modal === 'script' && active && (
            <Suspense fallback={<Busy>대본 준비 중</Busy>}>
              <ScriptStart key={active.id} />
            </Suspense>
          )}
          <a className="skip skip-link" href="#main">
            본문으로 건너뛰기
          </a>
          <Topbar
            name={active ? titleOf(active) : state.profile.name}
            toggleLeft={toggleLeft}
            toggleInfo={toggleRight}
            info={right}
            chat={chat}
            openChat={() => setChat((v) => !v)}
            pick={() => modal({ kind: 'profiles' })}
            budget={{ value: budget, open: () => modal({ kind: 'budget' }) }}
            phase={phase}
            navigate={navigate}
            settings={() => modal({ kind: 'settings', tab: '작업 공간' })}
            rules={() => changeTab('규칙')}
            problem={!!state.error || (editing ? !!production.audit?.report.hard : !!report?.hard)}
          />
          <div
            className="zones"
            style={{
              gridTemplateColumns:
                (sizes.rail ? 48 : 240) + 'px minmax(720px,1fr) ' + (sizes.dock ? 320 : 0) + 'px',
            }}
          >
            <Sidebar rail={sizes.rail && !sheet} sheet={sheet} close={() => setSheet(false)} />
            <section className="stage" id="main" aria-label="작업 영역" ref={stage} tabIndex={-1}>
              {state.error && (
                <div role="alert" className="workspace-error">
                  {state.error}
                  <button onClick={refresh}>다시 읽기</button>
                </div>
              )}
              {loading ? (
                <div className="empty">
                  <Busy>문서를 여는 중</Busy>
                </div>
              ) : editing ? (
                <ProductionMain />
              ) : doc ? (
                <Editor line={line} />
              ) : (
                <Library />
              )}
            </section>
            {(sheet || sizes.drawer) && (
              <button
                className="dismiss-sheet"
                aria-label="패널 닫기"
                onClick={() => {
                  setSheet(false)
                  setRight(false)
                }}
              />
            )}
            {right &&
              (editing ? (
                <ProductionDock drawer={sizes.drawer} close={() => setRight(false)} />
              ) : (
                <Inspector drawer={sizes.drawer} close={() => setRight(false)} />
              ))}
          </div>
          <Chat
            key={activeId ?? 'home'}
            visible={chat}
            setVisible={setChat}
            reference={ref}
            clearReference={() => setRef(null)}
            dictate={dictate}
          />
          {dialog && <Dialogs dialog={dialog} activate={activate} created={(p) => void read(p.id, STATUS)} />}
          {toast && (
            <div
              className={'toast row' + (toast.bad ? ' toast-error' : '')}
              role={toast.bad ? 'alert' : 'status'}
            >
              {toast.bad ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
              <span>{toast.text}</span>
              <IconButton label="알림 닫기" onClick={() => setToast(null)}>
                <X size={15} />
              </IconButton>
            </div>
          )}
        </div>
      </ProductionContext.Provider>
    </Workbench.Provider>
  )
}
