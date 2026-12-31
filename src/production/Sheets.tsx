import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  AtSign,
  Check,
  CheckCircle2,
  ChevronRight,
  Image,
  Images,
  Link2Off,
  Plus,
  RotateCcw,
  ScanFace,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import type { Asset } from '../model'
import { useStudio } from '../workbench'
import { Busy, Empty, Finder, IconButton, Thumb } from '../ui'
import { useSession } from './session'
import { Group, Numeric, Pick, Segments, Text } from './controls'
import { listScenes, pad, rawKey, roles, sheetPrompt, type Sheet, type Task } from './production'
import './sheets.css'

type Source = Pick<Sheet, 'id' | 'rel' | 'hash'>
export const defaultCrop = () => ({ x: 50, y: 50, zoom: 1 })
export function SheetImage({
  item,
  large = false,
}: {
  item: { rel: string; name: string }
  large?: boolean
}) {
  const { state, send } = useStudio()
  return (
    <Thumb
      send={send}
      profile={state.profile.id}
      rel={item.rel}
      stamp={state.revision}
      alt={item.name}
      large={large}
    />
  )
}
function infer(a: Pick<Asset, 'category' | 'rel'>): Sheet['role'] {
  const text = a.category + ' ' + a.rel.split('/').pop()
  if (/광각/.test(text)) return 'anchor'
  if (/공간|배경|장소/.test(text)) return 'space'
  if (/의상|복장/.test(text)) return 'costume'
  if (/소품|물건/.test(text)) return 'prop'
  if (/캐릭터|인물|얼굴|인물시트/.test(text)) return 'character'
  return 'reference'
}
const nameOf = (rel: string) =>
  rel
    .split('/')
    .pop()!
    .replace(/\.[^.]+$/, '')
type DropReference = { rel: string; type: string; image?: boolean }
const refType = 'application/x-studio-reference'
export function useSheetDrop() {
  const { busy, modal, shot, job, query, addSheet, setSheet, setSheetTab, showPanel, openLibrary } =
    useSession()
  const { notice } = useStudio()
  function accepts(e: React.DragEvent) {
    return !busy && !modal && e.dataTransfer.types.includes(refType)
  }
  return {
    onDragOver(e: React.DragEvent) {
      if (!accepts(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      e.currentTarget.classList.add('receiving-sheet')
    },
    onDragLeave(e: React.DragEvent) {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
        e.currentTarget.classList.remove('receiving-sheet')
    },
    onDrop(e: React.DragEvent) {
      e.currentTarget.classList.remove('receiving-sheet')
      if (!accepts(e)) return
      e.preventDefault()
      const data = e.dataTransfer.getData(refType)
      void job('원본 확인 중', async () => {
        const item = JSON.parse(data) as DropReference
        if (item.type !== 'asset' || item.image !== true || typeof item.rel !== 'string')
          throw Error('에셋 탭에서 원본 이미지를 끌어오세요.')
        const ref = await query<Source>({ op: 'reference', rel: item.rel })
        if (shot.refs.some((x) => x.id === ref.id)) {
          setSheet(ref.id)
          openLibrary(false)
          notice('현재 씬에 이미 연결된 원본입니다.')
        } else {
          if (shot.refs.length >= 24) throw Error('시트는 씬마다 24개까지 연결할 수 있습니다.')
          const role = infer({ category: ref.rel.split('/').at(-2) ?? '', rel: ref.rel })
          addSheet({ ...ref, role, name: nameOf(ref.rel), approved: false, crop: defaultCrop() })
          notice(roles[role] + ' 시트를 현재 씬에 연결했습니다. 원본을 확인하세요.')
        }
        setSheetTab('원본')
        showPanel()
      })
    },
  }
}
function Library({ done }: { done: () => void }) {
  const { active, state, send, fail } = useStudio()
  const { shot, query, addSheet, setSheet, job, busy, showPanel, setSheetTab } = useSession()
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<'작품' | '전체'>(active?.asset_count ? '작품' : '전체')
  const [items, setItems] = useState<Asset[]>([]),
    [fetching, fetch] = useState(true),
    [offset, more] = useState(0),
    [next, setNext] = useState(false)
  const work = scope === '작품' ? active?.title : null
  useEffect(() => {
    let live = true
    fetch(true)
    const timer = setTimeout(async () => {
      try {
        const data = await send<Asset[]>({ type: 'assets', q: search.replace(/^@/, '').trim(), work, offset })
        if (!live) return
        setNext(data.length === 60)
        setItems((prior) => (offset ? prior : []).concat(data.filter((a) => a.kind === 'image')))
      } catch (e) {
        if (live) fail(e)
      } finally {
        if (live) fetch(false)
      }
    }, 130)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [send, state.revision, work, search, offset, fail])
  function select(a: Asset) {
    if (shot.refs.some((x) => x.id === a.id)) {
      setSheet(a.id)
      done()
      showPanel()
      return
    }
    void job('원본 확인 중', async () => {
      if (shot.refs.length >= 24) throw Error('한 씬에는 시트 24개까지 연결할 수 있습니다.')
      const ref = await query<Source>({ op: 'reference', rel: a.rel })
      addSheet({ ...ref, role: infer(a), name: nameOf(a.rel), approved: false, crop: defaultCrop() })
      done()
      setSheetTab('원본')
      showPanel()
    })
  }
  return (
    <div className="sheet-source">
      <div className="sheet-filter">
        <Finder
          label="@이름 또는 파일명 검색"
          value={search}
          change={(v) => {
            more(0)
            setSearch(v)
          }}
        />
        <Segments
          label="시트 검색 범위"
          options={['작품', '전체'] as const}
          choose={(k) => {
            more(0)
            setScope(k)
          }}
          value={scope}
        />
        <span className="p-sub">이미지 {items.length}개</span>
      </div>
      <div className="sheet-catalog">
        {items.map((a) => {
          const linked = shot.refs.some((x) => x.id === a.id)
          return (
            <button
              className="source-choice"
              key={a.id}
              title={a.rel}
              onClick={() => select(a)}
              disabled={!!busy}
            >
              <div>
                <SheetImage item={{ rel: a.rel, name: nameOf(a.rel) }} />
                <span>{linked ? <Check /> : <Plus />}</span>
              </div>
              <b className="truncate">{nameOf(a.rel)}</b>
              <small className="truncate">
                {a.work} · {a.category}
              </small>
            </button>
          )
        })}
        {fetching ? (
          <Busy>원본 불러오는 중</Busy>
        ) : (
          !items.length && (
            <Empty title="연결할 이미지가 없습니다" icon={<Images />}>
              <p>
                {scope === '작품'
                  ? '전체 에셋에서 찾거나 작품 에셋 폴더에 시트를 추가하세요.'
                  : '시트 원본을 연결한 에셋 폴더에 넣으면 여기에 표시됩니다.'}
              </p>
              {scope === '작품' && (
                <button
                  className="btn"
                  onClick={() => {
                    more(0)
                    setScope('전체')
                  }}
                >
                  전체 에셋 보기
                </button>
              )}
            </Empty>
          )
        )}
        {!fetching && next && (
          <button className="btn" onClick={() => more(offset + 60)}>
            더 보기
          </button>
        )}
      </div>
    </div>
  )
}
function Crop({ item, compare }: { item: Sheet; compare: boolean }) {
  const { edit } = useSession()
  const [ratio, setRatio] = useState(1)
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; w: number; h: number } | null>(null)
  const c = item.crop
  const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)))
  function change(key: keyof Sheet['crop'], value: number) {
    edit((s) => {
      s.refs.find((x) => x.id === item.id)!.crop[key] = value
    }, item.id + key)
  }
  return (
    <figure className="sheet-face">
      <div
        className="sheet-area"
        data-zoomed={c.zoom > 1}
        onPointerDown={(e) => {
          if (c.zoom <= 1 || e.button !== 0) return
          const r = e.currentTarget.querySelector('.sheet-loupe')!.getBoundingClientRect()
          drag.current = { x: e.clientX, y: e.clientY, cx: c.x, cy: c.y, w: r.width, h: r.height }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          const x = clamp(d.cx - (100 * (e.clientX - d.x)) / d.w),
            y = clamp(d.cy - (100 * (e.clientY - d.y)) / d.h)
          if (x !== c.x || y !== c.y)
            edit((s) => {
              const crop = s.refs.find((r) => r.id === item.id)!.crop
              crop.x = x
              crop.y = y
            }, item.id + '/pan')
        }}
        onLoadCapture={(e) => {
          if (e.target instanceof HTMLImageElement && e.target.naturalHeight)
            setRatio(e.target.naturalWidth / e.target.naturalHeight)
        }}
      >
        <div
          className="sheet-loupe"
          style={{
            aspectRatio: String(ratio),
            width: 'min(100%, ' + ratio * 100 + 'cqh)',
            transform: 'scale(' + c.zoom + ') translate(' + (50 - c.x) + '%, ' + (50 - c.y) + '%)',
          }}
        >
          <SheetImage item={item} large />
        </div>
        {compare && <div className="face-grid" aria-hidden />}
      </div>
      <figcaption>
        <b className="truncate">{item.name}</b>
        <span>{roles[item.role]}</span>
        <span className="p-end" />
        <IconButton
          label="비교 위치 초기화"
          onClick={() =>
            edit((s) => {
              s.refs.find((x) => x.id === item.id)!.crop = defaultCrop()
            })
          }
        >
          <RotateCcw size={14} />
        </IconButton>
      </figcaption>
      <div className="crop-adjust">
        {(['zoom', 'x', 'y'] as const).map((k, i) => (
          <label key={k}>
            {['확대', '가로', '세로'][i]}
            <input
              type="range"
              aria-label={item.name + ' ' + ['확대', '가로', '세로'][i]}
              min={i ? 0 : 1}
              max={i ? 100 : 8}
              step={i ? 1 : 0.1}
              value={item.crop[k]}
              onChange={(e) => change(k, Number(e.target.value))}
            />
          </label>
        ))}
      </div>
    </figure>
  )
}
export function Sheets() {
  const { shot, activeSheet: one, setSheet, showPanel, busy, library, openLibrary: open } = useSession()
  const [compare, match] = useState(false),
    [pair, second] = useState('')
  const others = shot.refs.filter((x) => x.id !== one?.id)
  const two = others.find((x) => x.id === pair) ?? others[0]
  const source = library || !one
  useEffect(() => {
    function at(e: KeyboardEvent) {
      if (
        e.key === '@' &&
        !(e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable]')) &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        open(true)
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.sheet-filter input')?.focus())
      }
    }
    window.addEventListener('keydown', at)
    return () => window.removeEventListener('keydown', at)
  }, [])
  return (
    <div className="sheet-studio">
      <header className="sheet-head">
        <h2>{source ? '원본 에셋' : compare && two ? '시트 비교' : '원본 확인'}</h2>
        {!!shot.refs.length && (
          <span className="p-sub">
            승인 {shot.refs.filter((x) => x.approved).length} / {shot.refs.length}
          </span>
        )}
        <span className="p-end" />
        {!source && compare && two && (
          <select aria-label="비교할 시트" value={two.id} onChange={(e) => second(e.target.value)}>
            {others.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        {!source && (
          <button
            className="btn"
            disabled={!two}
            aria-pressed={compare && !!two}
            onClick={() => match(!compare)}
          >
            <ScanFace />
            {compare && two ? '한 장 보기' : '얼굴 비교'}
          </button>
        )}
        {!!one && (
          <button className="btn" onClick={() => open(!source)}>
            {source ? (
              <>
                <ArrowLeft />
                시트로
              </>
            ) : (
              <>
                <AtSign />
                참조 추가
              </>
            )}
          </button>
        )}
      </header>
      {source ? (
        <Library done={() => open(false)} />
      ) : (
        <div className="sheet-compare">
          <Crop item={one} compare={compare && !!two} />
          {compare && two && <Crop item={two} compare />}
        </div>
      )}
      <div className="sheet-tray">
        <div>
          <strong>참조 순서</strong>
          <span>{shot.refs.length} / 24</span>
        </div>
        <div className="tray-items">
          {shot.refs.map((r, i) => (
            <button
              key={r.id}
              title={r.name + ' · ' + roles[r.role]}
              aria-pressed={!source && one?.id === r.id}
              onClick={() => {
                setSheet(r.id)
                open(false)
                showPanel()
              }}
            >
              <SheetImage item={r} />
              <span className="mono">{pad(i + 1)}</span>
              {r.approved && <CheckCircle2 size={15} />}
            </button>
          ))}
          <button aria-label="원본 에셋에서 추가" disabled={!!busy} onClick={() => open(true)}>
            <Plus />
          </button>
        </div>
      </div>
    </div>
  )
}
export function useReferenceState(item: Sheet) {
  const { state } = useStudio()
  const { query } = useSession()
  const [stale, setStale] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    setStale(null)
    query<Source>({ op: 'reference', rel: item.rel })
      .then((r) => {
        if (live) setStale(r.hash !== item.hash || r.id !== item.id)
      })
      .catch(() => {
        if (live) setStale(true)
      })
    return () => {
      live = false
    }
  }, [item.rel, item.id, item.hash, state.revision, query])
  return stale
}
function SheetInfo({ item }: { item: Sheet }) {
  const { notice } = useStudio()
  const { body, row, shot, edit, job, query, addSheet } = useSession()
  const index = shot.refs.indexOf(item)
  const used = listScenes(body).filter((r) => r.shot.refs.some((x) => x.id === item.id))
  const stale = useReferenceState(item)
  function swap(j: number) {
    edit((s) => {
      const other = s.refs[j]
      s.refs[j] = s.refs[index]
      s.refs[index] = other
    })
  }
  function approve() {
    if (item.approved && !stale) {
      edit((s) => {
        s.refs[index].approved = false
      })
      return
    }
    return job('원본 대조 중', async () => {
      const source = await query<Source>({ op: 'reference', rel: item.rel })
      if (source.id !== item.id) throw Error('에셋을 분리한 뒤 다시 연결하세요.')
      if (source.hash !== item.hash) {
        addSheet({ ...item, ...source, approved: false })
        notice('변경된 원본을 연결했습니다. 내용을 확인한 뒤 승인하세요.')
        return
      }
      edit(
        (s) => {
          s.refs[index].approved = true
        },
        '',
        true
      )
      notice('시트 확인을 마쳤습니다. 작업을 저장하면 승인 기록을 남깁니다.')
    })
  }
  return (
    <Group
      title={'참조 ' + pad(index + 1)}
      extra={
        <span className="row">
          <IconButton label="참조 앞으로" disabled={index === 0} onClick={() => swap(index - 1)}>
            <ArrowLeft size={15} />
          </IconButton>
          <IconButton
            label="참조 뒤로"
            disabled={index === shot.refs.length - 1}
            onClick={() => swap(index + 1)}
          >
            <ArrowRight size={15} />
          </IconButton>
          <IconButton label="참조 분리" onClick={() => edit((s) => s.refs.splice(index, 1))}>
            <Link2Off size={15} />
          </IconButton>
        </span>
      }
    >
      <Text
        label="시트 이름"
        value={item.name}
        max={96}
        change={(v) =>
          edit((s) => {
            s.refs[index].name = v
          }, 'name' + item.id)
        }
      />
      <Pick
        label="역할"
        value={item.role}
        options={roles}
        change={(v) =>
          edit((s) => {
            s.refs[index].role = v
            s.refs[index].approved = false
          })
        }
      />
      <p className="path-note">{item.rel}</p>
      <p className="p-meta" title={item.hash}>
        SHA-256 · {item.hash.slice(0, 14)}
        <br />
        사용 씬 · {used.map((r) => (r.code === row.code ? '현재 씬' : r.code)).join(', ')}
      </p>
      {stale && <p className="p-warn">원본 변경 또는 연결 끊김</p>}
      <button className={'btn ' + (!item.approved || stale ? 'primary' : '')} onClick={approve}>
        <CheckCircle2 />
        {stale ? '변경된 원본 다시 확인' : item.approved ? '승인 취소' : '원본 승인'}
      </button>
    </Group>
  )
}
const builders: Record<Task, string> = {
  create: '시트 만들기',
  retouch: '부분 보정',
  multi: '배경 멀티컷',
  wide: '3.5m 광각',
}
function Builder() {
  const { fail, modal, notice } = useStudio()
  const { shot, activeSheet, edit, move, setTab } = useSession()
  const [kind, select] = useState<Task>('create'),
    [subject, name] = useState(''),
    [fixed, lock] = useState(''),
    [changes, change] = useState('')
  function fill(type: Task) {
    select(type)
    try {
      const text = sheetPrompt(type, shot, subject || activeSheet?.name || '', fixed, changes)
      edit((s) => {
        s.request = text
      })
    } catch (e) {
      fail(e)
    }
  }
  function transfer() {
    const apply = () => {
      edit((s) => {
        s.originals[rawKey(s)] = s.request
        s.mode = 'raw'
      })
      setTab('블록')
      move(4)
      notice('선택 모델의 원문에 시트 지시를 넣었습니다.')
    }
    if (shot.originals[rawKey(shot)] !== undefined)
      modal({
        kind: 'confirm',
        title: '이 모델의 원문을 바꿀까요?',
        note: '시트 지시문으로 교체합니다. 저장한 버전은 유지됩니다.',
        action: '원문 교체',
        run: apply,
      })
    else apply()
  }
  return (
    <Group title="시트와 공간 빌더" extra={<Image size={16} />}>
      <Text label="대상" value={subject} hint={activeSheet?.name || '인물, 의상, 소품 이름'} change={name} />
      <Text
        label="유지할 부분"
        lines={2}
        value={fixed}
        hint="원본의 비율과 색, 공간의 고정물"
        change={lock}
      />
      <Text label="바꿀 부분" lines={2} value={changes} hint="바꿀 부분만 적으세요" change={change} />
      <div className="build-picks">
        {(Object.keys(builders) as Task[]).map((k) => (
          <button key={k} className="btn" aria-pressed={!!shot.request && k === kind} onClick={() => fill(k)}>
            {builders[k]}
          </button>
        ))}
      </div>
      {!!shot.request && (
        <>
          <Text
            label="시트 지시문"
            value={shot.request}
            max={8192}
            lines={6}
            change={(v) =>
              edit((s) => {
                s.request = v
              }, 'request')
            }
          />
          <button className="btn primary" onClick={transfer}>
            캔버스 원문에 넣기
            <ChevronRight />
          </button>
        </>
      )}
    </Group>
  )
}
export function SheetPanel() {
  const { activeSheet, shot, busy, sheetTab: tab, setSheetTab: select } = useSession()
  return (
    <>
      <Segments label="시트 설정" options={['원본', '빌더', '보정'] as const} value={tab} choose={select} />
      <div className="p-scroll" key={tab}>
        <fieldset disabled={!!busy}>
          {tab === '원본' ? (
            activeSheet ? (
              <SheetInfo key={activeSheet.id} item={activeSheet} />
            ) : (
              <Group title="원본 연결" extra={<Search size={16} />}>
                <p>
                  작품에 쓸 에셋을 고르세요. @로 이름을 찾거나, 시트 두 장을 연결해 얼굴 크기와 위치를 비교할
                  수 있습니다.
                </p>
                <button className="btn" onClick={() => select('빌더')}>
                  시트 지시문 만들기
                </button>
              </Group>
            )
          ) : tab === '빌더' ? (
            <Builder key={shot.id} />
          ) : (
            <Retouch />
          )}
        </fieldset>
      </div>
    </>
  )
}
function Retouch() {
  const { shot, activeSheet, query, job, saveNow, addSheet, setSheet } = useSession()
  const { modal, notice } = useStudio()
  const [amount, adjust] = useState(0.6)
  const [result, received] = useState<{ name: string; time: number; hash: string } | null>(null)
  function start() {
    const item = activeSheet
    if (!item?.approved) return
    if (shot.refs.length >= 24) {
      notice('보정본을 추가하려면 참조를 한 장 분리하세요.', true)
      return
    }
    modal({
      kind: 'confirm',
      title: '선택한 시트 한 장을 보정할까요?',
      note: '로컬 ComfyUI에서 선명도 ' + amount + '로 처리합니다. 결과는 작품 에셋에 새 파일로 저장합니다.',
      action: '한 장 보정',
      run: () =>
        void job('로컬 보정 중', async () => {
          const rev = await saveNow()
          const r = await query<{ ref: Source; ms: number }>({
            op: 'connect',
            request: { kind: 'retouch', rev, asset: item.id, role: item.role, amount, approved: true },
          })
          received({ name: r.ref.rel, time: r.ms, hash: r.ref.hash })
          addSheet({
            ...r.ref,
            role: item.role,
            name: item.name.slice(0, 90) + ' 보정',
            crop: defaultCrop(),
            approved: false,
          })
          setSheet(r.ref.id)
          notice('보정본을 추가했습니다. 얼굴 비교에서 원본과 대조하세요.')
        }),
    })
  }
  return (
    <Group title="시트 선명도 보정" extra={<SlidersHorizontal size={16} />}>
      <p>{activeSheet?.approved ? activeSheet.name + ' · 원본 승인됨' : '보정할 원본을 먼저 승인하세요.'}</p>
      <Numeric label="선명도" slider value={amount} min={0.1} max={3} step={0.1} change={adjust} />
      <p>로컬 ComfyUI의 선명도 노드를 사용합니다. 체크포인트가 없어도 실행할 수 있습니다.</p>
      <button className="btn primary" disabled={!activeSheet?.approved || !activeSheet} onClick={start}>
        보정본 만들기
      </button>
      {result && (
        <div className="retouch-done">
          <p>{result.name}</p>
          <p>
            수령 완료 · {result.time}ms · {result.hash.slice(0, 10)}
          </p>
        </div>
      )}
    </Group>
  )
}
