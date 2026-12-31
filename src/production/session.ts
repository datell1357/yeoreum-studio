import { runTimeline, type Assembly, type Delivery, type Product, type Source } from './timeline'
import { revisionRoute, type RevisionHit, type RevisionOrigin } from './revision'
import type { ReviewDraft } from './frames'
import { createContext, useContext, useState, useRef, useCallback, useEffect, useMemo } from 'react'
import type { Exception, Report, WikiContext, Project, Send } from '../model'
import {
  current,
  cutAt,
  describe,
  fields,
  stageKey,
  listScenes,
  startProduction,
  total,
  type Shot,
  type Production,
  type Output,
  type Sheet,
  type Version,
  type Stored,
  type Field,
  type Blocks,
} from './production'
import type { Cut, View } from './scene-types'
import { makeBoard, checkBoard } from './board'
import { Timeline } from './clock'
export type Phase = 1 | 2 | 3 | 4 | 5 | 6
export type Panel = '카메라' | '배우' | '소품' | '조명' | '컷' | '출력'
export type Tab = '블록' | '캔버스' | '버전'
export type Dock = '검사' | '제작 도구' | '씬 정보'
type Audit = { report: Report; context: WikiContext }
type Request = { op: string; [key: string]: unknown }
export type Query = <T = void>(task: Request) => Promise<T>
type History = { back: Production[]; forward: Production[]; group: string; time: number }
const empty = (): History => ({ back: [], forward: [], group: '', time: 0 })
type Edit = (shot: Shot, body: Production) => void
const newFields = () => Object.fromEntries(fields.map((k) => [k, ''])) as Blocks
export const automatic = (s: Shot, genre: string) => describe({ ...s, fields: newFields() }, genre)
type Initial = {
  project: Project | null
  send: Send
  revision: number
  notice: (s: string, bad?: boolean) => void
  fail: (e: unknown) => void
  showPanel: () => void
}
export function useProductionState({ project, send, revision, notice, fail, showPanel }: Initial) {
  const projectId = project?.id,
    genre = project?.genre ?? ''
  const [phase, setPhase] = useState<Phase>(1),
    [panel, setPanel] = useState<Panel>('카메라'),
    [tab, setTab] = useState<Tab>('블록'),
    [dock, setDock] = useState<Dock>('검사')
  const [selected, setSelected] = useState(''),
    [sheet, setSheet] = useState(''),
    [view, setView] = useState<View>('camera')
  const [body, display] = useState<Production>(startProduction),
    [loaded, setLoaded] = useState('')
  const [error, setError] = useState(''),
    [attempt, retry] = useState(0)
  const [busy, setBusy] = useState(''),
    [rev, setRev] = useState(0)
  // Unsaved decisions stay local to this work and never write feedback.
  const reviewDrafts = useMemo(() => new Map<string, ReviewDraft>(), [projectId])
  const [takeId, selectTake] = useState('')
  const [revisionOrigin, setRevisionOrigin] = useState<RevisionOrigin | null>(null)
  const [received, setDelivery] = useState<Delivery>({})
  const [backupFailed, setBackupFailed] = useState(false)
  const [reviewDock, setReviewDock] = useState<HTMLDivElement | null>(null)
  function reviewTake(id: string) {
    selectTake(id)
    move(5)
  }
  const [versions, setVersions] = useState<Version[]>([]),
    [outputs, setOutputs] = useState<Output[]>([])
  const [audit, setAudit] = useState<Audit | null>(null),
    [exceptions, setExceptions] = useState<Exception[]>([])
  const [field, setField] = useState<Field>('scene')
  const [modal, setModal] = useState<'scenes' | 'tools' | 'script' | null>(null)
  const history = useRef<History>(empty()),
    latest = useRef(body),
    baseline = useRef(body)
  const deliverNow = useRef<((key: Product) => void) | null>(null)
  const renderNow = useRef<(() => void) | null>(null)
  const [library, openLibrary] = useState(false)
  const [sheetTab, setSheetTab] = useState<'원본' | '빌더' | '보정'>('원본')
  const time = useMemo(() => new Timeline(), [])
  const lock = useRef(false),
    revRef = useRef(0)
  const ready = !!projectId && loaded === projectId
  // Following a clip into review only changes the selected scene. Real edits clone the document.
  const dirty =
    ready && (body.blocks !== baseline.current.blocks || body.timeline !== baseline.current.timeline)
  const flags = useRef({ dirty: false, busy: false })
  flags.current = { dirty, busy: !!busy }
  const query: Query = useCallback(
    <T>(task: Request) => {
      if (!projectId) return Promise.reject(new Error('작품을 선택하세요.'))
      return send<T>({ type: 'production', project: projectId, task })
    },
    [send, projectId]
  )
  const session = useRef(query)
  useEffect(() => {
    session.current = query
  }, [query])
  const row = current(body)
  const { shot } = row
  const board = useMemo(() => makeBoard(body), [body])
  const sceneVersions = versions.filter((v) => v.scene === shot.id)
  const activeSheet = shot.refs.find((r) => r.id === sheet) ?? shot.refs[0]
  const output = outputs.find((v) => v.scene === shot.id)
  const clearAudit = () => {
    setAudit(null)
    setExceptions([])
  }
  useEffect(() => {
    clearAudit()
  }, [revision])
  useEffect(() => {
    setLoaded('')
    setError('')
    setSheetTab('원본')
    openLibrary(false)
    setBusy('')
    lock.current = false
    setModal(null)
    setVersions([])
    setDelivery({})
    setBackupFailed(false)
    selectTake('')
    setRevisionOrigin(null)
    setOutputs([])
    setTab('블록')
    setDock('검사')
    setView('camera')
    setSelected('')
    setSheet('')
    setPanel('카메라')
    history.current = empty()
    clearAudit()
    return () => time.stop()
  }, [projectId, time])
  const needed = (phase > 1 || modal === 'script') && !!projectId && !ready
  useEffect(() => {
    if (!needed || !projectId) return
    let live = true
    setError('')
    query<Stored>({ op: 'load' })
      .then((data) => {
        if (!live) return
        const start = data.doc?.value ?? startProduction()
        if (!data.doc) {
          const s = current(start).shot
          s.fields = automatic(s, genre)
        }
        time.seek(0)
        history.current = empty()
        baseline.current = latest.current = start
        display(start)
        setRev((revRef.current = data.doc?.rev ?? 0))
        setVersions(data.versions)
        setDelivery(data.delivery)
        setBackupFailed(data.backupFailed)
        const shots = new Map(listScenes(start).map((r) => [r.shot.id, r.shot]))
        setOutputs(
          data.output.map((o) => ({
            ...o,
            basis: o.fresh && shots.has(o.scene) ? stageKey(shots.get(o.scene)!) : undefined,
          }))
        )
        setLoaded(projectId)
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
    return () => {
      live = false
    }
  }, [needed, projectId, query, attempt, time, genre])
  useEffect(() => {
    if (phase !== 3) time.stop()
  }, [phase, time])
  function move(next: Phase) {
    if (lock.current) {
      notice('현재 작업을 먼저 마치세요.')
      return
    }
    time.stop()
    setModal(null)
    setPhase(next)
    if (next > 1) showPanel()
  }
  function track(next: Production) {
    const prev = latest.current
    latest.current = next
    if (prev.current !== next.current) {
      time.seek(0)
      setSelected('')
      setSheet('')
      openLibrary(false)
      setSheetTab('원본')
    } else time.seek(Math.min(time.current(), total(current(next).shot.cuts) - 1))
    clearAudit()
    display(next)
  }
  function edit(change: Edit, group = '', internal = false) {
    if (!ready || (lock.current && !internal)) return
    const prev = latest.current
    const p = structuredClone(prev)
    const next = current(p).shot
    const old = current(prev).shot
    change(next, p)
    if (p.current === prev.current) {
      const before = automatic(old, genre),
        after = automatic(next, genre)
      for (const k of fields)
        if (old.fields[k] === before[k] && next.fields[k] === old.fields[k]) next.fields[k] = after[k]
    } else if (!listScenes(prev).some((x) => x.shot.id === p.current)) {
      const added = current(p).shot
      if (fields.every((k) => added.fields[k] === '')) added.fields = automatic(added, genre)
    }
    const h = history.current,
      t = Date.now()
    if (!group || h.group !== group || t - h.time > 800) {
      h.back.push(prev)
      if (h.back.length > 60) h.back.shift()
    }
    h.forward = []
    h.group = group
    h.time = t
    track(p)
  }
  function editCut(change: (c: Cut) => void, key = '') {
    edit(
      (s) => {
        const c = cutAt(s.cuts, time.current()).cut
        change(c)
      },
      key ? cutAt(shot.cuts, time.current()).cut.id + '/' + key : ''
    )
  }
  function historyMove(redo = false) {
    if (!ready || lock.current) return
    const h = history.current
    const next = (redo ? h.forward : h.back).pop()
    if (!next) return
    ;(redo ? h.back : h.forward).push(latest.current)
    h.group = ''
    track(next)
  }
  function restore() {
    if (!ready) return
    history.current = empty()
    track(baseline.current)
  }
  function choose(id: string) {
    if (id !== shot.id)
      edit((_, p) => {
        p.current = id
      })
  }
  function reviewClip(hit: RevisionHit, source: Source) {
    if (lock.current || !ready) return
    const route = revisionRoute(latest.current, versions, hit, source)
    if (!route) {
      notice('선택한 컷의 발행판과 잠금을 다시 확인하세요.', true)
      return
    }
    if (route.body !== latest.current) track(route.body)
    setRevisionOrigin(route.origin)
    reviewTake(route.origin.take)
  }
  function pick(id: string) {
    setSelected(id)
    setPanel(cutAt(shot.cuts, time.current()).cut.actors.some((a) => a.id === id) ? '배우' : '소품')
    showPanel()
  }
  async function job(label: string, work: () => Promise<void>) {
    if (lock.current || !ready) return
    lock.current = true
    flags.current.busy = true
    setBusy(label)
    time.stop()
    try {
      await work()
    } catch (e) {
      fail(e)
    } finally {
      lock.current = false
      flags.current.busy = false
      setBusy('')
    }
  }
  function acceptRestored(
    expectedRev: number,
    saved: { rev: number; timeline: Assembly; backupFailed: boolean }
  ) {
    if (
      session.current !== query || flags.current.dirty || !ready ||
      expectedRev !== revRef.current || saved.rev !== expectedRev + 1
    ) return false
    const next = { ...latest.current, timeline: saved.timeline }
    history.current = empty()
    baseline.current = next
    track(next)
    setRev((revRef.current = saved.rev))
    setDelivery({})
    setRevisionOrigin(null)
    setBackupFailed(saved.backupFailed)
    return true
  }
  async function saveNow() {
    const next = latest.current
    if (!ready) throw Error('연출 데이터를 먼저 여세요.')
    if (revRef.current && baseline.current === next) return revRef.current
    const layout = makeBoard(next)
    if (!checkBoard(layout).valid) throw Error('캔버스 간격과 연결을 확인하세요.')
    const value = await query<number>({ op: 'save', rev: revRef.current, body: next, board: layout })
    const ids = (p: Production) =>
      listScenes(p)
        .map((x) => x.shot.id)
        .join(',')
    if (ids(next) !== ids(baseline.current))
      history.current.back = history.current.back.filter((p) => ids(p) === ids(next))
    history.current.group = ''
    revRef.current = value
    setRev(value)
    const changed = JSON.stringify(baseline.current.timeline) !== JSON.stringify(next.timeline)
    baseline.current = next
    if (changed) {
      setDelivery({})
      setDelivery(await runTimeline<Delivery>(query, 'latest'))
    }
    setBackupFailed(await query<boolean>({ op: 'schedule', request: { kind: 'status' } }))
    return value
  }
  const save = () =>
    job('저장 중', async () => {
      await saveNow()
      notice(phase === 6 ? '편집판을 저장했습니다.' : '시트와 연출안, 캔버스를 저장했습니다.')
    })
  function check(action: 'inspect' | 'judge' | 'correct' = 'inspect', ex = exceptions) {
    return job('검사 중', async () => {
      const rev = await saveNow()
      const value = await query<Audit>({ op: 'check', rev, action, exceptions: ex })
      setAudit(value)
      setExceptions(ex)
      setDock('검사')
      showPanel()
    })
  }
  function publish(summary: string) {
    return job('발행 중', async () => {
      if (!audit || dirty) throw Error('현재 원문을 먼저 검사하세요.')
      const data = await query<{ file: string; versions: Version[] }>({
        op: 'publish',
        rev: revRef.current,
        summary,
        exceptions,
      })
      setVersions(data.versions)
      setTab('버전')
      notice('새 버전을 02_프롬프트에 저장했습니다.')
    })
  }
  function addSheet(ref: Sheet) {
    edit(
      (s) => {
        const idx = s.refs.findIndex((x) => x.id === ref.id)
        if (idx < 0) s.refs.push(ref)
        else s.refs[idx] = { ...s.refs[idx], hash: ref.hash, rel: ref.rel, approved: false }
      },
      '',
      true
    )
    setSheet(ref.id)
    openLibrary(false)
  }
  function record(next: Output) {
    setOutputs((all) => [{ ...next, basis: stageKey(shot) }, ...all.filter((v) => v.scene !== next.scene)])
    setPanel('출력')
    showPanel()
  }
  const reveal = (file: string) => void query({ op: 'reveal', file }).catch(fail)
  return {
    phase,
    move,
    ready,
    dirty,
    flags,
    deliverNow,
    renderNow,
    library,
    openLibrary,
    sheetTab,
    setSheetTab,
    restore,
    rev,
    acceptRestored,
    body,
    latest,
    board,
    shot,
    row,
    time,
    panel,
    setPanel,
    tab,
    setTab,
    dock,
    setDock,
    selected,
    setSelected,
    pick,
    view,
    setView,
    edit,
    editCut,
    historyMove,
    undo: !!history.current.back.length,
    redo: !!history.current.forward.length,
    query,
    save,
    saveNow,
    job,
    busy,
    error,
    retry: () => retry((i) => i + 1),
    delivery:
      JSON.stringify(baseline.current.timeline) === JSON.stringify(body.timeline)
        ? received
        : ({} as Delivery),
    setDelivery,
    backupFailed,
    setBackupFailed,
    reload: () => {
      setLoaded('')
      retry((i) => i + 1)
      clearAudit()
      reviewDrafts.clear()
      selectTake('')
      setRevisionOrigin(null)
      setSelected('')
      setSheet('')
    },
    reviewDrafts,
    takeId,
    reviewTake,
    reviewClip,
    revisionOrigin,
    setRevisionOrigin,
    selectTake,
    reviewDock,
    setReviewDock,
    versions: sceneVersions,
    allVersions: versions,
    setVersions,
    output,
    record,
    outputs,
    choose,
    activeSheet,
    setSheet,
    addSheet,
    modal,
    setModal,
    audit,
    exceptions,
    check,
    publish,
    reveal,
    setField,
    field,
    showPanel,
  }
}
export type Session = ReturnType<typeof useProductionState>
export const ProductionContext = createContext<Session | null>(null)
export function useSession() {
  const v = useContext(ProductionContext)
  if (!v) throw Error('제작 화면을 찾을 수 없습니다.')
  return v
}
