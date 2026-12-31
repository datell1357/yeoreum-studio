import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  ArrowUp,
  AtSign,
  BookOpen,
  ChevronDown,
  FilePenLine,
  Image,
  MessageCircle,
  Mic,
  Minus,
  PanelRightOpen,
  PinOff,
  Square,
  X,
} from 'lucide-react'
import { runAgent, type Proposal, type ConversationLine } from './agent-loop'
import { dispatcher } from './agent-dispatch'
import { useSession } from './production/session'
import { editingOrder, isOrder } from './production/editing-orders'
import { direction, directionsHelp, observeScene, quickReads } from './production/direction'
import { current, cutAt, pad } from './production/production'
import { insertDictation } from './dictation-text'
import { assetRef, wikiRef } from './Sidebar'
import { STATUS, PROVIDERS, matches, titleOf, type Asset, type Reference } from './model'
import { useStudio } from './workbench'
import { Busy, IconButton } from './ui'
type Voice = { kind: 'ready' | 'final' | 'partial' | 'level' | 'error'; text: string }
type Quick = { op: string; token: string; choice: string; context: string; text: string }
type Props = {
  visible: boolean
  setVisible: (v: boolean) => void
  reference: Reference | null
  clearReference: () => void
  dictate: number
}
const proposalNames = {
  timeline_edit: '편집 제안',
  scene_edit: '제작 변경안',
  project_create: '작품 만들기',
  script_edit: '대본 초안',
  status_md_update: '상태 문서 수정',
}
export default function Chat({ visible, setVisible, reference, clearReference, dictate }: Props) {
  const { state, active, send, doc, apply, draft, modal, fail, notice, titles, update } = useStudio()
  const studio = useSession()
  const editing = studio.phase > 1 && !!active
  const chatName = editing ? '제작 채팅' : '기획 채팅'
  const producer = useRef(studio)
  producer.current = studio
  const [response, respond] = useState('')
  const { prefs } = state.profile
  const project = active?.id ?? null,
    context = state.profile.id + '/' + (project ?? 'library')
  const choice = prefs.provider ?? '',
    model = (PROVIDERS[choice] ?? 'AI 연결 설정') + (prefs.model ? ' · ' + prefs.model : '')
  const editor = useRef<HTMLTextAreaElement>(null),
    box = useRef<HTMLElement>(null),
    thread = useRef<HTMLDivElement>(null)
  const [lines, setLines] = useState<ConversationLine[]>([]),
    [text, setText] = useState('')
  const [ready, setReady] = useState(!project),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState(''),
    [waiting, setWaiting] = useState(false)
  const [refs, setRefs] = useState<Reference[]>([]),
    [choices, setChoices] = useState<Reference[]>([])
  const [position, positionAt] = useState<{ x: number; y: number } | null>(null),
    [docked, dock] = useState(false)
  const [voice, setVoice] = useState(''),
    [preview, setPreview] = useState(''),
    [quick, setQuick] = useState('')
  const revision = useRef(0),
    cancel = useRef(false),
    alive = useRef(true),
    session = useRef(''),
    lastDictation = useRef(dictate)
  const confirm = useRef<((value: boolean) => void) | null>(null)
  const query = text.match(/(?:^|\s)@([^\s@{}]*)$/u)?.[1]
  useEffect(() => {
    alive.current = true
    if (project)
      send<{ value: ConversationLine[] | null; rev: number }>({ type: 'chat_read', project })
        .then((r) => {
          if (alive.current) {
            revision.current = r.rev
            setLines(r.value ?? [])
            setReady(true)
          }
        })
        .catch(fail)
    return () => {
      alive.current = false
      cancel.current = true
      confirm.current?.(false)
      if (session.current)
        void invoke('dictation_control', { session: session.current, cancel: true }).catch(() => {})
    }
  }, [send, project])
  useEffect(() => {
    if (!visible) {
      if (session.current) void endVoice(true)
      return
    }
    editor.current?.focus()
  }, [visible])
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }, [visible, lines, status, waiting, response])
  useEffect(() => {
    if (!visible || query === undefined) {
      setChoices([])
      return
    }
    let live = true
    const timer = setTimeout(() => {
      const notes = titles
        .filter((t) => matches(query, t.title))
        .slice(0, 3)
        .map(wikiRef)
      send<Asset[]>({ type: 'assets', q: query, offset: 0 })
        .then((items) => {
          if (live) setChoices([...notes, ...items.slice(0, 4).map(assetRef)])
        })
        .catch(fail)
    }, 135)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, visible, titles, send])
  function attach(item: Reference) {
    if (busy || voice) return
    if (refs.some((r) => r.rel === item.rel)) {
      notice('이미 참조한 자료입니다.')
      return
    }
    if (
      (item.image && refs.some((r) => r.image)) ||
      (item.type === 'wiki' && refs.filter((r) => r.type === 'wiki').length >= 2)
    ) {
      notice('한 번에 이미지 한 장과 위키 두 장까지 참조할 수 있습니다.')
      return
    }
    const next =
      (query === undefined ? text : text.slice(0, -query.length - 1)).trimEnd() + ' @{' + item.title + '} '
    if (next.length > 2800) return
    setRefs((v) => [...v, item])
    setText(next.trimStart())
    setVisible(true)
    requestAnimationFrame(() => editor.current?.focus())
  }
  useEffect(() => {
    if (reference) {
      attach(reference)
      clearReference()
    }
  }, [reference])
  const quickHandler = useRef<(value: Quick) => void>(() => {})
  const sendQuick = (value: object) => invoke('quick_chat', { state: value }).catch(fail)
  quickHandler.current = ({ op, token, context: target, text: value, choice: using }) => {
    if (op === 'close') {
      setQuick('')
      return
    }
    if (op === 'open') {
      setQuick(token)
      return
    }
    if (target !== context || using !== choice || busy) {
      void sendQuick({
        token,
        ack: true,
        accepted: false,
        status: '작업 공간과 진행 중인 응답을 확인하세요.',
      })
      return
    }
    if (op === 'send') {
      if (text.trim() && editing && (value.trim().startsWith('/') || text.trim().startsWith('/'))) {
        void sendQuick({
          token,
          ack: true,
          accepted: false,
          status: '기존 입력을 먼저 정리하세요. 제작 명령은 한 번에 하나씩 받습니다.',
        })
        return
      }
      if (value.trim().length + text.length + (text ? 1 : 0) > 2800) {
        void sendQuick({ token, ack: true, accepted: false, status: '앱에서 기존 초안을 먼저 정리하세요.' })
        return
      }
      setText([text, value.trim()].filter(Boolean).join('\n'))
      void sendQuick({ token, ack: true, accepted: true, status: '앱에서 전송 확인' })
    }
    if (op === 'model') modal({ kind: 'settings', tab: 'AI 연결' })
    setVisible(true)
    void sendQuick({ token, reveal: true })
  }
  useEffect(() => {
    const unlisten = listen<Quick>('quick-chat', (e) => quickHandler.current(e.payload))
    return () => {
      void unlisten.then((stop) => stop())
    }
  }, [])
  useEffect(() => {
    if (quick)
      void sendQuick({
        token: quick,
        context,
        choice,
        ready: ready && !voice,
        busy,
        model,
        title: active
          ? titleOf(active) + (editing && studio.ready ? ' · ' + studio.row.code : '')
          : '기획 채팅',
        reply: editing && response ? response.slice(-700) : (lines.at(-1)?.body.slice(-700) ?? ''),
        status: status || '전송 전에 앱에서 확인합니다.',
      })
  }, [
    quick,
    context,
    model,
    choice,
    active,
    lines,
    status,
    ready,
    busy,
    voice,
    editing,
    response,
    studio.ready,
    studio.row.code,
  ])
  async function endVoice(cancelled: boolean) {
    const id = session.current
    if (!id) return
    if (cancelled) {
      session.current = ''
      setVoice('')
      setPreview('')
    }
    await invoke('dictation_control', { session: id, cancel: cancelled }).catch(fail)
  }
  async function toggleVoice() {
    if (session.current) {
      await endVoice(false)
      return
    }
    if (busy || !editor.current) return
    const el = editor.current
    const start = el.selectionStart,
      end = el.selectionEnd,
      id = crypto.randomUUID()
    const events = new Channel<Voice>()
    session.current = id
    setVoice(id)
    setPreview('마이크 준비 중')
    events.onmessage = (event) => {
      if (session.current !== id || !alive.current) return
      if (event.kind === 'ready') setPreview('듣고 있습니다. 다시 누르면 입력됩니다.')
      if (event.kind === 'partial') setPreview(event.text)
      if (event.kind === 'final' || event.kind === 'error') {
        session.current = ''
        setVoice('')
        setPreview('')
        if (event.kind === 'error') {
          fail(event.text)
          return
        }
        try {
          if (el.value !== text) return
          const next = insertDictation(text, start, end, event.text)
          setText(next.text)
          requestAnimationFrame(() => {
            el.focus()
            el.setSelectionRange(next.caret, next.caret)
          })
        } catch (e) {
          fail(e)
        }
      }
    }
    try {
      await invoke('dictation_start', { session: id, events })
    } catch (e) {
      session.current = ''
      setVoice('')
      setPreview('')
      fail(e)
    }
  }
  useEffect(() => {
    if (lastDictation.current !== dictate) {
      lastDictation.current = dictate
      void toggleVoice()
    }
  }, [dictate])
  useEffect(() => {
    const fit = () => positionAt((pos) => pos && fitPosition(pos.x, pos.y))
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  function fitPosition(x: number, y: number) {
    return {
      x: Math.min(Math.max(8, x), innerWidth - 368),
      y: Math.min(Math.max(56, y), Math.max(56, innerHeight - 528)),
    }
  }
  function drag(e: PointerEvent) {
    if (docked || !box.current || (e.target as Element).closest('button')) return
    const rect = box.current.getBoundingClientRect(),
      dx = e.clientX - rect.x,
      dy = e.clientY - rect.y
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (ev: Event) =>
      positionAt(
        fitPosition(
          (ev as globalThis.PointerEvent).clientX - dx,
          (ev as globalThis.PointerEvent).clientY - dy
        )
      )
    el.addEventListener('pointermove', move)
    el.addEventListener('lostpointercapture', () => el.removeEventListener('pointermove', move), {
      once: true,
    })
  }
  function stop() {
    cancel.current = true
    confirm.current?.(false)
    setWaiting(false)
    void send({ type: 'stop' }).catch(fail)
  }
  async function run() {
    const goal = text.trim()
    if (!goal || busy || !ready) return
    const used = refs.filter((r) => goal.includes('@{' + r.title + '}'))
    const image = used.find((r) => r.image)?.rel,
      focus = used.filter((r) => r.type === 'wiki').map((r) => r.rel)
    cancel.current = false
    setBusy(true)
    setStatus('요청 준비 중')
    const user: ConversationLine = { role: 'user', body: goal, at: Date.now() }
    setLines([...lines, user])
    const proposals: Proposal[] = []
    try {
      const reply = await runAgent({
        goal,
        stopped: () => cancel.current || !alive.current,
        ask: async (receipts, round) => {
          if (round > 1) {
            setStatus('조회 결과 ' + receipts.length + '건이 준비됐습니다.')
            setWaiting(true)
            const ok = await new Promise<boolean>((resolve) => {
              confirm.current = resolve
            })
            confirm.current = null
            setWaiting(false)
            if (!ok || cancel.current) throw Error('요청을 중지했습니다.')
          }
          setStatus('답변을 기다리는 중')
          const previous = {
            conversation: lines.slice(-6).map((l) => ({ role: l.role, body: l.body.slice(0, 1200) })),
            receipts,
          }
          return send({
            type: 'message',
            project,
            question: goal,
            previous,
            focus,
            image: round === 1 ? image : null,
          })
        },
        execute: dispatcher(
          send,
          state,
          active,
          (p) => proposals.push(p),
          () => producer.current
        ),
        observe: (receipt) =>
          setStatus(receipt.ok ? '자료 ' + receipt.no + '건 확인' : '자료 요청이 중단됐습니다.'),
      })
      if (!alive.current) return
      const answer: ConversationLine = {
        role: reply.verified ? 'assistant' : 'notice',
        body: reply.body,
        at: Date.now(),
        proof: reply.proof,
        proposals,
      }
      const next = [...lines, user, answer].slice(-120)
      setText('')
      setRefs([])
      setLines(next)
      if (project) {
        try {
          revision.current = await send<number>({
            type: 'chat_save',
            project,
            rev: revision.current,
            body: next,
          })
        } catch {
          notice('대화가 화면에만 남았습니다. 다른 창의 변경을 확인하세요.', true)
        }
      }
    } catch (e) {
      if (alive.current) {
        setLines(lines)
        fail(e)
      }
    } finally {
      if (alive.current) {
        setBusy(false)
        setWaiting(false)
        setStatus('')
      }
    }
  }
  async function previewOrder(command: string, proposal?: Proposal) {
    const editor = producer.current
    const data = editor.latest.current
    const plan = await editingOrder(command, editor)
    if (plan.product === 'exchange' && editor.flags.current.dirty)
      throw Error('편집 내용을 저장한 뒤 인계 점검을 열어 주세요.')
    if (
      !alive.current ||
      producer.current.latest.current !== data ||
      producer.current.phase !== 6 ||
      (proposal && proposal.scope !== plan.scope)
    )
      throw Error('타임라인이나 일정이 바뀌었습니다. 다시 요청하세요.')
    modal({
      kind: 'confirm',
      title: plan.next
        ? '편집판에 적용할까요?'
        : plan.event
          ? '일정을 추가할까요?'
          : plan.product === 'exchange'
            ? '외부 편집 인계를 점검할까요?'
            : '이 편집판으로 실행할까요?',
      note: plan.title,
      action: plan.next ? '한 건 적용' : plan.product === 'exchange' ? '점검 열기' : '실행',
      run: () => {
        void (async () => {
          const session = producer.current
          if (
            !alive.current ||
            session.latest.current !== data ||
            session.flags.current.busy ||
            session.phase !== 6
          )
            throw Error('편집 상태가 바뀌었습니다.')
          const again = await editingOrder(command, session)
          if (
            !alive.current ||
            producer.current.latest.current !== data ||
            producer.current.phase !== 6 ||
            producer.current.flags.current.busy ||
            again.scope !== plan.scope
          )
            throw Error('편집 상태가 바뀌었습니다.')
          if (again.next) {
            session.edit((_, p) => (p.timeline = again.next))
            respond(again.title + '\n편집판에 반영했습니다. ⌘Z로 되돌릴 수 있습니다.')
          } else if (again.product) {
            if (!session.deliverNow.current) throw Error('타임라인 불러오기를 기다리세요.')
            session.deliverNow.current(again.product)
            respond(again.product === 'exchange'
              ? '인계 점검을 요청했습니다. 내보내려면 점검창에서 편집본을 선택하고 확인하세요.'
              : '실행을 요청했습니다. 결과는 타임라인에서 확인하세요.')
          } else if (again.event) {
            await session.job('일정 저장 중', async () => {
              const result = await session.query<{ error: boolean }>({ op: 'schedule', request: again.event })
              session.setBackupFailed(result.error)
              update(await send({ type: 'snapshot' }))
              respond('업로드 일정을 저장했습니다.')
            })
          }
          if (!proposal) {
            setText('')
            setRefs([])
          }
        })().catch(fail)
      },
    })
  }
  function localCommand(command: string, proposal?: Proposal) {
    if (isOrder(command) || proposal?.tool === 'timeline_edit') {
      void previewOrder(command, proposal).catch(fail)
      return
    }
    try {
      if (!editing || !studio.ready || studio.flags.current.busy)
        throw Error('제작 화면을 열고 진행 중인 작업을 마치세요.')
      const data = studio.latest.current
      const { shot, code } = current(data)
      const frame = studio.time.current()
      const { cut, i } = cutAt(shot.cuts, frame)
      if (proposal && (proposal.scene !== shot.id || proposal.cut !== cut.id))
        throw Error('제안받은 씬과 컷으로 돌아간 뒤 적용하세요.')
      if (!proposal && (command === '/도움말' || Object.hasOwn(quickReads, command))) {
        respond(
          command === '/도움말'
            ? directionsHelp
            : observeScene(quickReads[command], data, frame, studio.allVersions)
        )
        if (command === text.trim()) setText('')
        return
      }
      const plan = direction(command, data, frame)
      if (!plan.change && !studio.renderNow.current)
        throw Error('연출안을 열고 3D 소품을 확인한 뒤 출력하세요.')
      studio.time.stop()
      const label = code + ' · 컷 ' + pad(i + 1)
      modal({
        kind: 'confirm',
        title: plan.change ? '제작 초안에 적용할까요?' : '프리비즈를 출력할까요?',
        note: label + '\n' + plan.title,
        action: plan.change ? '한 건 적용' : '출력 시작',
        run: () => {
          const session = producer.current
          if (
            !alive.current ||
            !session.ready ||
            session.flags.current.busy ||
            session.latest.current !== data ||
            cutAt(shot.cuts, session.time.current()).cut.id !== plan.cut
          ) {
            notice('편집 상태가 바뀌었습니다. 다시 확인하세요.', true)
            return
          }
          if (plan.change) {
            session.edit(plan.change)
            session.move(plan.phase)
            if (plan.phase === 2) session.setSheetTab('빌더')
            if (plan.phase === 4) {
              session.setTab(plan.tool === 'canvas_add_node' ? '캔버스' : '블록')
              if (plan.field) session.setField(plan.field)
            }
            if (plan.panel) session.setPanel(plan.panel)
            if (plan.select) session.setSelected(plan.select)
            respond(label + ' · ' + plan.title + '\n초안에 반영했습니다. ⌘Z로 되돌릴 수 있습니다.')
          } else if (session.renderNow.current) {
            session.renderNow.current()
            respond(label + ' · 출력 요청을 전달했습니다. 연출안에서 진행 상태를 확인하세요.')
          } else {
            notice('연출안에서 소품을 확인한 뒤 다시 출력하세요.', true)
            return
          }
          if (!proposal) {
            setText('')
            setRefs([])
          }
        },
      })
    } catch (e) {
      fail(e)
    }
  }
  function submit() {
    if (!text.trim() || busy || voice || !ready) return
    if (editing && (text.trim().startsWith('/') || isOrder(text.trim()))) {
      localCommand(text.trim())
      return
    }
    if (!choice) {
      modal({ kind: 'settings', tab: 'AI 연결' })
      return
    }
    const pic = refs.find((r) => r.image && text.includes('@{' + r.title + '}'))
    const note =
      model +
      '에 메시지, 최근 대화와 관련 위키 발췌문을 보냅니다.' +
      (pic ? '\n첨부 이미지 한 장 · ' + pic.title : '') +
      '\n구독 한도 또는 API 요금이 적용될 수 있습니다.'
    modal({
      kind: 'confirm',
      title: editing ? '제작 요청을 보낼까요?' : '기획 요청을 보낼까요?',
      note,
      action: '한 번 보내기',
      run: () => void run(),
    })
  }
  function proposal(p: Proposal) {
    if (p.tool === 'scene_edit' || p.tool === 'timeline_edit') {
      localCommand(p.text, p)
      return
    }
    if (p.tool === 'project_create') {
      modal({ kind: 'create', seed: { title: p.title, summary: p.text } })
      return
    }
    if (!active) return
    const status = p.tool === 'status_md_update'
    if (status && doc?.project === active.id && doc.file.rel === STATUS && !doc.file.readonly) {
      modal({
        kind: 'confirm',
        title: '상태 문서 편집기에 넣을까요?',
        note: '편집 중인 내용을 교정안으로 바꿉니다. 저장 전까지 원본은 유지됩니다.',
        action: '편집기에 넣기',
        run: () => apply(p.text),
      })
    } else
      draft(
        active.id,
        '01_기획/' +
          (status ? '상태_제안' : '대본_제안') +
          '_' +
          p.text.length +
          '_' +
          Date.now().toString().slice(-5) +
          '.md',
        p.text
      )
  }
  if (!visible)
    return (
      <button className="chat-pill" onClick={() => setVisible(true)} title={chatName + ' ⌘J'}>
        <MessageCircle size={17} />
        {busy ? '응답 확인' : chatName}
        <kbd>⌘J</kbd>
      </button>
    )
  return (
    <aside
      ref={box}
      className={'chat' + (docked ? ' docked' : '')}
      style={position && !docked ? { left: position.x, top: position.y } : undefined}
      aria-label={chatName}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        try {
          const r = JSON.parse(e.dataTransfer.getData('application/x-studio-reference'))
          if (r.type === 'asset' || r.type === 'wiki') attach(r)
        } catch {
          notice('옆 패널에서 자료를 선택하세요.')
        }
      }}
    >
      <div className="chat-head row" onPointerDown={drag}>
        <MessageCircle size={17} />
        <strong className="grow">{chatName}</strong>
        <IconButton label={docked ? '도킹 해제' : '오른쪽 고정'} onClick={() => dock(!docked)}>
          {docked ? <PinOff size={16} /> : <PanelRightOpen size={16} />}
        </IconButton>
        <IconButton label="채팅 최소화" onClick={() => setVisible(false)}>
          <Minus />
        </IconButton>
      </div>
      <div className="messages" ref={thread} role="log">
        {!lines.length && !(editing && response) && (
          <div className="chat-intro">
            <img src="/studio.png" alt="" width="56" height="56" />
            <b>{active ? titleOf(active) : '작품 기획'}</b>
            <p>
              {editing
                ? '현재 컷을 조회하고 렌즈와 동선, 대사를 바꿀 수 있습니다. /로 시작하는 명령은 이 Mac에서 처리합니다.'
                : '위키와 시트를 참조해 대본을 검토하거나 다음 장면을 구상하세요.'}
            </p>
            {!choice && (
              <button className="btn" onClick={() => modal({ kind: 'settings', tab: 'AI 연결' })}>
                AI 연결 설정
              </button>
            )}
          </div>
        )}
        {lines.map((l, i) => (
          <div key={l.at + '-' + i} className={'bubble ' + l.role}>
            {l.role === 'notice' && <b>확인이 필요합니다</b>}
            <p>{l.body}</p>
            {l.proof && <small>확인한 자료 {l.proof.proof.filter((p) => p.ok).length}건</small>}
            {l.proposals?.map((p, k) => (
              <details key={k}>
                <summary>{proposalNames[p.tool]}</summary>
                <p>{p.text}</p>
                <button className="btn" onClick={() => proposal(p)}>
                  <FilePenLine size={14} />
                  {p.tool === 'scene_edit' || p.tool === 'timeline_edit' ? '변경안 확인' : '초안 열기'}
                </button>
              </details>
            ))}
          </div>
        ))}
        {editing && response && (
          <div className="bubble local-result">
            <b>이 Mac에서 처리</b>
            <p>{response}</p>
          </div>
        )}
        {busy && (
          <div className="chat-state">
            {waiting ? (
              <>
                <p>{status}</p>
                <button className="btn" onClick={() => confirm.current?.(true)}>
                  조회 결과 보내기
                </button>
              </>
            ) : (
              <Busy>{status}</Busy>
            )}
          </div>
        )}
      </div>
      {editing && !busy && !voice && (
        <div className="chat-commands">
          <button onClick={() => localCommand('/현재')}>현재 컷</button>
          <button onClick={() => localCommand('/배치')}>배치 확인</button>
          <button onClick={() => localCommand('/도움말')}>명령어 보기</button>
        </div>
      )}
      <div className="composer">
        {refs.length > 0 && (
          <div className="row ref-list">
            {refs.map((r) => (
              <button
                key={r.rel}
                disabled={busy}
                title={r.rel}
                onClick={() => {
                  setText(text.replace('@{' + r.title + '}', ''))
                  setRefs(refs.filter((x) => x !== r))
                }}
              >
                <span className="truncate">{r.title}</span>
                <X size={13} />
              </button>
            ))}
          </div>
        )}
        {!!choices.length && (
          <div className="mention-list">
            {choices.map((r) => (
              <button key={r.rel} onClick={() => attach(r)}>
                {r.type === 'wiki' ? <BookOpen size={14} /> : <Image size={14} />}
                <span className="truncate">{r.title}</span>
              </button>
            ))}
          </div>
        )}
        {voice && <p className="note warning">{preview}</p>}
        <textarea
          aria-label={editing ? '제작 요청' : '기획 요청'}
          placeholder={editing ? '질문 또는 /렌즈 50, /배우 1 걷기' : '질문을 쓰거나 @로 참조 추가'}
          maxLength={2800}
          readOnly={busy || !!voice}
          ref={editor}
          value={text}
          onChange={(e) => {
            const v = e.target.value
            setText(v)
            setRefs(refs.filter((r) => v.includes('@{' + r.title + '}')))
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (choices.length) attach(choices[0])
              else submit()
            }
          }}
        />
        <div className="row compose-tools">
          <button className="model-pick" onClick={() => modal({ kind: 'settings', tab: 'AI 연결' })}>
            <span className="truncate">{model}</span>
            <ChevronDown size={13} />
          </button>
          <small>{editing && (text.trim().startsWith('/') || isOrder(text.trim())) ? '로컬' : '수동'}</small>
          <span className="grow" />
          <IconButton
            label="자료 참조"
            disabled={busy || !!voice}
            onClick={() => {
              setText(text.trimEnd() + ' @')
              editor.current?.focus()
            }}
          >
            <AtSign size={16} />
          </IconButton>
          <IconButton
            label="한국어 음성 입력 ⌥Space"
            disabled={busy}
            aria-pressed={!!voice}
            onClick={toggleVoice}
          >
            <Mic size={16} />
          </IconButton>
          {busy ? (
            <IconButton label="요청 중지" onClick={stop}>
              <Square size={15} />
            </IconButton>
          ) : (
            <IconButton
              label="전송 확인"
              className="send"
              disabled={!ready || !text.trim() || !!voice}
              onClick={submit}
            >
              <ArrowUp />
            </IconButton>
          )}
        </div>
      </div>
    </aside>
  )
}
