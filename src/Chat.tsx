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
  project_create: '작품 만들기',
  script_edit: '대본 초안',
  status_md_update: '상태 문서 수정',
}
export default function Chat({ visible, setVisible, reference, clearReference, dictate }: Props) {
  const { state, active, send, doc, apply, draft, modal, fail, notice, titles } = useStudio()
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
  }, [visible, lines, status, waiting])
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
      if (value.trim().length + text.length > 2799) {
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
        title: active ? titleOf(active) : '기획 채팅',
        reply: lines.at(-1)?.body.slice(-700) ?? '',
        status: status || '전송 전에 앱에서 확인합니다.',
      })
  }, [quick, context, model, choice, active, lines, status, ready, busy, voice])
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
        execute: dispatcher(send, state, active, (p) => proposals.push(p)),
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
  function submit() {
    if (!choice) {
      modal({ kind: 'settings', tab: 'AI 연결' })
      return
    }
    if (!text.trim() || busy || voice) return
    const pic = refs.find((r) => r.image && text.includes('@{' + r.title + '}'))
    const note =
      model +
      '에 메시지, 최근 대화와 관련 위키 발췌문을 보냅니다.' +
      (pic ? '\n첨부 이미지 한 장 · ' + pic.title : '') +
      '\n구독 한도 또는 API 요금이 적용될 수 있습니다.'
    modal({
      kind: 'confirm',
      title: '기획 요청을 보낼까요?',
      note,
      action: '한 번 보내기',
      run: () => void run(),
    })
  }
  function proposal(p: Proposal) {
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
      <button className="chat-pill" onClick={() => setVisible(true)} title="기획 채팅 ⌘J">
        <MessageCircle size={17} />
        {busy ? '응답 확인' : '기획 채팅'}
        <kbd>⌘J</kbd>
      </button>
    )
  return (
    <aside
      ref={box}
      className={'chat' + (docked ? ' docked' : '')}
      style={position && !docked ? { left: position.x, top: position.y } : undefined}
      aria-label="기획 채팅"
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
        <strong className="grow">기획 채팅</strong>
        <IconButton label={docked ? '도킹 해제' : '오른쪽 고정'} onClick={() => dock(!docked)}>
          {docked ? <PinOff size={16} /> : <PanelRightOpen size={16} />}
        </IconButton>
        <IconButton label="채팅 최소화" onClick={() => setVisible(false)}>
          <Minus />
        </IconButton>
      </div>
      <div className="messages" ref={thread} role="log">
        {!lines.length && (
          <div className="chat-intro">
            <img src="/studio.png" alt="" width="56" height="56" />
            <b>{active ? titleOf(active) : '작품 기획'}</b>
            <p>위키와 시트를 참조해 대본을 검토하거나 다음 장면을 구상하세요.</p>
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
                  초안 열기
                </button>
              </details>
            ))}
          </div>
        ))}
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
          aria-label="기획 요청"
          placeholder="질문을 쓰거나 @로 참조 추가"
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
          <small>수동</small>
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
