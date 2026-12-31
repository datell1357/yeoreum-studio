import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  FileText,
  Film,
  FolderOpen,
  Images,
  LayoutGrid,
  List,
  PanelRight,
  Plus,
  Search,
  ScrollText,
  SlidersHorizontal,
} from 'lucide-react'
import { count, date, listed, resolveDoc, titleOf, type Project } from './model'
import { useStudio } from './workbench'
import { Empty, Finder, IconButton, Thumb } from './ui'

export function ContactSheet({ p }: { p: Project }) {
  const { state, send } = useStudio()
  return (
    <span className="contact-sheet" aria-hidden="true">
      {Array.from({ length: 4 }, (_, i) => {
        const cover = p.covers[i]
        return cover ? (
          <Thumb
            key={cover.source + cover.rel}
            project={p.id}
            profile={state.profile.id}
            source={cover.source}
            rel={cover.rel}
            stamp={state.revision}
            send={send}
          />
        ) : (
          <span className="vacant" key={i}>
            {!p.covers.length && i === 0 ? <Clapperboard size={26} /> : <span>{'0' + (i + 1)}</span>}
          </span>
        )
      })}
    </span>
  )
}
function WorkCard({ p, selected }: { p: Project; selected: boolean }) {
  const { open, inspect, mark, changeTab } = useStudio()
  const name = titleOf(p)
  const summary = p.summary || '상태 문서에 한 줄 소개를 적어보세요.'
  const script = resolveDoc(p, '대본')
  return (
    <article
      className={'card work-card' + (selected ? ' selected' : '')}
      data-project={p.id}
      onFocus={() => mark(p)}
      aria-label={name}
    >
      <button type="button" className="work-open m-zoom" title={name + ' 열기'} onClick={() => open(p)}>
        <ContactSheet p={p} />
        <span className="card-copy">
          <span className="row card-category">
            <span className="truncate">{p.genre}</span>
            {p.episode_code && <span className="episode">{p.episode_code}</span>}
            <span className="date">{date(p.updated_at)}</span>
          </span>
          <strong className="truncate">{p.title}</strong>
          <span className="summary truncate" title={summary}>
            {summary}
          </span>
        </span>
      </button>
      <div className="row card-bottom">
        <button title={(script ? '대본' : '기획 문서') + ' 열기'} onClick={() => open(p, script)}>
          <FileText size={14} />
          카드 {count(p.card_count)}
        </button>
        <button title="이 작품 에셋 보기" onClick={() => changeTab('에셋', p.title)}>
          <Images size={14} />
          에셋 {count(p.asset_count)}
        </button>
        <span className="grow" />
        <IconButton label={name + ' 작품 정보'} onClick={() => inspect(p)}>
          <PanelRight size={15} />
        </IconButton>
        <IconButton label={name + ' 상태 열기'} onClick={() => open(p)}>
          <ArrowUpRight size={16} />
        </IconButton>
      </div>
    </article>
  )
}
export default function Library() {
  const { state, modal, dockOpen, selected, mark } = useStudio()
  const [q, setQ] = useState(''),
    [filter, setFilter] = useState('전체'),
    [genre, setGenre] = useState(''),
    [sort, setSort] = useState('최근 수정순'),
    [rows, setRows] = useState(false)
  const { projects } = state
  const genres = useMemo(
    () => [...new Set(projects.map((p) => p.genre))].sort((a, b) => a.localeCompare(b, 'ko')),
    [projects]
  )
  const filtered = useMemo(() => listed(projects, q, filter, genre, sort), [projects, q, filter, genre, sort])
  useEffect(() => {
    if (filtered.length && !filtered.some((p) => p.id === selected?.id)) mark(filtered[0])
  }, [filtered, selected, mark])
  const series = new Set(
    projects.filter((p) => p.series_group).map((p) => p.relative.split('/').slice(0, -1).join('/'))
  ).size
  const create = () => modal({ kind: 'create' })
  return (
    <div className="library" data-view="library">
      <header className="library-head">
        <div className="row between">
          <div className="library-title row">
            <h1>작품 라이브러리</h1>
            {!!projects.length && <span className="library-total">{count(projects.length)}</span>}
          </div>
          {!!projects.length && (
            <button id="new-project" className="btn primary btn--primary large" onClick={create}>
              <Plus size={18} />새 작품
            </button>
          )}
        </div>
        {!!projects.length && (
          <div className="row filters">
            <div className="row filter-modes" role="group" aria-label="작품 유형">
              {['전체', '단편', '시리즈'].map((v) => (
                <button
                  key={v}
                  aria-pressed={filter === v}
                  onClick={() => setFilter(v)}
                  title={v === '시리즈' ? count(series) + '개 시리즈의 회차 보기' : v}
                >
                  {v}
                </button>
              ))}
            </div>
            <label className="select-wrapper">
              <SlidersHorizontal size={14} />
              <select aria-label="분류" value={genre} onChange={(e) => setGenre(e.target.value)}>
                <option value="">모든 분류</option>
                {genres.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
              <ChevronDown size={14} />
            </label>
            <div className="grow" />
            <Finder label="작품 검색" value={q} change={setQ} />
            <label className="select-wrapper sort">
              <select aria-label="작품 정렬" value={sort} onChange={(e) => setSort(e.target.value)}>
                {['최근 수정순', '이름순', '에셋순'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <ChevronDown size={14} />
            </label>
            <div className="row view-pick">
              <IconButton label="카드 보기" aria-pressed={!rows} onClick={() => setRows(false)}>
                <LayoutGrid size={16} />
              </IconButton>
              <IconButton label="목록 보기" aria-pressed={rows} onClick={() => setRows(true)}>
                <List size={17} />
              </IconButton>
            </div>
          </div>
        )}
      </header>
      {!projects.length ? (
        <div className="empty-library">
          <Empty icon={<Clapperboard size={40} />} title="첫 작품을 기획해 보세요">
            <p>
              작품마다 상태 문서와 제작 폴더 6개를 만듭니다.
              <br />
              시리즈는 회차마다 대본과 콘티를 따로 관리합니다.
            </p>
            <button id="new-project" className="btn primary btn--primary large" onClick={create}>
              <Plus size={16} />
              작품 만들기
            </button>
          </Empty>
          <div className="starter-links">
            <button onClick={() => modal({ kind: 'palette' })}>
              <BookOpen size={19} />
              위키 검색<kbd>⌘K</kbd>
            </button>
            <button onClick={() => modal({ kind: 'connect' })}>
              <FolderOpen size={19} />
              기존 폴더 연결
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      ) : filtered.length ? (
        <div className={'library-grid' + (rows ? ' list-view' : '')} aria-label="작품 목록">
          {filtered.map((p) => (
            <WorkCard key={p.id} p={p} selected={dockOpen && p.id === selected?.id} />
          ))}
        </div>
      ) : (
        <Empty icon={<Search size={28} />} title="일치하는 작품이 없습니다">
          <button
            className="btn"
            onClick={() => {
              setQ('')
              setGenre('')
              setFilter('전체')
            }}
          >
            전체 작품 보기
          </button>
        </Empty>
      )}
    </div>
  )
}

export function Slots({ p }: { p: Project }) {
  const { state } = useStudio()
  return (
    <ol className="slots">
      {state.slots.map((s, i) => (
        <li key={s} title={s}>
          <span className="mono">{s.slice(0, 2)}</span>
          <FolderOpen size={15} />
          <span>{s.slice(3)}</span>
          <b>{count(p.slots[i])}</b>
        </li>
      ))}
    </ol>
  )
}
export function InspectorEmpty() {
  const { state, modal, changeTab } = useStudio()
  return (
    <div className="inspector-body">
      <div className="inspector-intro">
        <Film size={25} />
        <h3>{state.profile.name}</h3>
        <p>작품을 선택하면 연결된 시트와 위키, 제작 폴더를 확인할 수 있습니다.</p>
      </div>
      <div className="rail-links">
        <button onClick={() => changeTab('위키')}>
          <BookOpen size={16} />
          위키 문서 <b>{count(state.wikiCount)}</b>
        </button>
        <button onClick={() => changeTab('에셋')}>
          <Images size={16} />
          에셋 원본 <b>{count(state.assetCount)}</b>
        </button>
        <button onClick={() => changeTab('규칙')}>
          <ScrollText size={16} />
          규칙 팩 <b>{count(state.profile.active_rule_packs.length)}</b>
        </button>
      </div>
      <button className="btn" onClick={() => modal({ kind: 'settings', tab: '작업 공간' })}>
        작업 공간 설정
      </button>
    </div>
  )
}
