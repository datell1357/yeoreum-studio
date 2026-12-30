import { useEffect, useState, type FormEvent } from 'react'
import {
  AtSign,
  BookOpen,
  Check,
  ChevronRight,
  Clapperboard,
  Folder,
  Image,
  Library,
  Plus,
  Settings as SettingsIcon,
  Star,
} from 'lucide-react'
import { assetRef, AssetSymbol } from './Sidebar'
import { Connection } from './Welcome'
import { documentSeed } from './Editor'
import Settings from './Settings'
import { Busy, Empty, Finder, Modal, Thumb } from './ui'
import { useStudio, type Dialog } from './workbench'
import {
  basename,
  bytes,
  count,
  dateTime,
  displayName,
  errorText,
  matches,
  titleOf,
  type Asset,
  type Budget,
  type Hit,
  type Log,
  type NewProject,
  type Project,
  type Studio,
} from './model'

function Create({ seed, created }: { seed?: Partial<NewProject>; created: (p: Project) => void }) {
  const { state, send, modal, update } = useStudio()
  const [input, set] = useState<NewProject>({
    title: '',
    area: '',
    series: false,
    parent: null,
    summary: '',
    ...seed,
  })
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const close = () => modal(null)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!input.title.trim()) {
      setError('작품명을 입력하세요.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const next = await send<{ project: string; snapshot: Studio }>({ type: 'create', input })
      const p = next.snapshot.projects.find((p) => p.id === next.project)!
      update(next.snapshot)
      close()
      created(p)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={input.parent ? '다음 회차 만들기' : '새 작품'} close={close} lock={busy}>
      <form className="modal-form" onSubmit={submit}>
        <div className="dialog-main">
          {!input.parent && (
            <div className="segments">
              <button
                type="button"
                aria-pressed={!input.series}
                onClick={() => set({ ...input, series: false })}
              >
                단편
              </button>
              <button
                type="button"
                id="series"
                aria-pressed={input.series}
                onClick={() => set({ ...input, series: true })}
              >
                시리즈
              </button>
            </div>
          )}
          <label className="field">
            작품명
            <input
              id="project-title"
              value={input.title}
              readOnly={!!input.parent}
              required
              maxLength={80}
              placeholder="작품 제목"
              onChange={(e) => set({ ...input, title: e.target.value })}
            />
          </label>
          <label className="field">
            한 줄 소개
            <input
              id="project-summary"
              value={input.summary}
              maxLength={240}
              placeholder="어떤 이야기인가요?"
              onChange={(e) => set({ ...input, summary: e.target.value })}
            />
          </label>
          {!input.parent && !!state.areas.length && (
            <label className="field">
              작품 분류
              <select value={input.area} onChange={(e) => set({ ...input, area: e.target.value })}>
                <option value="">작품 폴더에 바로 만들기</option>
                {state.areas.map((a) => (
                  <option value={a} key={a}>
                    {displayName(a)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="note muted">
            {input.series
              ? input.parent
                ? '다음 회차 폴더에 상태 문서와 제작 폴더 6개를 만듭니다.'
                : '시리즈 기획 폴더와 01화의 상태 문서, 제작 폴더 6개를 만듭니다.'
              : '작품 폴더 안에 상태 문서와 제작 폴더 6개를 만듭니다.'}
          </p>
          {error && (
            <p className="note error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="row dialog-footer">
          <button className="btn" type="button" disabled={busy} onClick={close}>
            취소
          </button>
          <button className="btn primary btn--primary" id="create" disabled={busy}>
            {busy ? '만드는 중' : input.parent ? '회차 만들기' : '작품 만들기'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function NewFile({ wiki, rule }: { wiki: boolean; rule?: boolean }) {
  const { active, state, send, modal, draft, titles } = useStudio()
  const [imported, setImported] = useState<{
    name: string
    title: string
    count: number
    body: string
  } | null>(null)
  async function chooseRule() {
    try {
      setError('')
      const pack = await send<typeof imported>({ type: 'import_rule' })
      if (pack) {
        setName(pack.name)
        setImported(pack)
      }
    } catch (e) {
      setError(errorText(e))
    }
  }
  const [name, setName] = useState(rule ? '내_규칙' : wiki ? (active?.title ?? '') : '')
  const [error, setError] = useState('')
  const [dir, setDir] = useState(wiki && titles.some((x) => x.rel.startsWith('wiki/')) ? 'wiki/' : '')
  const close = () => modal(null)
  const dirs = [
    ...new Set(
      titles
        .map((t) => t.rel.slice(0, t.rel.lastIndexOf('/') + 1))
        .filter((r) => !r.startsWith('raw/') && !r.includes('persona/'))
    ),
  ].sort()
  async function submit(e: FormEvent) {
    e.preventDefault()
    const label = name.trim().replace(/\.(md|yaml)$/i, '')
    if (!label || /^[.]|[\\/:]/.test(label)) {
      setError('이름에서 경로 기호와 앞쪽 마침표를 빼 주세요.')
      return
    }
    const rel = (rule ? 'rules/' : wiki ? dir : '01_기획/') + label + (rule ? '.yaml' : '.md')
    if (
      rule
        ? state.packs.some((p) => p.rel === rel)
        : wiki
          ? titles.some((t) => t.rel === rel)
          : active?.documents.includes(rel)
    ) {
      setError('같은 이름의 문서가 있습니다.')
      return
    }
    try {
      const body = rule
        ? (imported?.body ??
          (await send<string>({ type: 'rule_template' }))
            .replace('pack_id: starter', 'pack_id: custom_' + crypto.randomUUID().slice(0, 8))
            .replace('pack_name: 제작 기본 규칙', 'pack_name: ' + JSON.stringify(label)))
        : documentSeed(label)
      close()
      draft(wiki ? null : active!.id, rel, body)
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <Modal title={rule ? '새 규칙 팩' : wiki ? '새 위키 문서' : '기획 문서 추가'} close={close}>
      <form className="modal-form" onSubmit={submit}>
        <div className="dialog-main">
          <label className="field">
            이름
            <input
              id="document-name"
              value={name}
              required
              maxLength={72}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {wiki && !rule && (
            <label className="field">
              폴더
              <select value={dir} onChange={(e) => setDir(e.target.value)}>
                {[...new Set([dir, ...dirs])].map((s) => (
                  <option key={s} value={s}>
                    {s || '위키 최상위'}
                  </option>
                ))}
              </select>
            </label>
          )}
          {rule && (
            <button type="button" id="import-rule" className="btn" onClick={chooseRule}>
              <Folder size={15} />
              YAML 파일 가져오기
            </button>
          )}
          <p className="muted note" role="status">
            {imported
              ? imported.title + ' · 규칙 ' + imported.count + '개. 편집한 내용을 저장하면 위키에 추가됩니다.'
              : rule
                ? '파일을 선택하거나 기본 규칙으로 시작하세요. 초안을 저장해야 적용됩니다.'
                : '저장할 때 마크다운 파일을 만듭니다.'}
          </p>
          {error && (
            <p className="error note" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="row dialog-footer">
          <button type="button" className="btn" onClick={close}>
            취소
          </button>
          <button className="btn primary btn--primary">편집 시작</button>
        </div>
      </form>
    </Modal>
  )
}
function AssetView({ item }: { item: Asset }) {
  const { send, update, state, modal, mention, fail } = useStudio()
  const [favorite, setFavorite] = useState(item.favorite)
  const close = () => modal(null)
  async function toggle() {
    try {
      const next = await send<Studio>({ type: 'favorite', rel: item.rel, favorite: !favorite })
      update(next)
      setFavorite(!favorite)
    } catch (e) {
      fail(e)
    }
  }
  return (
    <Modal title="에셋 원본" close={close} wide>
      <div className="dialog-main">
        <div className="asset-preview">
          {item.kind !== 'audio' ? (
            <Thumb
              send={send}
              profile={state.profile.id}
              rel={item.rel}
              stamp={item.mtime}
              large
              alt={basename(item.rel)}
            />
          ) : (
            <AssetSymbol item={item} size={48} />
          )}
        </div>
        <div className="asset-meta">
          <h3>{basename(item.rel)}</h3>
          <p>{item.rel}</p>
          <p>
            {[
              item.category,
              bytes(item.bytes),
              item.width && item.height ? item.width + ' × ' + item.height : null,
              item.duration ? item.duration.toFixed(2) + '초' : null,
              dateTime(item.mtime),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <p className="mono">SHA-256 {item.sha256 ?? '확인 중'}</p>
          {item.sha1 && <p className="mono">SHA-1 {item.sha1}</p>}
        </div>
      </div>
      <div className="row dialog-footer">
        <button className="btn" onClick={toggle} aria-pressed={favorite}>
          <Star size={15} fill={favorite ? 'currentColor' : 'none'} />
          즐겨찾기
        </button>
        <button
          className="btn primary btn--primary"
          onClick={() => {
            close()
            mention(assetRef(item))
          }}
        >
          <AtSign size={15} />
          채팅에 참조
        </button>
      </div>
    </Modal>
  )
}
function Spending() {
  const { send, active, selected, modal, notice, update, state } = useStudio()
  const [budget, setBudget] = useState<Budget | null>(null),
    [limit, setLimit] = useState(''),
    [error, setError] = useState('')
  const p = active ?? selected
  useEffect(() => {
    if (!p) return
    send<Budget>({ type: 'budget', project: p.id })
      .then((b) => {
        setBudget(b)
        setLimit(b.limit ?? '')
      })
      .catch((e) => setError(errorText(e)))
  }, [send, p?.id])
  function save(e: FormEvent) {
    e.preventDefault()
    if (!p) return
    send<Budget>({ type: 'set_budget', project: p.id, limit: limit.trim() || null })
      .then(() => {
        update({ ...state })
        notice('작품의 크레딧 한도를 저장했습니다.')
        modal(null)
      })
      .catch((e) => setError(errorText(e)))
  }
  return (
    <Modal title="수동 실행과 작품 예산" close={() => modal(null)}>
      <form className="modal-form" onSubmit={save}>
        <div className="dialog-main">
          <p className="note muted">
            실행 전 직접 확인합니다. 이 한도는 작품의 생성 크레딧을 기록하며 외부 구독과 AI 대화 요금은
            포함하지 않습니다.
          </p>
          {!p ? (
            <p>작품을 먼저 선택하세요.</p>
          ) : (
            <>
              <h3>{titleOf(p)}</h3>
              {budget && (
                <dl className="amounts">
                  {[
                    ['사용', budget.spent],
                    ['예약', budget.reserved],
                    ['잔여', budget.remaining ?? '미설정'],
                  ].map(([key, v]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <label className="field">
                크레딧 한도
                <input
                  inputMode="decimal"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  placeholder="미설정 · 소수 여섯 자리까지"
                />
              </label>
            </>
          )}
          {error && <p className="error note">{error}</p>}
        </div>
        <div className="row dialog-footer">
          <button type="button" className="btn" onClick={() => modal(null)}>
            닫기
          </button>
          {p && (
            <button className="btn primary btn--primary" disabled={!budget}>
              한도 저장
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}
function History() {
  const { active, send, modal } = useStudio()
  const [list, setList] = useState<Log[]>([]),
    [error, setError] = useState('')
  useEffect(() => {
    if (active)
      send<Log[]>({ type: 'history', project: active.id })
        .then(setList)
        .catch((e) => setError(errorText(e)))
  }, [send, active?.id])
  return (
    <Modal title="창작 이력" close={() => modal(null)} wide>
      <div className="dialog-main">
        <p className="note muted">
          이 작품에 기록한 최근 100건입니다. 저장한 내용은 해시로 대조할 수 있습니다.
        </p>
        <ol className="audit-list">
          {list.map((l) => (
            <li key={l.id}>
              <div className="row between">
                <b>{l.summary}</b>
                <span>{dateTime(l.time)}</span>
              </div>
              <p>
                {l.actor === 'human' ? '직접 편집' : '규칙 검사'} ·{' '}
                {l.file === 'preflight' ? '기획 원고' : l.file}
              </p>
              <p className="mono">{l.hash}</p>
            </li>
          ))}
        </ol>
        {!list.length && <p>{error || '아직 기록한 이력이 없습니다.'}</p>}
      </div>
    </Modal>
  )
}
function Palette() {
  const { send, state, modal, open, wiki, home } = useStudio()
  const [q, setQ] = useState(''),
    [hits, setHits] = useState<Hit[]>([]),
    [assets, setAssets] = useState<Asset[]>([]),
    [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setError('')
    setHits([])
    setAssets([])
    if (!q.trim()) return
    const timer = setTimeout(async () => {
      try {
        const rows = await send<Hit[]>({ type: 'search', q })
        const items = await send<Asset[]>({ type: 'assets', q, offset: 0 })
        if (live) {
          setHits(rows)
          setAssets(items.slice(0, 8))
        }
      } catch (e) {
        if (live) setError(errorText(e))
      }
    }, 145)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, send])
  const projects = state.projects.filter((p) => matches(q, titleOf(p) + ' ' + p.summary)).slice(0, 8)
  const close = () => modal(null)
  return (
    <Modal title="통합 검색" close={close}>
      <div
        className="palette"
        onKeyDown={(e) => {
          const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.result-list button')]
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
          if (!buttons.length || e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
          } else if (e.key === 'Enter' && i < 0 && e.target instanceof HTMLInputElement) {
            e.preventDefault()
            buttons[0].click()
          }
        }}
      >
        <Finder label="작품, 위키, 에셋 찾기" value={q} change={setQ} />
        <div className="result-list">
          {!q && (
            <>
              <button
                onClick={() => {
                  close()
                  home()
                }}
              >
                <Library />
                작품 라이브러리<kbd>⌘1</kbd>
              </button>
              <button onClick={() => modal({ kind: 'create' })}>
                <Plus />새 작품
              </button>
              <button onClick={() => modal({ kind: 'settings', tab: '작업 공간' })}>
                <SettingsIcon />
                설정<kbd>⌘,</kbd>
              </button>
            </>
          )}
          {projects.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                close()
                open(p)
              }}
            >
              <Clapperboard />
              <span className="truncate">{titleOf(p)}</span>
              <small>작품</small>
            </button>
          ))}
          {hits.map((t) => (
            <button
              key={t.rel}
              onClick={() => {
                close()
                wiki(t.rel, t.decision?.[0] ?? t.line)
              }}
            >
              <BookOpen />
              <span className="truncate">{t.title}</span>
              <small>위키 · {t.line}행</small>
            </button>
          ))}
          {assets.map((a) => (
            <button key={a.id} onClick={() => modal({ kind: 'asset', item: a })}>
              <Image />
              <span className="truncate">{basename(a.rel)}</span>
              <small>에셋</small>
            </button>
          ))}
          {q && !projects.length && !hits.length && !assets.length && (
            <Empty icon={<Library />} title={error || '일치하는 항목이 없습니다'} />
          )}
        </div>
      </div>
    </Modal>
  )
}
function Profiles({ activate }: { activate: (state: Studio) => void }) {
  const { state, send, modal, open, guard } = useStudio()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  function switchTo(id: string) {
    if (id === state.profile.id) {
      modal(null)
      return
    }
    setBusy(true)
    send<Studio>({ type: 'activate', id })
      .then(activate)
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false))
  }
  return (
    <Modal title="작업 공간과 작품" close={() => modal(null)} lock={busy}>
      <div className="dialog-main">
        <div className="result-list">
          {state.profiles.map((p) => (
            <button
              key={p.id}
              disabled={busy}
              onClick={() => (p.active ? modal(null) : guard(() => switchTo(p.id)))}
            >
              <Folder />
              <span className="truncate">{p.name}</span>
              {p.active ? <Check size={16} /> : <ChevronRight size={16} />}
            </button>
          ))}
          <button onClick={() => modal({ kind: 'connect' })} disabled={busy}>
            <Plus />
            작업 공간 추가
          </button>
        </div>
        {busy && <Busy>폴더를 읽는 중</Busy>}
        {error && <p className="error note">{error}</p>}
        {!!state.projects.length && (
          <>
            <h3>작품 {count(state.projects.length)}개</h3>
            <div className="result-list all-projects">
              {state.projects.map((p) => (
                <button
                  key={p.id}
                  disabled={busy}
                  onClick={() => {
                    modal(null)
                    open(p)
                  }}
                >
                  <Clapperboard size={16} />
                  <span className="truncate">{titleOf(p)}</span>
                  <small>{p.genre}</small>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
export default function Dialogs({
  dialog,
  activate,
  created,
}: {
  dialog: Dialog
  activate: (s: Studio) => void
  created: (p: Project) => void
}) {
  const { state, modal } = useStudio()
  const close = () => modal(null)
  switch (dialog.kind) {
    case 'create':
      return <Create seed={dialog.seed} created={created} />
    case 'file':
      return <NewFile wiki={dialog.wiki} rule={dialog.rule} />
    case 'settings':
      return <Settings initial={dialog.tab} />
    case 'budget':
      return <Spending />
    case 'history':
      return <History />
    case 'asset':
      return <AssetView item={dialog.item} />
    case 'palette':
      return <Palette />
    case 'profiles':
      return <Profiles activate={activate} />
    case 'connect':
      return (
        <Modal title="작업 공간 추가" close={close}>
          <Connection profiles={state.profiles} onReady={activate} onCancel={close} />
        </Modal>
      )
    case 'confirm':
      return (
        <Modal title={dialog.title} close={close}>
          <div className="dialog-main">
            <p className="confirm-note">{dialog.note}</p>
          </div>
          <div className="row dialog-footer">
            <button className="btn" onClick={close} data-autofocus="">
              취소
            </button>
            <button
              id="proceed"
              className={'btn ' + (dialog.destructive ? 'danger' : 'primary btn--primary')}
              onClick={() => {
                close()
                dialog.run()
              }}
            >
              {dialog.action}
            </button>
          </div>
        </Modal>
      )
  }
}
