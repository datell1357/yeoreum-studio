import { useEffect, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  BookOpen,
  ChevronRight,
  Clapperboard,
  Folder,
  FolderOpen,
  Images,
  ShieldCheck,
} from 'lucide-react'
import { client } from './bridge'
import { Busy } from './ui'
import { basename, errorText, type ProfileItem, type Studio } from './model'

const send = client()
const folders = [
  { id: 'works', label: '작품', icon: Clapperboard, hint: '상태 문서와 제작 폴더 6개' },
  { id: 'wiki', label: '위키', icon: BookOpen, hint: '제작 규칙과 캐릭터 바이블' },
  { id: 'assets', label: '에셋', icon: Images, hint: '시트, 영상, 음원 원본' },
] as const
type Location = 'parent' | 'works' | 'wiki' | 'assets'
type WelcomeProps = {
  profiles: ProfileItem[]
  onReady: (s: Studio) => void
  error?: string | null
  onCancel?: () => void
}
export function Connection({ profiles, onReady, error, onCancel }: WelcomeProps) {
  const [link, setLink] = useState(false)
  const [name, setName] = useState(profiles.length ? '' : '내 작업실')
  const [roots, setRoots] = useState<Record<Location, string>>({
    parent: '',
    works: '',
    assets: '',
    wiki: '',
  })
  const [starter, setStarter] = useState(false),
    [viewer, setViewer] = useState(false)
  const [message, setMessage] = useState(error),
    [busy, setBusy] = useState('')
  async function pick(kind: Location) {
    setMessage(null)
    try {
      const path = await send<string | null>({ type: 'pick', kind })
      if (path) setRoots((prev) => ({ ...prev, [kind]: path }))
      return path
    } catch (e) {
      setMessage(errorText(e))
      return null
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!name.trim()) {
      setMessage('작업 공간 이름을 입력하세요.')
      return
    }
    if (link && folders.some((f) => !roots[f.id])) {
      setMessage('작품, 위키, 에셋 폴더를 각각 선택하세요.')
      return
    }
    let parent = roots.parent
    if (!link && !parent) {
      parent = (await pick('parent')) ?? ''
      if (!parent) return
    }
    setBusy(link ? '작품과 위키를 읽는 중' : '작업 공간을 만드는 중')
    try {
      const setup = {
        name: name.trim(),
        wiki_root: roots.wiki,
        assets_root: roots.assets,
        works_root: roots.works,
        starter,
        asset_server_url: viewer ? 'http://127.0.0.1:4870' : null,
      }
      onReady(
        await send<Studio>(link ? { type: 'link', setup } : { type: 'blank', parent, name: name.trim() })
      )
    } catch (e) {
      setMessage(errorText(e))
    } finally {
      setBusy('')
    }
  }
  async function activate(p: ProfileItem) {
    setBusy('작품과 위키를 읽는 중')
    try {
      onReady(await send<Studio>({ type: 'activate', id: p.id }))
    } catch (e) {
      setMessage(errorText(e))
    } finally {
      setBusy('')
    }
  }
  const choose = (kind: Location, label: string) => (
    <button
      type="button"
      className="choose-folder"
      data-pick={kind}
      onClick={() => pick(kind)}
      title={roots[kind] || label}
      aria-label={label + ' 선택'}
    >
      <FolderOpen size={18} />
      <span className="truncate">
        {roots[kind] ? (link ? basename(roots[kind]) : roots[kind]) : label + ' 선택'}
      </span>
      <ChevronRight size={16} />
    </button>
  )
  return (
    <form className="setup-form panel" aria-label="작업 공간 설정" onSubmit={submit} aria-busy={!!busy}>
      {!onCancel && <strong className="setup-title">작업 공간 설정</strong>}
      <fieldset data-ui="workspace" aria-label="폴더 연결" disabled={!!busy}>
        <div className="segments" role="group" aria-label="연결 방법">
          {['새로 만들기', '기존 폴더 연결'].map((s, i) => (
            <button
              key={s}
              type="button"
              aria-pressed={link === !!i}
              onClick={() => {
                setLink(!!i)
                setMessage(null)
              }}
            >
              {s}
            </button>
          ))}
        </div>
        <label className="field">
          작업 공간 이름
          <input
            id="workspace-label"
            autoComplete="off"
            value={name}
            maxLength={48}
            placeholder="내 작업실"
            required
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {link ? (
          <div className="linked-folders">
            {folders.map(({ id, label }) => (
              <div key={id}>
                <span>{label}</span>
                {choose(id, label + ' 폴더')}
              </div>
            ))}
            <label className="check">
              <input type="checkbox" checked={starter} onChange={(e) => setStarter(e.target.checked)} />빈
              위키 폴더에 기본 문서와 규칙 추가
            </label>
            <label className="check">
              <input type="checkbox" checked={viewer} onChange={(e) => setViewer(e.target.checked)} />
              로컬 에셋 뷰어 연결 <span className="mono">127.0.0.1:4870</span>
            </label>
          </div>
        ) : (
          <>
            <div className="field">
              <span>저장 위치</span>
              {choose('parent', '상위 폴더')}
            </div>
            <div className="folder-plan">
              <div className="row folder-title">
                <Folder size={16} />
                <strong className="truncate">{name.trim() || '새 작업 공간'}</strong>
              </div>
              <ul>
                {folders.map(({ id, label, icon: Icon, hint }) => (
                  <li key={id}>
                    <b>
                      <Icon size={16} />
                      {label}
                    </b>
                    <span>{hint}</span>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </fieldset>
      <div className="error note setup-status" role="status" aria-live="polite">
        {message}
      </div>
      <div className="row setup-actions">
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            취소
          </button>
        )}
        <button type="submit" id="connect" disabled={!!busy} className="btn btn--primary primary">
          {busy ? (
            <Busy>{busy}</Busy>
          ) : (
            <>
              {link ? '작업 공간 연결' : '작업 공간 만들기'}
              <ArrowRight size={18} />
            </>
          )}
        </button>
      </div>
      {!onCancel && profiles.length > 0 && (
        <div className="saved-profiles">
          {profiles.map((p) => (
            <button type="button" key={p.id} disabled={!!busy} onClick={() => activate(p)}>
              <Folder size={16} />
              {p.name}
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
      )}
    </form>
  )
}

export default function Welcome(props: WelcomeProps) {
  useEffect(() => {
    const motion = '/assets/motion/motion.js'
    void import(/* @vite-ignore */ motion)
      .then((m) => m.init())
      .catch(() => document.documentElement.classList.add('m-enter-done'))
  }, [])
  return (
    <section className="welcome hero" id="main" tabIndex={-1} data-enter="" aria-labelledby="brand">
      <div className="welcome-shell wrap">
        <div className="welcome-inner hero-text">
          <div className="hello">
            <h1 id="brand" data-enter-whole="">
              여름스튜디오
            </h1>
            <p className="lead">
              회차별로 대본과 콘티를 쓰고
              <br />
              작품 위키와 원본 시트를 함께 봅니다.
            </p>
            <div className="welcome-local">
              <ShieldCheck size={17} />
              작품, 위키, 에셋 폴더 3개를 연결합니다.
            </div>
          </div>
          <Connection {...props} />
        </div>
      </div>
    </section>
  )
}
