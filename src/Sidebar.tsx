import { useEffect, useMemo, useState, type DragEvent } from 'react'
import {
  AtSign,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  FilePenLine,
  Film,
  FolderClosed,
  Image,
  Images,
  LockKeyhole,
  Music2,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  X,
} from 'lucide-react'
import {
  basename,
  count,
  dateTime,
  matches,
  stem,
  type Asset,
  type Hit,
  type Pack,
  type Reference,
  type SidebarTab,
  type WikiContext,
  type WikiTitle,
} from './model'
import { Busy, Empty, Finder, IconButton, Thumb } from './ui'
import { useStudio } from './workbench'
const tabs = { 위키: BookOpen, 에셋: Images, 규칙: ShieldCheck, 캘린더: CalendarDays }
export function transfer(e: DragEvent, r: Reference) {
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData('application/x-studio-reference', JSON.stringify(r))
}
export const assetRef = (item: Asset): Reference => ({
  type: 'asset',
  rel: item.rel,
  title: basename(item.rel),
  image: item.kind === 'image',
})
export const wikiRef = (item: WikiTitle): Reference => ({ type: 'wiki', rel: item.rel, title: item.title })
const alerts = ['민감정보 차단', '확정 테이크 잠금', '예산 및 승인 확인', '웹 결제 직접 확인']

export default function Sidebar({
  rail,
  sheet,
  close,
}: {
  rail: boolean
  sheet: boolean
  close: () => void
}) {
  const { tab, changeTab, modal, state, refresh, active } = useStudio()
  const [busy, setBusy] = useState(false)
  return (
    <aside
      className={'sidebar' + (rail ? ' rail' : '') + (sheet ? ' side-sheet' : '')}
      aria-label="제작 자료"
    >
      <div className="side-top">
        {rail ? (
          <IconButton label="통합 검색 ⌘K" onClick={() => modal({ kind: 'palette' })}>
            <Search />
          </IconButton>
        ) : (
          <button className="global-search" onClick={() => modal({ kind: 'palette' })}>
            <Search size={16} />
            통합 검색<kbd>⌘K</kbd>
          </button>
        )}
        {sheet && (
          <IconButton label="제작 자료 닫기" onClick={close}>
            <PanelLeftClose />
          </IconButton>
        )}
      </div>
      <nav className="sidebar-tabs" aria-label="자료 종류">
        {(Object.keys(tabs) as SidebarTab[]).map((t) => {
          const Icon = tabs[t]
          return (
            <button
              key={t}
              title={t}
              aria-label={t}
              aria-pressed={!rail && tab === t}
              onClick={() => changeTab(t)}
            >
              <Icon />
              {!rail && t}
            </button>
          )
        })}
      </nav>
      {!rail && (
        <div className="sidebar-main">
          {tab === '위키' ? (
            <WikiPanel />
          ) : tab === '에셋' ? (
            <AssetsPanel />
          ) : tab === '규칙' ? (
            <RulesPanel />
          ) : (
            <CalendarPanel />
          )}
        </div>
      )}
      <div className="side-bottom">
        {!rail && (
          <span className="truncate" title={active?.title || state.profile.name}>
            {tab === '위키'
              ? '문서 ' + count(state.wikiCount) + '개'
              : tab === '에셋'
                ? '전체 ' + count(state.assetCount) + '개'
                : state.profile.name}
          </span>
        )}
        <IconButton
          label="폴더 다시 읽기"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void refresh().finally(() => setBusy(false))
          }}
        >
          <RefreshCw size={15} className={busy ? 'spin' : ''} />
        </IconButton>
      </div>
    </aside>
  )
}
function WikiPanel() {
  const { send, state, titles, active, wiki, modal, fail, mention } = useStudio()
  const [q, setQ] = useState('')
  const [context, setContext] = useState<WikiContext | null>(null)
  const [hits, setHits] = useState<Hit[] | null>(null)
  useEffect(() => {
    let live = true
    send<WikiContext>({ type: 'context', project: active?.id, query: { text: '' } })
      .then((c) => {
        if (live) setContext(c)
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [send, state.revision, active?.id])
  useEffect(() => {
    setHits(null)
    if (!q.trim()) return
    let live = true
    const timer = setTimeout(() => {
      send<Hit[]>({ type: 'search', q })
        .then((s) => {
          if (live) setHits(s)
        })
        .catch((e) => {
          if (live) {
            setHits([])
            fail(e)
          }
        })
    }, 170)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [send, q, state.revision])
  const groups = useMemo(() => {
    const map = new Map<string, WikiTitle[]>()
    const names: Record<string, string> = {
      persona: '스타일과 원칙',
      playbooks: '제작 지침',
      projects: '작품',
      entities: '인물과 설정',
      guides: '모델 가이드',
      domains: '분야별 자료',
      raw: '원문 자료',
      inbox: '수신함',
    }
    for (const t of titles) {
      const parts = t.rel.replace(/^wiki\//, '').split('/')
      const dir = parts.length > 1 ? (names[parts[0]] ?? parts[0]) : '위키'
      const group = map.get(dir) ?? []
      group.push(t)
      map.set(dir, group)
    }
    const priority = ['스타일과 원칙', '제작 지침', '작품', '인물과 설정', '모델 가이드']
    return [...map.entries()].sort(
      ([a], [b]) =>
        (priority.includes(a) ? priority.indexOf(a) : 9) - (priority.includes(b) ? priority.indexOf(b) : 9)
    )
  }, [titles])
  return (
    <>
      <div className="panel-tools">
        <Finder value={q} change={setQ} label="위키 검색" />
      </div>
      <div className="panel-scroll">
        {q.trim() ? (
          <>
            <div className="subhead">
              검색 결과 <span className="mono">L1</span>
            </div>
            {!hits ? (
              <Busy>찾는 중</Busy>
            ) : !hits.length ? (
              <p className="aside-note">일치하는 문서가 없습니다.</p>
            ) : (
              hits.map((h) => (
                <button
                  className="hit"
                  key={h.rel}
                  draggable
                  onDragStart={(e) => transfer(e, wikiRef(h))}
                  onClick={() => wiki(h.rel, h.decision?.[0] ?? h.line)}
                >
                  <strong>{h.title}</strong>
                  <span className="small">
                    {h.heading} · {h.decision?.[0] ?? h.line}행
                  </span>
                  <span className="clamp">{h.decision?.[1] ?? h.excerpt}</span>
                </button>
              ))
            )}
          </>
        ) : (
          <>
            <details className="compass" open>
              <summary>
                <ChevronRight size={14} />
                작업 나침반<span className="mono">L0</span>
              </summary>
              <div className="context-preview">
                {context?.l0 ? (
                  context.l0
                    .split('\n')
                    .slice(0, 5)
                    .map((s, i) => (
                      <p key={i} title={s}>
                        <b>{s.split(' ')[0]}</b>
                        {s.slice(s.indexOf(' ') + 1)}
                      </p>
                    ))
                ) : (
                  <p>{context ? '위키에 스타일과 제작 원칙을 기록하세요.' : '위키를 읽는 중'}</p>
                )}
              </div>
            </details>
            <div className="subhead">
              위키 문서
              <IconButton label="위키 문서 만들기" onClick={() => modal({ kind: 'file', wiki: true })}>
                <Plus size={16} />
              </IconButton>
            </div>
            {groups.map(([group, items], i) => (
              <details className="tree" key={group} open={i === 0 && items.length <= 8}>
                <summary>
                  <ChevronRight size={14} />
                  <FolderClosed size={15} />
                  <span className="truncate">{group}</span>
                  <small>{items.length}</small>
                </summary>
                <div>
                  {items.map((t) => (
                    <div className="row doc-link" key={t.rel}>
                      <button
                        className="truncate"
                        draggable
                        title={t.rel}
                        onDragStart={(e) => transfer(e, wikiRef(t))}
                        onClick={() => wiki(t.rel)}
                      >
                        <span className="truncate">{t.title || stem(t.rel)}</span>
                      </button>
                      <IconButton label={t.title + ' 채팅에 참조'} onClick={() => mention(wikiRef(t))}>
                        <AtSign size={14} />
                      </IconButton>
                    </div>
                  ))}
                </div>
              </details>
            ))}
            {!titles.length && <p className="aside-note">첫 마크다운 문서를 추가하세요.</p>}
          </>
        )}
      </div>
    </>
  )
}
export function AssetSymbol({ item, size = 16 }: { item: Asset; size?: number }) {
  const Icon = item.kind === 'audio' ? Music2 : item.kind === 'image' ? Image : Film
  return <Icon size={size} />
}
function AssetsPanel() {
  const { state, send, assetScope, setAssetScope, modal, mention, fail } = useStudio()
  const [q, setQ] = useState(''),
    [items, setItems] = useState<Asset[]>([]),
    [loading, setLoading] = useState(false)
  const [limit, setLimit] = useState(60),
    [more, setMore] = useState(false)
  useEffect(() => {
    setLimit(60)
  }, [q, assetScope])
  useEffect(() => {
    let live = true
    const timer = setTimeout(
      async () => {
        setLoading(true)
        try {
          const list: Asset[] = []
          for (let offset = 0; offset < limit && live; offset += 60) {
            const rows = await send<Asset[]>({ type: 'assets', q, work: assetScope || null, offset })
            list.push(...rows)
            if (rows.length < 60) break
          }
          if (live) {
            setItems(list)
            setMore(list.length === limit)
          }
        } catch (e) {
          if (live) fail(e)
        } finally {
          if (live) setLoading(false)
        }
      },
      q ? 175 : 0
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [send, q, state, limit, assetScope])
  const groups = new Map<string, Asset[]>()
  for (const f of items) {
    const key = [f.work, f.category].filter(Boolean).join(' / ') || '에셋'
    const group = groups.get(key) ?? []
    group.push(f)
    groups.set(key, group)
  }
  return (
    <>
      <div className="panel-tools">
        <Finder value={q} change={setQ} label="파일명 또는 작품 검색" />
        {state.profile.asset_server_url && (
          <button
            className="link-btn"
            title={state.profile.asset_server_url}
            onClick={() => send({ type: 'open_asset_viewer' }).catch(fail)}
          >
            <Images size={14} />
            로컬 뷰어 열기
          </button>
        )}
        {assetScope && (
          <button className="scope" onClick={() => setAssetScope('')}>
            <span className="truncate">{assetScope}</span>
            <X size={14} />
          </button>
        )}
      </div>
      <div className="panel-scroll">
        {loading && !items.length ? (
          <Busy>에셋 찾는 중</Busy>
        ) : !items.length ? (
          <Empty icon={<Images />} title={q || assetScope ? '에셋이 없습니다' : '에셋 폴더가 비었습니다'}>
            <p>분야, 작품, 분류 순서로 원본을 넣으면 자동으로 표시됩니다.</p>
          </Empty>
        ) : (
          [...groups.entries()].map(([key, files], i) => (
            <details className="tree" key={key} open={i < 2}>
              <summary title={key}>
                <ChevronRight size={14} />
                <span className="truncate">{key}</span>
                <small>{files.length}</small>
              </summary>
              <div className="asset-grid">
                {files.map((item) => (
                  <div className="asset-cell" key={item.id}>
                    <button
                      className="asset-tile"
                      title={item.rel}
                      draggable
                      onDragStart={(e) => transfer(e, assetRef(item))}
                      onClick={() => modal({ kind: 'asset', item })}
                    >
                      {item.kind !== 'audio' ? (
                        <Thumb send={send} profile={state.profile.id} rel={item.rel} stamp={item.mtime} />
                      ) : (
                        <span className="thumb">
                          <AssetSymbol item={item} size={22} />
                        </span>
                      )}
                      <span className="truncate">{basename(item.rel)}</span>
                      {item.favorite && <Star size={13} className="fav-star" fill="currentColor" />}
                    </button>
                    <IconButton
                      className="attach"
                      label={basename(item.rel) + ' 채팅에 참조'}
                      onClick={() => mention(assetRef(item))}
                    >
                      <AtSign size={14} />
                    </IconButton>
                  </div>
                ))}
              </div>
            </details>
          ))
        )}
        {more && (
          <button className="btn more" disabled={loading} onClick={() => setLimit((l) => l + 60)}>
            <ChevronDown size={14} />더 보기
          </button>
        )}
      </div>
    </>
  )
}
function RulesPanel() {
  const { state, wiki, modal, send, update, fail, notice } = useStudio()
  function toggle(pack: Pack, id: string, enabled: boolean, hard: boolean) {
    const run = () =>
      void send<typeof state>({ type: 'rule_toggle', id, enabled })
        .then((r) => {
          update(r)
          notice(enabled ? '규칙을 켰습니다.' : '이 작업 공간에서 규칙을 껐습니다.')
        })
        .catch(fail)
    if (!enabled && hard)
      modal({
        kind: 'confirm',
        title: '필수 규칙을 끌까요?',
        note:
          pack.pack_name +
          '의 선택한 규칙이 다음 검사부터 적용되지 않습니다. 기본 보호 4개는 계속 적용됩니다.',
        action: '규칙 끄기',
        run,
      })
    else run()
  }
  return (
    <div className="panel-scroll">
      <div className="subhead">
        기본 보호
        <LockKeyhole size={14} />
      </div>
      <ul className="protected">
        {alerts.map((s) => (
          <li className="row" key={s}>
            <ShieldCheck size={14} />
            {s}
          </li>
        ))}
      </ul>
      <div className="subhead">
        규칙 팩
        <IconButton label="규칙 팩 만들기" onClick={() => modal({ kind: 'file', wiki: true, rule: true })}>
          <Plus size={16} />
        </IconButton>
      </div>
      {state.error && <p className="error note">{state.error}</p>}
      {state.packs.map((pack) => {
        const active = state.profile.active_rule_packs.includes(pack.pack_id)
        return (
          <div className="ruleset" key={pack.pack_id}>
            <div className="row">
              <label className="check grow">
                <input
                  type="checkbox"
                  disabled={!pack.enabled}
                  checked={active}
                  onChange={(e) =>
                    toggle(
                      pack,
                      pack.pack_id + '.*',
                      e.target.checked,
                      pack.rules.some((r) => r.severity === 'hard')
                    )
                  }
                />
                <b>{pack.pack_name}</b>
              </label>
              <IconButton label={pack.pack_name + ' 편집'} onClick={() => wiki(pack.rel)}>
                <FilePenLine size={15} />
              </IconButton>
            </div>
            {pack.rules.map((r) => {
              const id = pack.pack_id + '.' + r.id
              return (
                <label className="check" key={id} title={r.message}>
                  <input
                    type="checkbox"
                    disabled={!active}
                    checked={active && !state.profile.prefs.disabled_rules.includes(id)}
                    onChange={(e) => toggle(pack, id, e.target.checked, r.severity === 'hard')}
                  />
                  <span className="grow">{r.title}</span>
                  <span className={'severity ' + r.severity}>{r.severity === 'hard' ? '필수' : '교정'}</span>
                </label>
              )
            })}
          </div>
        )
      })}
      {!state.packs.length && (
        <p className="aside-note">규칙 팩을 만들거나 위키의 rules 폴더에 YAML 파일을 추가하세요.</p>
      )}
    </div>
  )
}
function CalendarPanel() {
  const { state, active, open, modal } = useStudio()
  return (
    <div className="panel-scroll">
      {active && (
        <button className="btn" onClick={() => modal({ kind: 'schedule' })}>
          <CalendarDays size={15} />
          작품 일정과 백업
        </button>
      )}
      <div className="subhead">다가오는 일정</div>
      {state.calendar.map((c) => {
        const p = state.projects.find((p) => p.id === c.project)
        return (
          <button
            key={c.id}
            className="hit"
            disabled={!p}
            onClick={() =>
              active && active.id === p?.id ? modal({ kind: 'schedule', event: c.id }) : p && open(p)
            }
          >
            <small>
              {dateTime(c.date)} · {c.channel}
            </small>
            <strong>{c.title}</strong>
          </button>
        )
      })}
      {!state.calendar.length && (
        <Empty icon={<CalendarDays />} title="등록된 일정이 없습니다">
          <p>작품에 연결한 업로드 일정이 여기에 표시됩니다.</p>
        </Empty>
      )}
    </div>
  )
}
export function wikiLinks(titles: WikiTitle[], name: string) {
  return titles
    .filter((t) => matches(name, t.title + ' ' + t.rel) || matches(name.replaceAll(' ', '_'), t.rel))
    .slice(0, 4)
}
